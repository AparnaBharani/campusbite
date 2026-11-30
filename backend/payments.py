from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from fastapi import HTTPException

log = logging.getLogger("campusbite.payments")

_SANDBOX_FALLBACK_SECRET = secrets.token_hex(32)
_ENV_MTIMES: dict[Path, float] = {}
_ENV_VALUES: dict[str, str] = {}
_PLACEHOLDER_VPAS = {"campusbite@okicici", "yourname@okicici"}
VPA_PATTERN = re.compile(r"^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9]{2,32}$")
UTR_PATTERN = re.compile(r"^\d{12}$")


def is_valid_real_vpa(vpa: str | None) -> bool:
    if not vpa:
        return False
    cleaned = vpa.strip()
    return bool(VPA_PATTERN.match(cleaned) and cleaned.lower() not in _PLACEHOLDER_VPAS)


def is_plausible_utr(utr: str) -> bool:
    cleaned = utr.strip()
    if not UTR_PATTERN.match(cleaned):
        return False
    if len(set(cleaned)) <= 1 or cleaned == "123456789012":
        return False
    return True


def load_local_env() -> dict[str, str]:
    """Read key=value pairs from backend/.env or root .env, refreshing when modified."""
    backend_dir = Path(__file__).resolve().parent
    merged: dict[str, str] = {}
    for env_path in (backend_dir.parent / ".env", backend_dir / ".env"):
        if not env_path.is_file():
            continue
        mtime = env_path.stat().st_mtime
        if _ENV_MTIMES.get(env_path) != mtime:
            _ENV_MTIMES[env_path] = mtime
            parsed: dict[str, str] = {}
            for raw_line in env_path.read_text(encoding="utf-8").splitlines():
                line = raw_line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                key, _, value = line.partition("=")
                key = key.strip()
                value = value.strip().strip('"').strip("'")
                if key:
                    parsed[key] = value
            for key, value in parsed.items():
                if value:
                    _ENV_VALUES[key] = value
                else:
                    _ENV_VALUES.pop(key, None)
        merged.update({k: v for k, v in _ENV_VALUES.items() if v})
    return merged


def _env_get(name: str, local_env: dict[str, str]) -> str:
    direct = os.environ.get(name, "").strip()
    if direct:
        return direct
    return local_env.get(name, "").strip()


def infer_upi_app(vpa: str | None) -> str:
    if not vpa or "@" not in vpa:
        return "Razorpay UPI"
    handle = vpa.rsplit("@", 1)[1].lower()
    if handle in ("okicici", "okaxis", "okhdfcbank", "oksbi"):
        return "Google Pay"
    if handle in ("ybl", "ibl", "axl"):
        return "PhonePe"
    if handle.startswith("pt") or handle == "paytm":
        return "Paytm"
    if handle == "upi":
        return "BHIM UPI"
    return "Razorpay UPI"


@dataclass(frozen=True)
class PaymentConfig:
    mode: str  # "razorpay" | "direct_upi" | "sandbox"
    key_mode: str  # "test" | "live" | "direct_upi" | "sandbox"
    key_id: str | None
    key_secret: str
    webhook_secret: str | None
    merchant_name: str
    merchant_vpa: str


def get_payment_config() -> PaymentConfig:
    local_env = load_local_env()
    mode_pref = (_env_get("PAYMENT_MODE", local_env) or "auto").lower()
    key_id = _env_get("RAZORPAY_KEY_ID", local_env) or None
    key_secret = _env_get("RAZORPAY_KEY_SECRET", local_env)
    webhook_secret = _env_get("RAZORPAY_WEBHOOK_SECRET", local_env) or None
    merchant_name = _env_get("MERCHANT_NAME", local_env) or "Campus Connect · Amrita"
    raw_vpa = _env_get("MERCHANT_UPI_VPA", local_env)
    merchant_vpa = raw_vpa or "campusbite@okicici"
    signing_secret = _env_get("SANDBOX_PAYMENT_SECRET", local_env) or _SANDBOX_FALLBACK_SECRET

    if mode_pref in ("auto", "razorpay") and key_id and key_secret:
        key_mode = "live" if key_id.startswith("rzp_live_") else "test"
        return PaymentConfig(
            mode="razorpay",
            key_mode=key_mode,
            key_id=key_id,
            key_secret=key_secret,
            webhook_secret=webhook_secret,
            merchant_name=merchant_name,
            merchant_vpa=merchant_vpa,
        )

    if mode_pref == "direct_upi" or (mode_pref == "auto" and is_valid_real_vpa(raw_vpa)):
        return PaymentConfig(
            mode="direct_upi",
            key_mode="direct_upi",
            key_id=None,
            key_secret=signing_secret,
            webhook_secret=webhook_secret,
            merchant_name=merchant_name,
            merchant_vpa=raw_vpa,
        )

    return PaymentConfig(
        mode="sandbox",
        key_mode="sandbox",
        key_id=None,
        key_secret=signing_secret,
        webhook_secret=webhook_secret,
        merchant_name=merchant_name,
        merchant_vpa=merchant_vpa,
    )


def build_upi_uri(merchant_vpa: str, merchant_name: str, amount_inr: int, order_id: str, canteen: str) -> str:
    params = urllib.parse.urlencode(
        {
            "pa": merchant_vpa,
            "pn": merchant_name,
            "tr": order_id,
            "tn": f"Order {order_id} - {canteen}",
            "am": f"{amount_inr:.2f}",
            "cu": "INR",
        }
    )
    return f"upi://pay?{params}"


def sign_razorpay_payload(secret: str, gateway_order_id: str, payment_id: str) -> str:
    message = f"{gateway_order_id}|{payment_id}".encode("utf-8")
    return hmac.new(secret.encode("utf-8"), message, hashlib.sha256).hexdigest()


def verify_razorpay_signature(secret: str, gateway_order_id: str, payment_id: str, signature: str) -> bool:
    expected = sign_razorpay_payload(secret, gateway_order_id, payment_id)
    return secrets.compare_digest(expected, signature.strip())


def verify_webhook_signature(secret: str, raw_body: bytes, signature: str) -> bool:
    expected = hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
    return secrets.compare_digest(expected, signature.strip())


def _razorpay_request(method: str, path: str, key_id: str, key_secret: str, payload: dict[str, Any] | None = None) -> dict[str, Any]:
    url = f"https://api.razorpay.com/v1{path}"
    auth = base64.b64encode(f"{key_id}:{key_secret}".encode("utf-8")).decode("ascii")
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(
        url,
        data=data,
        method=method,
        headers={
            "Authorization": f"Basic {auth}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="ignore")
        log.warning("Razorpay API error %s %s: %s", exc.code, path, body)
        detail = "Payment gateway error"
        try:
            err_json = json.loads(body)
            desc = err_json.get("error", {}).get("description")
            if isinstance(desc, str) and desc:
                detail = desc
        except Exception:
            pass
        raise HTTPException(502, f"Razorpay error: {detail}") from exc
    except urllib.error.URLError as exc:
        log.warning("Razorpay network error %s: %s", path, exc)
        raise HTTPException(502, "Could not reach Razorpay API; check internet connection") from exc


async def create_gateway_order(order: dict[str, Any], config: PaymentConfig) -> dict[str, Any]:
    amount_inr = int(order["total"])
    amount_paise = amount_inr * 100
    upi_uri = build_upi_uri(config.merchant_vpa, config.merchant_name, amount_inr, order["id"], order["canteen"])

    if config.mode == "razorpay" and config.key_id:
        rzp_order = await asyncio.to_thread(
            _razorpay_request,
            "POST",
            "/orders",
            config.key_id,
            config.key_secret,
            {
                "amount": amount_paise,
                "currency": "INR",
                "receipt": order["id"],
                "payment_capture": 1,
                "notes": {
                    "campus_order_id": order["id"],
                    "canteen": order["canteen"],
                    "student": order["student"],
                },
            },
        )
        return {
            "mode": "razorpay",
            "order_id": order["id"],
            "gateway_order_id": rzp_order["id"],
            "amount": amount_paise,
            "amount_inr": amount_inr,
            "currency": "INR",
            "key_id": config.key_id,
            "merchant_name": config.merchant_name,
            "description": f"Order #{order['id']} · {order['canteen']}",
            "upi_uri": upi_uri,
            "merchant_vpa": config.merchant_vpa,
            "sandbox_payment_id": None,
            "sandbox_signature": None,
        }

    if config.mode == "direct_upi":
        if not is_valid_real_vpa(config.merchant_vpa):
            raise HTTPException(
                503,
                "Set a valid MERCHANT_UPI_VPA (for example: yourname@okicici) in backend/.env to accept real UPI payments",
            )
        gateway_order_id = f"upi_{order['id']}_{secrets.token_hex(4)}"
        session_token = sign_razorpay_payload(config.key_secret, gateway_order_id, order["id"])
        return {
            "mode": "direct_upi",
            "order_id": order["id"],
            "gateway_order_id": gateway_order_id,
            "amount": amount_paise,
            "amount_inr": amount_inr,
            "currency": "INR",
            "key_id": None,
            "merchant_name": config.merchant_name,
            "description": f"Order #{order['id']} · {order['canteen']}",
            "upi_uri": upi_uri,
            "merchant_vpa": config.merchant_vpa,
            "sandbox_payment_id": None,
            "sandbox_signature": session_token,
        }

    gateway_order_id = f"order_sbx_{order['id']}_{secrets.token_hex(4)}"
    sandbox_payment_id = f"pay_sbx_{secrets.token_hex(6)}"
    sandbox_signature = sign_razorpay_payload(config.key_secret, gateway_order_id, sandbox_payment_id)
    return {
        "mode": "sandbox",
        "order_id": order["id"],
        "gateway_order_id": gateway_order_id,
        "amount": amount_paise,
        "amount_inr": amount_inr,
        "currency": "INR",
        "key_id": None,
        "merchant_name": config.merchant_name,
        "description": f"Order #{order['id']} · {order['canteen']}",
        "upi_uri": upi_uri,
        "merchant_vpa": config.merchant_vpa,
        "sandbox_payment_id": sandbox_payment_id,
        "sandbox_signature": sandbox_signature,
    }


async def fetch_razorpay_payment(payment_id: str, config: PaymentConfig) -> dict[str, Any] | None:
    if config.mode != "razorpay" or not config.key_id:
        return None
    try:
        return await asyncio.to_thread(
            _razorpay_request,
            "GET",
            f"/payments/{urllib.parse.quote(payment_id, safe='')}",
            config.key_id,
            config.key_secret,
        )
    except HTTPException:
        return None
