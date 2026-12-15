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
import smtplib
import time
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from typing import Any

from fastapi import Cookie, Depends, Header, HTTPException, status

from db import CORE_ACCOUNTS, _SESSION_SECRET, get_conn, hash_password, hash_session_token, is_db_enabled, run_db, verify_password
from models import Role
from payments import load_local_env


@dataclass(frozen=True)
class Account:
    credential: str
    role: Role
    name: str
    canteens: tuple[str, ...] = ()
    rider_id: str | None = None
    email: str | None = None


def _build_memory_accounts(student_target: int = 1200) -> dict[str, dict[str, Any]]:
    data: dict[str, dict[str, Any]] = {}
    for cred, email, name, role, canteens, rider_id in CORE_ACCOUNTS:
        data[cred.lower()] = {
            "credential": cred,
            "email": email,
            "name": name,
            "role": role,
            "canteens": tuple(canteens),
            "rider_id": rider_id,
            "password_hash": None,
            "is_active": True,
        }
    _fill_memory_students(data, target_count=student_target)
    return data


def _fill_memory_students(store: dict[str, dict[str, Any]], target_count: int) -> int:
    batches = [
        ("AIE", 24), ("CSE", 24), ("ECE", 24), ("EEE", 24), ("MEE", 24),
        ("AIE", 25), ("CSE", 25), ("ECE", 25), ("CYB", 25),
    ]
    current_students = sum(1 for row in store.values() if row["role"] == "STUDENT")
    added = 0
    seq = 1
    while current_students < target_count:
        dept, year = batches[(seq - 1) % len(batches)]
        roll_num = 10001 + ((seq - 1) // len(batches))
        cred = f"CB.SC.U4{dept}{year}{roll_num:05d}"
        key = cred.lower()
        if key not in store:
            store[key] = {
                "credential": cred,
                "email": f"{key}@cb.students.amrita.edu",
                "name": f"Student {cred}",
                "role": "STUDENT",
                "canteens": (),
                "rider_id": None,
                "password_hash": None,
                "is_active": True,
            }
            current_students += 1
            added += 1
        seq += 1
    return added


def scale_memory_students(target_count: int) -> int:
    return _fill_memory_students(_MEM_USERS, target_count=target_count)


ACCOUNTS: dict[str, Account] = {
    cred: Account(cred, Role(role), name, tuple(canteens), rider_id, email)
    for cred, email, name, role, canteens, rider_id in CORE_ACCOUNTS
}
_MEM_USERS: dict[str, dict[str, Any]] = _build_memory_accounts(1200)
SESSIONS: dict[str, Account] = {}
REVOKED_TOKENS: set[str] = set()
_TOKEN_TTL_SEC = 7 * 24 * 3600
_MEM_OTP_CHALLENGES: dict[str, dict[str, Any]] = {}
_OTP_TTL_SEC = 600
_OTP_MAX_ATTEMPTS = 5
_EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
log = logging.getLogger("campusbite.auth")


def _env_value(name: str, default: str = "") -> str:
    local_env = load_local_env()
    return (os.environ.get(name) or local_env.get(name) or default).strip()


def allowed_student_domains() -> list[str]:
    raw = _env_value("ALLOWED_STUDENT_DOMAINS", "cb.students.amrita.edu")
    return [d.strip().lower() for d in raw.split(",") if d.strip()]


def enforce_staff_passwords() -> bool:
    return _env_value("ENFORCE_STAFF_PASSWORDS", "false").lower() == "true"


def smtp_status() -> dict[str, Any]:
    host = _env_value("SMTP_HOST")
    port = int(_env_value("SMTP_PORT", "587") or 587)
    user = _env_value("SMTP_USER")
    password = _env_value("SMTP_PASSWORD")
    sender = _env_value("SMTP_FROM") or user
    allow_local = _env_value("SMTP_ALLOW_LOCAL_CATCHER", "false").lower() == "true"
    is_local_catcher = host.lower() in ("localhost", "127.0.0.1", "mailpit")
    configured = bool(host and ((is_local_catcher and allow_local) or (not is_local_catcher and user and password)))
    return {
        "configured": configured,
        "host": host or None,
        "port": port if host else None,
        "from_address": sender or None,
        "is_local_catcher": is_local_catcher,
        "allow_local_catcher": allow_local,
        "allowed_student_domains": allowed_student_domains(),
        "enforce_staff_passwords": enforce_staff_passwords(),
    }


def _hash_otp(email: str, code: str) -> str:
    msg = f"{email.strip().lower()}:{code}".encode("utf-8")
    return hmac.new(_token_signing_key(), msg, hashlib.sha256).hexdigest()


def _is_permitted_otp_email(email: str) -> bool:
    clean = email.strip().lower()
    if any((u.get("email") or "").lower() == clean and u["is_active"] for u in _MEM_USERS.values()):
        return True
    if is_db_enabled():
        with get_conn() as conn:
            row = conn.execute(
                "SELECT 1 FROM users WHERE LOWER(email) = LOWER(%s) AND is_active = TRUE LIMIT 1",
                (clean,),
            ).fetchone()
            if row:
                return True
    at = clean.rfind("@")
    if at < 1:
        return False
    domain = clean[at + 1 :]
    return domain in allowed_student_domains()


def _send_smtp_email(to_email: str, code: str) -> None:
    cfg = smtp_status()
    host = _env_value("SMTP_HOST")
    port = int(_env_value("SMTP_PORT", "587") or 587)
    user = _env_value("SMTP_USER")
    password = _env_value("SMTP_PASSWORD")
    sender = _env_value("SMTP_FROM") or user or "Campus Connect <no-reply@campusbite.local>"
    use_ssl = _env_value("SMTP_SECURE", "").lower() == "true" or port == 465

    if not cfg["configured"]:
        if cfg["is_local_catcher"] and not cfg["allow_local_catcher"]:
            raise HTTPException(
                status_code=503,
                detail="Real email delivery is required (local Mailpit catcher is blocked). Configure SMTP_HOST (e.g. smtp.gmail.com), SMTP_PORT=587, SMTP_USER, SMTP_PASSWORD, and SMTP_FROM in backend/.env.",
            )
        raise HTTPException(
            status_code=503,
            detail="Real SMTP email is not configured. Set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, and SMTP_FROM in backend/.env to deliver OTPs to your actual inbox.",
        )

    msg = EmailMessage()
    msg["Subject"] = f"Your Campus Connect Sign-In OTP: {code}"
    msg["From"] = sender
    msg["To"] = to_email
    msg.set_content(
        f"Your Campus Connect (Amrita Ettimadai) one-time sign-in code is: {code}\n\n"
        "This code expires in 10 minutes. If you did not request this code, ignore this email."
    )

    try:
        if use_ssl:
            with smtplib.SMTP_SSL(host, port, timeout=15) as client:
                if user and password:
                    client.login(user, password)
                client.send_message(msg)
        else:
            with smtplib.SMTP(host, port, timeout=15) as client:
                client.ehlo()
                if not cfg["is_local_catcher"]:
                    client.starttls()
                    client.ehlo()
                if user and password:
                    client.login(user, password)
                client.send_message(msg)
    except Exception as exc:
        log.exception("SMTP OTP delivery failed for %s: %s", to_email, exc)
        raise HTTPException(status_code=502, detail=f"Could not deliver OTP email via SMTP: {exc}") from exc


def _store_otp_challenge(email: str, code_hash: str) -> None:
    if is_db_enabled():
        with get_conn() as conn:
            conn.execute("DELETE FROM auth_otp_challenges WHERE expires_at <= now()")
            conn.execute(
                """
                INSERT INTO auth_otp_challenges (email, code_hash, expires_at, attempts, created_at)
                VALUES (%s, %s, now() + interval '10 minutes', 0, now())
                ON CONFLICT (email) DO UPDATE SET
                  code_hash = EXCLUDED.code_hash,
                  expires_at = EXCLUDED.expires_at,
                  attempts = 0,
                  created_at = now()
                """,
                (email, code_hash),
            )
            conn.commit()
    else:
        _MEM_OTP_CHALLENGES[email] = {
            "code_hash": code_hash,
            "expires_at": time.time() + _OTP_TTL_SEC,
            "attempts": 0,
        }


def _issue_session_for_email(email: str) -> tuple[str, Account]:
    clean = email.strip().lower()
    if is_db_enabled():
        with get_conn() as conn:
            row = conn.execute(
                """
                SELECT credential, email, name, role, canteens, rider_id, is_active
                FROM users
                WHERE LOWER(email) = LOWER(%s)
                LIMIT 1
                """,
                (clean,),
            ).fetchone()
            if not row:
                cred = clean.split("@", 1)[0].upper()
                row = conn.execute(
                    """
                    INSERT INTO users (credential, email, name, role, canteens, rider_id)
                    VALUES (%s, %s, %s, 'STUDENT', '{}', NULL)
                    ON CONFLICT (credential) DO UPDATE SET email = EXCLUDED.email
                    RETURNING credential, email, name, role, canteens, rider_id, is_active
                    """,
                    (cred, clean, f"Student {cred}"),
                ).fetchone()
            if not row or not row["is_active"]:
                raise HTTPException(status_code=403, detail="Account is disabled")
            token = secrets.token_urlsafe(32)
            expires_at = datetime.now(timezone.utc) + timedelta(days=7)
            conn.execute(
                "INSERT INTO sessions (token_hash, user_credential, expires_at) VALUES (%s, %s, %s)",
                (hash_session_token(token), row["credential"], expires_at),
            )
            conn.commit()
        return token, _row_to_account(row)

    row = next((u for u in _MEM_USERS.values() if (u.get("email") or "").lower() == clean), None)
    if not row:
        cred = clean.split("@", 1)[0].upper()
        row = {
            "credential": cred,
            "email": clean,
            "name": f"Student {cred}",
            "role": "STUDENT",
            "canteens": (),
            "rider_id": None,
            "password_hash": None,
            "is_active": True,
        }
        _MEM_USERS[cred.lower()] = row
    if not row["is_active"]:
        raise HTTPException(status_code=403, detail="Account is disabled")
    account = _row_to_account(row)
    token = _sign_account_token(account)
    SESSIONS[token] = account
    return token, account


async def request_email_otp(email: str) -> dict[str, str]:
    clean = email.strip().lower()
    if not _EMAIL_RE.match(clean):
        raise HTTPException(status_code=422, detail="Enter a valid email address")
    if not _is_permitted_otp_email(clean):
        domains = ", ".join(f"@{d}" for d in allowed_student_domains())
        raise HTTPException(status_code=403, detail=f"Use an approved campus email ({domains}) or provisioned staff email.")
    code = f"{secrets.randbelow(900000) + 100000:06d}"
    code_hash = _hash_otp(clean, code)
    await asyncio.to_thread(_send_smtp_email, clean, code)
    if is_db_enabled():
        await run_db(_store_otp_challenge, clean, code_hash)
    else:
        _store_otp_challenge(clean, code_hash)
    return {"message": f"A 6-digit OTP was sent to {clean}. Check your email inbox."}


def _verify_email_otp_sync(email: str, code: str) -> tuple[str, Account]:
    clean = email.strip().lower()
    if not _is_permitted_otp_email(clean):
        raise HTTPException(status_code=403, detail="Email is not authorized")
    provided_hash = _hash_otp(clean, code.strip())

    if is_db_enabled():
        with get_conn() as conn:
            row = conn.execute(
                "SELECT code_hash, attempts FROM auth_otp_challenges WHERE email = %s AND expires_at > now() LIMIT 1",
                (clean,),
            ).fetchone()
            if not row or row["attempts"] >= _OTP_MAX_ATTEMPTS or not hmac.compare_digest(row["code_hash"], provided_hash):
                if row:
                    conn.execute("UPDATE auth_otp_challenges SET attempts = attempts + 1 WHERE email = %s", (clean,))
                    conn.commit()
                raise HTTPException(status_code=401, detail="Invalid or expired OTP code. Request a new code and try again.")
            conn.execute("DELETE FROM auth_otp_challenges WHERE email = %s", (clean,))
            conn.commit()
        return _issue_session_for_email(clean)

    challenge = _MEM_OTP_CHALLENGES.get(clean)
    if not challenge or challenge["expires_at"] <= time.time() or challenge["attempts"] >= _OTP_MAX_ATTEMPTS:
        raise HTTPException(status_code=401, detail="Invalid or expired OTP code. Request a new code and try again.")
    if not hmac.compare_digest(challenge["code_hash"], provided_hash):
        challenge["attempts"] += 1
        raise HTTPException(status_code=401, detail="Invalid or expired OTP code. Request a new code and try again.")
    _MEM_OTP_CHALLENGES.pop(clean, None)
    return _issue_session_for_email(clean)


async def verify_email_otp(email: str, code: str) -> tuple[str, Account]:
    if is_db_enabled():
        return await run_db(_verify_email_otp_sync, email, code)
    return _verify_email_otp_sync(email, code)


def _token_signing_key() -> bytes:
    local_env = load_local_env()
    explicit = os.environ.get("SESSION_SECRET", "").strip() or local_env.get("SESSION_SECRET", "").strip()
    if explicit:
        return explicit.encode("utf-8")
    if os.environ.get("VERCEL"):
        # Serverless fallback key shared across all containers in the same Vercel project.
        project_scope = os.environ.get("VERCEL_PROJECT_ID", "").strip() or os.environ.get("VERCEL_URL", "campus-connect")
        return hashlib.sha256(f"campus-connect-vercel:{project_scope}".encode("utf-8")).digest()
    return _SESSION_SECRET.encode("utf-8")


def _sign_account_token(account: Account) -> str:
    payload = {
        "credential": account.credential,
        "role": account.role.value,
        "name": account.name,
        "canteens": list(account.canteens),
        "rider_id": account.rider_id,
        "email": account.email,
        "exp": int(time.time()) + _TOKEN_TTL_SEC,
        "nonce": secrets.token_hex(8),
    }
    raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    b64 = base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
    sig = hmac.new(_token_signing_key(), b64.encode("ascii"), hashlib.sha256).hexdigest()
    return f"cc1.{b64}.{sig}"


def _verify_account_token(token: str) -> Account | None:
    if not token.startswith("cc1."):
        return None
    parts = token.split(".")
    if len(parts) != 3:
        return None
    _, b64, provided_sig = parts
    expected_sig = hmac.new(_token_signing_key(), b64.encode("ascii"), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(provided_sig, expected_sig):
        return None
    try:
        padded = b64 + ("=" * ((4 - len(b64) % 4) % 4))
        data = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8"))
        if int(data.get("exp", 0)) < int(time.time()):
            return None
        return Account(
            credential=str(data["credential"]),
            role=Role(data["role"]),
            name=str(data["name"]),
            canteens=tuple(data.get("canteens") or ()),
            rider_id=data.get("rider_id"),
            email=data.get("email"),
        )
    except Exception:
        return None


def _row_to_account(row: dict[str, Any]) -> Account:
    return Account(
        credential=row["credential"],
        role=Role(row["role"]),
        name=row["name"],
        canteens=tuple(row.get("canteens") or ()),
        rider_id=row.get("rider_id"),
        email=row.get("email"),
    )


def _db_login(credential: str, password: str | None) -> tuple[str, Account]:
    key = credential.strip()
    with get_conn() as conn:
        row = conn.execute(
            """
            SELECT credential, email, name, role, canteens, rider_id, password_hash, is_active
            FROM users
            WHERE LOWER(credential) = LOWER(%s) OR LOWER(email) = LOWER(%s)
            LIMIT 1
            """,
            (key, key),
        ).fetchone()
        if not row or not row["is_active"]:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Account not found. Check your roll number or register first.")
        if row["password_hash"]:
            if not password or not verify_password(password, row["password_hash"]):
                raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid password for this account")
        elif enforce_staff_passwords() and row["role"] != "STUDENT":
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Password login is required for staff accounts; set a password or sign in via Email OTP.")
        token = secrets.token_urlsafe(32)
        token_hash = hash_session_token(token)
        expires_at = datetime.now(timezone.utc) + timedelta(days=7)
        conn.execute("DELETE FROM sessions WHERE expires_at <= now()")
        conn.execute(
            "INSERT INTO sessions (token_hash, user_credential, expires_at) VALUES (%s, %s, %s)",
            (token_hash, row["credential"], expires_at),
        )
        conn.commit()
    return token, _row_to_account(row)


def _mem_login(credential: str, password: str | None) -> tuple[str, Account]:
    key = credential.strip().lower()
    row = _MEM_USERS.get(key) or next((u for u in _MEM_USERS.values() if (u.get("email") or "").lower() == key), None)
    if not row or not row["is_active"]:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Account not found. Check your credential or register first.")
    if row["password_hash"]:
        if not password or not verify_password(password, row["password_hash"]):
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid password for this account")
    elif enforce_staff_passwords() and row["role"] != "STUDENT":
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Password login is required for staff accounts; set a password or sign in via Email OTP.")
    account = _row_to_account(row)
    token = _sign_account_token(account)
    SESSIONS[token] = account
    return token, account


def login_sync(credential: str, password: str | None = None) -> tuple[str, Account]:
    if is_db_enabled():
        return _db_login(credential, password)
    return _mem_login(credential, password)


async def login(credential: str, password: str | None = None) -> tuple[str, Account]:
    if is_db_enabled():
        return await run_db(_db_login, credential, password)
    return _mem_login(credential, password)


def _db_register_student(credential: str, name: str, email: str, password: str) -> tuple[str, Account]:
    cred_clean = credential.strip().upper()
    email_clean = email.strip().lower()
    name_clean = name.strip()
    pw_hash = hash_password(password)
    with get_conn() as conn:
        dup = conn.execute(
            "SELECT credential FROM users WHERE LOWER(credential) = LOWER(%s) OR LOWER(email) = LOWER(%s) LIMIT 1",
            (cred_clean, email_clean),
        ).fetchone()
        if dup:
            raise HTTPException(status_code=409, detail="An account with that roll number or email already exists")
        row = conn.execute(
            """
            INSERT INTO users (credential, email, name, role, canteens, rider_id, password_hash)
            VALUES (%s, %s, %s, 'STUDENT', '{}', NULL, %s)
            RETURNING credential, email, name, role, canteens, rider_id
            """,
            (cred_clean, email_clean, name_clean, pw_hash),
        ).fetchone()
        token = secrets.token_urlsafe(32)
        expires_at = datetime.now(timezone.utc) + timedelta(days=7)
        conn.execute(
            "INSERT INTO sessions (token_hash, user_credential, expires_at) VALUES (%s, %s, %s)",
            (hash_session_token(token), row["credential"], expires_at),
        )
        conn.commit()
    return token, _row_to_account(row)


def _mem_register_student(credential: str, name: str, email: str, password: str) -> tuple[str, Account]:
    cred_clean = credential.strip().upper()
    email_clean = email.strip().lower()
    if cred_clean.lower() in _MEM_USERS or any((u.get("email") or "").lower() == email_clean for u in _MEM_USERS.values()):
        raise HTTPException(status_code=409, detail="An account with that roll number or email already exists")
    row = {
        "credential": cred_clean,
        "email": email_clean,
        "name": name.strip(),
        "role": "STUDENT",
        "canteens": (),
        "rider_id": None,
        "password_hash": hash_password(password),
        "is_active": True,
    }
    _MEM_USERS[cred_clean.lower()] = row
    account = _row_to_account(row)
    ACCOUNTS[cred_clean] = account
    token = _sign_account_token(account)
    SESSIONS[token] = account
    return token, account


async def register_student(credential: str, name: str, email: str, password: str) -> tuple[str, Account]:
    if is_db_enabled():
        return await run_db(_db_register_student, credential, name, email, password)
    return _mem_register_student(credential, name, email, password)


def resolve_session_sync(token: str) -> Account | None:
    if not token or token in REVOKED_TOKENS:
        return None
    if is_db_enabled():
        token_hash = hash_session_token(token)
        with get_conn() as conn:
            row = conn.execute(
                """
                SELECT u.credential, u.email, u.name, u.role, u.canteens, u.rider_id
                FROM sessions s
                JOIN users u ON u.credential = s.user_credential
                WHERE s.token_hash = %s AND s.expires_at > now() AND u.is_active = TRUE
                LIMIT 1
                """,
                (token_hash,),
            ).fetchone()
        return _row_to_account(row) if row else None
    cached = SESSIONS.get(token)
    if cached:
        return cached
    verified = _verify_account_token(token)
    if verified:
        SESSIONS[token] = verified
    return verified


async def resolve_session(token: str) -> Account | None:
    if not token or token in REVOKED_TOKENS:
        return None
    if is_db_enabled():
        return await run_db(resolve_session_sync, token)
    cached = SESSIONS.get(token)
    if cached:
        return cached
    verified = _verify_account_token(token)
    if verified:
        SESSIONS[token] = verified
    return verified


def _logout_sync(token: str) -> None:
    with get_conn() as conn:
        conn.execute("DELETE FROM sessions WHERE token_hash = %s", (hash_session_token(token),))
        conn.commit()


async def logout_session(token: str | None) -> None:
    if not token:
        return
    REVOKED_TOKENS.add(token)
    SESSIONS.pop(token, None)
    if is_db_enabled():
        await run_db(_logout_sync, token)


def _set_password_sync(credential: str, pw_hash: str) -> None:
    with get_conn() as conn:
        conn.execute("UPDATE users SET password_hash = %s WHERE credential = %s", (pw_hash, credential))
        conn.commit()


async def set_account_password(account: Account, new_password: str) -> None:
    pw_hash = hash_password(new_password)
    row = _MEM_USERS.get(account.credential.lower())
    if row:
        row["password_hash"] = pw_hash
    if is_db_enabled():
        await run_db(_set_password_sync, account.credential, pw_hash)


def extract_session_token(authorization: str | None, cookie_token: str | None) -> str | None:
    if authorization and authorization.lower().startswith("bearer "):
        return authorization[7:].strip()
    if cookie_token:
        return cookie_token.strip()
    return None


async def current_account(
    authorization: str | None = Header(default=None),
    cc_session: str | None = Cookie(default=None),
) -> Account:
    token = extract_session_token(authorization, cc_session)
    if not token:
        raise HTTPException(status_code=401, detail="Sign in to continue")
    account = await resolve_session(token)
    if account is None:
        raise HTTPException(status_code=401, detail="Session expired; sign in again")
    return account


def require_role(*roles: Role):
    async def dependency(account: Account = Depends(current_account)) -> Account:
        if account.role not in roles:
            raise HTTPException(status_code=403, detail="This account cannot perform that action")
        return account

    return dependency
