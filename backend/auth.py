from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import html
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
from email.utils import formatdate, make_msgid, parseaddr
from typing import Any

from fastapi import Cookie, Depends, Header, HTTPException, status
from psycopg import errors as pg_errors

from db import CORE_ACCOUNTS, CORE_STUDENT_USERNAMES, _SESSION_SECRET, get_conn, hash_password, hash_session_token, is_db_enabled, run_db, verify_password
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
            "username": CORE_STUDENT_USERNAMES.get(cred, cred.lower()),
            "email": email,
            "college_email": email.lower(),
            "personal_email": None,
            "phone": None,
            "name": name,
            "role": role,
            "canteens": tuple(canteens),
            "rider_id": rider_id,
            "password_hash": None,
            "reset_otp_hash": None,
            "reset_otp_expires_at": None,
            "reset_otp_attempts": 0,
            "reset_otp_target": None,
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
# Every programme (B.Tech, M.Tech, research scholars) shares this shape: the mailbox name is the roll number.
_STUDENT_MAILBOX_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{1,63}$")
_DEMO_STUDENTS = frozenset(CORE_STUDENT_USERNAMES.keys())
_DEFAULT_DEMO_PASSWORD = "Campus@2026"
_CODE_REJECTED = "Invalid or expired code. Request a new code and try again."
_EMAIL_COPY = {
    "login": ("sign-in", "sign in to"),
    "signup": ("verification", "verify your campus email for"),
    "reset": ("password reset", "reset your password for"),
}
log = logging.getLogger("campusbite.auth")


def _env_value(name: str, default: str = "") -> str:
    local_env = load_local_env()
    return (os.environ.get(name) or local_env.get(name) or default).strip()


DEFAULT_STUDENT_DOMAINS = (
    "cb.students.amrita.edu,cb.amrita.edu,am.students.amrita.edu,"
    "bl.students.amrita.edu,ch.students.amrita.edu,kh.students.amrita.edu,students.amrita.edu"
)
_SMTP_PLACEHOLDERS = (
    "your-gmail@gmail.com",
    "your-email@gmail.com",
    "your-16-char",
    "your-app-password",
    "<your-gmail@",
    "<your-email@",
)


def _is_placeholder_smtp(value: str) -> bool:
    low = value.strip().lower()
    return not low or any(token in low for token in _SMTP_PLACEHOLDERS)


def allowed_student_domains() -> list[str]:
    raw = _env_value("ALLOWED_STUDENT_DOMAINS", DEFAULT_STUDENT_DOMAINS)
    return [d.strip().lower() for d in raw.split(",") if d.strip()]


def enforce_staff_passwords() -> bool:
    return _env_value("ENFORCE_STAFF_PASSWORDS", "false").lower() == "true"


def smtp_status() -> dict[str, Any]:
    host = _env_value("SMTP_HOST")
    port = int(_env_value("SMTP_PORT", "587") or 587)
    raw_user = _env_value("SMTP_USER")
    raw_password = _env_value("SMTP_PASSWORD")
    raw_sender = _env_value("SMTP_FROM") or raw_user
    user = "" if _is_placeholder_smtp(raw_user) else raw_user
    password = "" if _is_placeholder_smtp(raw_password) else raw_password
    sender = "" if _is_placeholder_smtp(raw_sender) else raw_sender
    has_placeholder = bool((raw_user and not user) or (raw_password and not password))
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
        "has_placeholder": has_placeholder,
        "demo_student_enabled": bool(_env_value("DEMO_STUDENT_PASSWORD")),
        "allowed_student_domains": allowed_student_domains(),
        "enforce_staff_passwords": enforce_staff_passwords(),
    }


def validate_smtp_startup_warning() -> list[str]:
    """Check required SMTP variables on startup and log a clear warning if any are missing or placeholders."""
    required = {
        "SMTP_HOST": _env_value("SMTP_HOST"),
        "SMTP_PORT": _env_value("SMTP_PORT"),
        "SMTP_USER": _env_value("SMTP_USER"),
        "SMTP_PASSWORD": _env_value("SMTP_PASSWORD"),
        "SMTP_FROM": _env_value("SMTP_FROM"),
    }
    missing = [key for key, val in required.items() if _is_placeholder_smtp(val)]
    if missing:
        log.warning(
            "SMTP STARTUP WARNING: Missing or placeholder SMTP configuration in backend/.env (%s). "
            "Real email OTP delivery and password-reset emails will fail until configured.",
            ", ".join(missing),
        )
    return missing


def _hash_otp(email: str, code: str, purpose: str = "login") -> str:
    """Bind the code to its purpose so a sign-in code can never reset a password (or vice versa)."""
    msg = f"{purpose}:{email.strip().lower()}:{code}".encode("utf-8")
    return hmac.new(_token_signing_key(), msg, hashlib.sha256).hexdigest()


def is_student_email(email: str) -> bool:
    local, _, domain = email.strip().lower().rpartition("@")
    return bool(_STUDENT_MAILBOX_RE.match(local)) and domain in allowed_student_domains()


def _campus_email_hint() -> str:
    return ", ".join(f"@{d}" for d in allowed_student_domains())


def _is_permitted_otp_email(email: str) -> bool:
    clean = email.strip().lower()
    if any(
        u["is_active"]
        and clean in {
            (u.get("email") or "").lower(),
            (u.get("college_email") or "").lower(),
            (u.get("personal_email") or "").lower(),
        }
        for u in _MEM_USERS.values()
    ):
        return True
    if is_db_enabled():
        with get_conn() as conn:
            row = conn.execute(
                """
                SELECT 1 FROM users
                WHERE is_active = TRUE
                  AND (LOWER(email) = LOWER(%s) OR LOWER(college_email) = LOWER(%s) OR LOWER(personal_email) = LOWER(%s))
                LIMIT 1
                """,
                (clean, clean, clean),
            ).fetchone()
            if row:
                return True
    return is_student_email(clean)


def _send_smtp_email(to_email: str, code: str, purpose: str = "login") -> None:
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

    label, action = _EMAIL_COPY[purpose]
    ignore = "If you did not request this code, ignore this email. Never share it with anyone."
    msg = EmailMessage()
    msg["Subject"] = f"Your Campus Connect {label} code: {code}"
    msg["From"] = sender
    msg["To"] = to_email
    # Outlook / Microsoft 365 junk filtering penalises mail without these two headers.
    msg["Date"] = formatdate(localtime=True)
    msg["Message-ID"] = make_msgid(domain=parseaddr(sender)[1].rpartition("@")[2] or None)
    msg.set_content(
        f"Use this code to {action} Campus Connect (Amrita Ettimadai): {code}\n\n"
        f"It expires in 10 minutes. {ignore}"
    )
    msg.add_alternative(
        '<div style="font-family:Segoe UI,Arial,sans-serif;color:#02060c">'
        f"<p>Use this code to {html.escape(action)} Campus Connect (Amrita Ettimadai):</p>"
        f'<p style="font-size:28px;font-weight:700;letter-spacing:6px">{code}</p>'
        f"<p>It expires in 10 minutes. {ignore}</p></div>",
        subtype="html",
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
    except smtplib.SMTPAuthenticationError as exc:
        log.exception("SMTP sign-in rejected by %s", host)
        raise HTTPException(status_code=502, detail="The mail server rejected this app's SMTP sign-in. Check SMTP_USER and SMTP_PASSWORD.") from exc
    except Exception as exc:
        log.exception("SMTP delivery failed for %s", to_email)
        raise HTTPException(status_code=502, detail="Could not deliver the email. Try again in a minute.") from exc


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


def _new_student_row(email: str) -> dict[str, Any]:
    cred = email.split("@", 1)[0].upper()
    return {
        "credential": cred,
        "username": cred.lower(),
        "email": email,
        "college_email": email.lower(),
        "personal_email": None,
        "phone": None,
        "name": f"Student {cred}",
        "role": "STUDENT",
        "canteens": (),
        "rider_id": None,
        "password_hash": None,
        "reset_otp_hash": None,
        "reset_otp_expires_at": None,
        "reset_otp_attempts": 0,
        "reset_otp_target": None,
        "is_active": True,
    }


def _usable_row(row: dict[str, Any] | None) -> dict[str, Any]:
    if not row:
        raise HTTPException(status_code=409, detail="That roll number is already linked to a different email. Contact campus support.")
    if not row["is_active"]:
        raise HTTPException(status_code=403, detail="Account is disabled")
    return row


def _db_account_for_email(conn: Any, email: str) -> dict[str, Any]:
    """Return the user row for a verified email, creating a student row on first use."""
    columns = "credential, username, email, college_email, personal_email, phone, name, role, canteens, rider_id, password_hash, is_active"
    row = conn.execute(
        f"""
        SELECT {columns} FROM users
        WHERE LOWER(email) = %s OR LOWER(college_email) = %s OR LOWER(personal_email) = %s
        LIMIT 1
        """,
        (email, email, email),
    ).fetchone()
    if not row and is_student_email(email):
        fresh = _new_student_row(email)
        # Never adopt an existing credential: "mc@<student domain>" must not become the MC canteen account.
        row = conn.execute(
            f"""
            INSERT INTO users (credential, username, email, college_email, name, role, canteens, rider_id)
            SELECT %s, %s, %s, %s, %s, 'STUDENT', '{{}}', NULL
            WHERE NOT EXISTS (SELECT 1 FROM users WHERE LOWER(credential) = LOWER(%s))
            ON CONFLICT DO NOTHING
            RETURNING {columns}
            """,
            (fresh["credential"], fresh["username"], email, email.lower(), fresh["name"], fresh["credential"]),
        ).fetchone()
    return _usable_row(row)


def _mem_user_by_email(email: str) -> dict[str, Any] | None:
    low = email.strip().lower()
    return next(
        (
            u for u in _MEM_USERS.values()
            if low in {
                (u.get("email") or "").lower(),
                (u.get("college_email") or "").lower(),
                (u.get("personal_email") or "").lower(),
            }
        ),
        None,
    )


def _mem_user_by_identifier(identifier: str) -> dict[str, Any] | None:
    low = identifier.strip().lower()
    return next(
        (
            u for u in _MEM_USERS.values()
            if low in {
                (u.get("credential") or "").lower(),
                (u.get("username") or "").lower(),
                (u.get("email") or "").lower(),
                (u.get("college_email") or "").lower(),
                (u.get("personal_email") or "").lower(),
                (u.get("rider_id") or "").lower(),
            }
        ),
        None,
    )


def _db_user_by_identifier(conn: Any, identifier: str) -> dict[str, Any] | None:
    key = identifier.strip()
    return conn.execute(
        """
        SELECT credential, username, email, college_email, personal_email, phone, name, role, canteens, rider_id,
               password_hash, reset_otp_hash, reset_otp_expires_at, reset_otp_attempts, reset_otp_target, is_active
        FROM users
        WHERE LOWER(credential) = LOWER(%s)
           OR (username IS NOT NULL AND LOWER(username) = LOWER(%s))
           OR LOWER(email) = LOWER(%s)
           OR (college_email IS NOT NULL AND LOWER(college_email) = LOWER(%s))
           OR (personal_email IS NOT NULL AND LOWER(personal_email) = LOWER(%s))
           OR (rider_id IS NOT NULL AND LOWER(rider_id) = LOWER(%s))
        LIMIT 1
        """,
        (key, key, key, key, key, key),
    ).fetchone()


def _mem_account_for_email(email: str) -> dict[str, Any]:
    row = _mem_user_by_email(email)
    if not row and is_student_email(email):
        fresh = _new_student_row(email)
        if fresh["credential"].lower() not in _MEM_USERS:
            row = _MEM_USERS[fresh["credential"].lower()] = fresh
    return _usable_row(row)


def _insert_db_session(conn: Any, credential: str) -> str:
    token = secrets.token_urlsafe(32)
    conn.execute(
        "INSERT INTO sessions (token_hash, user_credential, expires_at) VALUES (%s, %s, %s)",
        (hash_session_token(token), credential, datetime.now(timezone.utc) + timedelta(days=7)),
    )
    return token


def _open_mem_session(row: dict[str, Any]) -> tuple[str, Account]:
    account = _row_to_account(row)
    token = _sign_account_token(account)
    SESSIONS[token] = account
    return token, account


def _issue_session_for_email(email: str) -> tuple[str, Account]:
    if is_db_enabled():
        with get_conn() as conn:
            row = _db_account_for_email(conn, email)
            token = _insert_db_session(conn, row["credential"])
            conn.commit()
        return token, _row_to_account(row)
    return _open_mem_session(_mem_account_for_email(email))


def _account_has_password(email: str) -> bool:
    if is_db_enabled():
        with get_conn() as conn:
            row = conn.execute("SELECT password_hash FROM users WHERE LOWER(email) = %s LIMIT 1", (email,)).fetchone()
    else:
        row = _mem_user_by_email(email)
    return bool(row and row["password_hash"])


async def _run_auth(fn: Any, *args: Any) -> Any:
    return await run_db(fn, *args) if is_db_enabled() else fn(*args)


async def request_email_otp(email: str, purpose: str = "login") -> dict[str, str]:
    clean = email.strip().lower()
    if not _EMAIL_RE.match(clean):
        raise HTTPException(status_code=422, detail="Enter a valid email address")
    if purpose == "signup":
        if not is_student_email(clean):
            raise HTTPException(status_code=403, detail=f"Sign up with your campus email ({_campus_email_hint()}).")
        if await _run_auth(_account_has_password, clean):
            raise HTTPException(status_code=409, detail="This email already has an account. Sign in, or use Forgot password.")
    elif not await _run_auth(_is_permitted_otp_email, clean):
        raise HTTPException(status_code=403, detail=f"Use an approved campus email ({_campus_email_hint()}) or provisioned staff email.")
    code = f"{secrets.randbelow(900000) + 100000:06d}"
    await asyncio.to_thread(_send_smtp_email, clean, code, purpose)
    await _run_auth(_store_otp_challenge, clean, _hash_otp(clean, code, purpose))
    return {"message": f"A 6-digit code was sent to {clean}. Check your Outlook inbox and Junk Email folder. It expires in 10 minutes."}


def _consume_code(email: str, code: str, purpose: str) -> None:
    """Validate and burn a one-time code, or raise 401."""
    provided_hash = _hash_otp(email, code.strip(), purpose)
    if is_db_enabled():
        with get_conn() as conn:
            # Count the attempt first, in one statement, so parallel guesses cannot skip the limit.
            row = conn.execute(
                """
                UPDATE auth_otp_challenges SET attempts = attempts + 1
                WHERE email = %s AND expires_at > now() AND attempts < %s
                RETURNING code_hash
                """,
                (email, _OTP_MAX_ATTEMPTS),
            ).fetchone()
            valid = bool(row) and hmac.compare_digest(row["code_hash"], provided_hash)
            if valid:
                conn.execute("DELETE FROM auth_otp_challenges WHERE email = %s", (email,))
            conn.commit()
        if not valid:
            raise HTTPException(status_code=401, detail=_CODE_REJECTED)
        return

    challenge = _MEM_OTP_CHALLENGES.get(email)
    if not challenge or challenge["expires_at"] <= time.time() or challenge["attempts"] >= _OTP_MAX_ATTEMPTS:
        raise HTTPException(status_code=401, detail=_CODE_REJECTED)
    if not hmac.compare_digest(challenge["code_hash"], provided_hash):
        challenge["attempts"] += 1
        raise HTTPException(status_code=401, detail=_CODE_REJECTED)
    _MEM_OTP_CHALLENGES.pop(email, None)


def _verify_email_otp_sync(email: str, code: str) -> tuple[str, Account]:
    clean = email.strip().lower()
    if not _is_permitted_otp_email(clean):
        raise HTTPException(status_code=403, detail="Email is not authorized")
    _consume_code(clean, code, "login")
    return _issue_session_for_email(clean)


async def verify_email_otp(email: str, code: str) -> tuple[str, Account]:
    return await _run_auth(_verify_email_otp_sync, email, code)


def _revoke_mem_sessions(row: dict[str, Any]) -> None:
    row["tokens_valid_after"] = time.time()
    for token in [t for t, acc in SESSIONS.items() if acc.credential == row["credential"]]:
        SESSIONS.pop(token, None)


def _check_unique_profile_fields_mem(
    credential: str,
    username: str | None,
    college_email: str | None,
    personal_email: str | None,
    phone: str | None,
) -> None:
    cred_low = credential.lower()
    for u in _MEM_USERS.values():
        if u["credential"].lower() == cred_low:
            continue
        if username and (u.get("username") or "").lower() == username.lower():
            raise HTTPException(status_code=409, detail="Username is already taken")
        if college_email and college_email.lower() in {(u.get("college_email") or "").lower(), (u.get("email") or "").lower()}:
            raise HTTPException(status_code=409, detail="College email is already registered to another account")
        if personal_email and (u.get("personal_email") or "").lower() == personal_email.lower():
            raise HTTPException(status_code=409, detail="Personal email is already registered to another account")
        if phone and (u.get("phone") or "") == phone:
            raise HTTPException(status_code=409, detail="Phone number is already registered to another account")


def _set_password_with_code_sync(
    email: str,
    code: str,
    password: str,
    name: str | None,
    username: str | None = None,
    personal_email: str | None = None,
    phone: str | None = None,
) -> tuple[str, Account]:
    """Finish sign-up (``name`` given) or a password reset. Both end every older session."""
    clean = email.strip().lower()
    signup = name is not None
    if signup and _account_has_password(clean):
        raise HTTPException(status_code=409, detail="This email already has an account. Sign in, or use Forgot password.")
    clean_personal = personal_email.strip().lower() if personal_email and personal_email.strip() else None
    if clean_personal and not _EMAIL_RE.match(clean_personal):
        raise HTTPException(status_code=422, detail="Enter a valid personal email address")
    if clean_personal and clean_personal == clean:
        raise HTTPException(status_code=422, detail="Personal email must be different from your college email")
    clean_username = username.strip().lower() if username and username.strip() else None
    clean_phone = phone.strip().replace(" ", "") if phone and phone.strip() else None

    _consume_code(clean, code, "signup" if signup else "reset")
    pw_hash = hash_password(password)
    if is_db_enabled():
        try:
            with get_conn() as conn:
                row = _db_account_for_email(conn, clean)
                new_name = name or row["name"]
                new_username = clean_username or row.get("username") or row["credential"].lower()
                new_college = (row.get("college_email") or clean).lower()
                new_personal = clean_personal if clean_personal is not None else row.get("personal_email")
                new_phone = clean_phone if clean_phone is not None else row.get("phone")
                conn.execute(
                    """
                    UPDATE users
                    SET password_hash = %s,
                        name = %s,
                        username = %s,
                        college_email = %s,
                        personal_email = %s,
                        phone = %s,
                        reset_otp_hash = NULL,
                        reset_otp_expires_at = NULL,
                        reset_otp_attempts = 0,
                        reset_otp_target = NULL
                    WHERE credential = %s
                    """,
                    (pw_hash, new_name, new_username, new_college, new_personal, new_phone, row["credential"]),
                )
                conn.execute("DELETE FROM sessions WHERE user_credential = %s", (row["credential"],))
                token = _insert_db_session(conn, row["credential"])
                conn.commit()
                row = {**row, "name": new_name, "username": new_username, "college_email": new_college, "personal_email": new_personal, "phone": new_phone}
            return token, _row_to_account(row)
        except pg_errors.UniqueViolation as exc:
            raise HTTPException(status_code=409, detail="Username, email, or phone number is already in use") from exc

    row = _mem_account_for_email(clean)
    new_username = clean_username or row.get("username") or row["credential"].lower()
    new_college = (row.get("college_email") or clean).lower()
    new_personal = clean_personal if clean_personal is not None else row.get("personal_email")
    new_phone = clean_phone if clean_phone is not None else row.get("phone")
    _check_unique_profile_fields_mem(row["credential"], new_username, new_college, new_personal, new_phone)
    row.update(
        password_hash=pw_hash,
        name=name or row["name"],
        username=new_username,
        college_email=new_college,
        personal_email=new_personal,
        phone=new_phone,
        reset_otp_hash=None,
        reset_otp_expires_at=None,
        reset_otp_attempts=0,
        reset_otp_target=None,
    )
    _revoke_mem_sessions(row)
    return _open_mem_session(row)


async def register_student(
    name: str,
    email: str,
    password: str,
    code: str,
    username: str | None = None,
    personal_email: str | None = None,
    phone: str | None = None,
) -> tuple[str, Account]:
    return await _run_auth(_set_password_with_code_sync, email, code, password, name.strip(), username, personal_email, phone)


_FORGOT_GENERIC_MSG = (
    "If an account matches that identifier, a 6-digit verification code has been sent to the selected email address(es). "
    "It expires in 10 minutes."
)


def _prepare_forgot_reset_sync(identifier: str, target: str) -> tuple[list[str], str] | None:
    if is_db_enabled():
        with get_conn() as conn:
            row = _db_user_by_identifier(conn, identifier)
            if not row or not row["is_active"]:
                return None
            college = (row.get("college_email") or row.get("email") or "").strip().lower()
            personal = (row.get("personal_email") or "").strip().lower()
            recipients: list[str] = []
            if target in ("college", "both") and college:
                recipients.append(college)
            if target in ("personal", "both") and personal and personal not in recipients:
                recipients.append(personal)
            if not recipients:
                return None
            code = f"{secrets.randbelow(900000) + 100000:06d}"
            otp_hash = _hash_otp(row["credential"], code, "reset")
            conn.execute(
                """
                UPDATE users
                SET reset_otp_hash = %s,
                    reset_otp_expires_at = now() + interval '10 minutes',
                    reset_otp_attempts = 0,
                    reset_otp_target = %s
                WHERE credential = %s
                """,
                (otp_hash, target, row["credential"]),
            )
            conn.commit()
            return recipients, code

    row = _mem_user_by_identifier(identifier)
    if not row or not row["is_active"]:
        return None
    college = (row.get("college_email") or row.get("email") or "").strip().lower()
    personal = (row.get("personal_email") or "").strip().lower()
    recipients = []
    if target in ("college", "both") and college:
        recipients.append(college)
    if target in ("personal", "both") and personal and personal not in recipients:
        recipients.append(personal)
    if not recipients:
        return None
    code = f"{secrets.randbelow(900000) + 100000:06d}"
    row["reset_otp_hash"] = _hash_otp(row["credential"], code, "reset")
    row["reset_otp_expires_at"] = time.time() + _OTP_TTL_SEC
    row["reset_otp_attempts"] = 0
    row["reset_otp_target"] = target
    return recipients, code


async def forgot_password_otp(identifier: str, target: str = "college") -> dict[str, str]:
    prepared = await _run_auth(_prepare_forgot_reset_sync, identifier.strip(), target)
    if prepared:
        recipients, code = prepared
        for addr in recipients:
            await asyncio.to_thread(_send_smtp_email, addr, code, "reset")
    return {"message": _FORGOT_GENERIC_MSG}


def _reset_password_by_identifier_sync(identifier: str, code: str, new_password: str, require_user_otp: bool = True) -> tuple[str, Account] | None:
    if is_db_enabled():
        with get_conn() as conn:
            user = _db_user_by_identifier(conn, identifier)
            if not user or not user["is_active"]:
                if not require_user_otp:
                    return None
                raise HTTPException(status_code=401, detail=_CODE_REJECTED)
            if not user.get("reset_otp_hash"):
                if not require_user_otp:
                    return None
                raise HTTPException(status_code=401, detail=_CODE_REJECTED)
            row = conn.execute(
                """
                UPDATE users
                SET reset_otp_attempts = COALESCE(reset_otp_attempts, 0) + 1
                WHERE credential = %s
                  AND reset_otp_hash IS NOT NULL
                  AND reset_otp_expires_at > now()
                  AND COALESCE(reset_otp_attempts, 0) < %s
                RETURNING reset_otp_hash
                """,
                (user["credential"], _OTP_MAX_ATTEMPTS),
            ).fetchone()
            provided = _hash_otp(user["credential"], code.strip(), "reset")
            valid = bool(row and row.get("reset_otp_hash")) and hmac.compare_digest(row["reset_otp_hash"], provided)
            if not valid:
                conn.commit()
                raise HTTPException(status_code=401, detail=_CODE_REJECTED)
            pw_hash = hash_password(new_password)
            conn.execute(
                """
                UPDATE users
                SET password_hash = %s,
                    reset_otp_hash = NULL,
                    reset_otp_expires_at = NULL,
                    reset_otp_attempts = 0,
                    reset_otp_target = NULL
                WHERE credential = %s
                """,
                (pw_hash, user["credential"]),
            )
            conn.execute("DELETE FROM sessions WHERE user_credential = %s", (user["credential"],))
            token = _insert_db_session(conn, user["credential"])
            conn.commit()
            return token, _row_to_account(user)

    user = _mem_user_by_identifier(identifier)
    if not user or not user["is_active"] or not user.get("reset_otp_hash"):
        if not require_user_otp:
            return None
        raise HTTPException(status_code=401, detail=_CODE_REJECTED)
    exp = user.get("reset_otp_expires_at")
    attempts = int(user.get("reset_otp_attempts") or 0)
    if not exp or exp <= time.time() or attempts >= _OTP_MAX_ATTEMPTS:
        raise HTTPException(status_code=401, detail=_CODE_REJECTED)
    user["reset_otp_attempts"] = attempts + 1
    provided = _hash_otp(user["credential"], code.strip(), "reset")
    if not hmac.compare_digest(str(user["reset_otp_hash"]), provided):
        raise HTTPException(status_code=401, detail=_CODE_REJECTED)
    user["password_hash"] = hash_password(new_password)
    user["reset_otp_hash"] = None
    user["reset_otp_expires_at"] = None
    user["reset_otp_attempts"] = 0
    user["reset_otp_target"] = None
    _revoke_mem_sessions(user)
    return _open_mem_session(user)


async def reset_password_by_identifier(identifier: str, code: str, password: str) -> tuple[str, Account]:
    res = await _run_auth(_reset_password_by_identifier_sync, identifier.strip(), code, password, False)
    if res is not None:
        return res
    clean = identifier.strip().lower()
    if _EMAIL_RE.match(clean):
        return await _run_auth(_set_password_with_code_sync, clean, code, password, None)
    raise HTTPException(status_code=401, detail=_CODE_REJECTED)


async def reset_password(email: str, code: str, password: str) -> tuple[str, Account]:
    return await reset_password_by_identifier(email, code, password)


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
        "iat": time.time(),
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
        user = _MEM_USERS.get(str(data["credential"]).lower())
        if user and float(data.get("iat", 0)) < user.get("tokens_valid_after", 0):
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


def _check_password(row: dict[str, Any], password: str | None) -> None:
    stored = row["password_hash"]
    if stored:
        if not password or not verify_password(password, stored):
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid password for this account")
        return
    if row["role"] == "STUDENT":
        if row["credential"] in _DEMO_STUDENTS:
            demo_password = _env_value("DEMO_STUDENT_PASSWORD", _DEFAULT_DEMO_PASSWORD)
            if demo_password and password and hmac.compare_digest(password.encode(), demo_password.encode()):
                return
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="No password is set for this account yet. Choose Sign Up to verify your campus email and create one.",
        )
    if enforce_staff_passwords():
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Password login is required for staff accounts; set a password or sign in via Email OTP.")


def _db_login(credential: str, password: str | None) -> tuple[str, Account]:
    with get_conn() as conn:
        row = _db_user_by_identifier(conn, credential)
        if not row or not row["is_active"]:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Account not found. Check your roll number or register first.")
        _check_password(row, password)
        conn.execute("DELETE FROM sessions WHERE expires_at <= now()")
        token = _insert_db_session(conn, row["credential"])
        conn.commit()
    return token, _row_to_account(row)


def _mem_login(credential: str, password: str | None) -> tuple[str, Account]:
    row = _mem_user_by_identifier(credential)
    if not row or not row["is_active"]:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Account not found. Check your credential or register first.")
    _check_password(row, password)
    return _open_mem_session(row)


def get_user_profile_sync(credential: str) -> dict[str, Any]:
    if is_db_enabled():
        with get_conn() as conn:
            row = conn.execute(
                "SELECT credential, username, name, role, email, college_email, personal_email, phone FROM users WHERE credential = %s LIMIT 1",
                (credential,),
            ).fetchone()
    else:
        row = _MEM_USERS.get(credential.lower())
    if not row:
        raise HTTPException(status_code=404, detail="Account not found")
    return {
        "credential": row["credential"],
        "username": row.get("username") or row["credential"].lower(),
        "name": row["name"],
        "role": row["role"],
        "college_email": row.get("college_email") or row.get("email"),
        "personal_email": row.get("personal_email"),
        "phone": row.get("phone"),
    }


def update_user_profile_sync(
    credential: str,
    username: str | None,
    college_email: str | None,
    personal_email: str | None,
    phone: str | None,
) -> dict[str, Any]:
    clean_college = college_email.strip().lower() if college_email and college_email.strip() else None
    clean_personal = personal_email.strip().lower() if personal_email and personal_email.strip() else None
    if clean_college and not _EMAIL_RE.match(clean_college):
        raise HTTPException(status_code=422, detail="Enter a valid college email address")
    if clean_personal and not _EMAIL_RE.match(clean_personal):
        raise HTTPException(status_code=422, detail="Enter a valid personal email address")
    if clean_college and clean_personal and clean_college == clean_personal:
        raise HTTPException(status_code=422, detail="Personal email must be different from your college email")

    if is_db_enabled():
        try:
            with get_conn() as conn:
                current = get_user_profile_sync(credential)
                new_username = username or current["username"]
                new_college = clean_college if college_email is not None else current["college_email"]
                new_personal = clean_personal if personal_email is not None else current["personal_email"]
                new_phone = phone if phone is not None else current["phone"]
                conn.execute(
                    """
                    UPDATE users
                    SET username = %s,
                        college_email = %s,
                        email = COALESCE(%s, email),
                        personal_email = %s,
                        phone = %s
                    WHERE credential = %s
                    """,
                    (new_username, new_college, new_college, new_personal, new_phone, credential),
                )
                conn.commit()
            return get_user_profile_sync(credential)
        except pg_errors.UniqueViolation as exc:
            raise HTTPException(status_code=409, detail="Username, email, or phone number is already in use") from exc

    row = _MEM_USERS.get(credential.lower())
    if not row:
        raise HTTPException(status_code=404, detail="Account not found")
    new_username = username or row.get("username") or row["credential"].lower()
    new_college = clean_college if college_email is not None else (row.get("college_email") or row.get("email"))
    new_personal = clean_personal if personal_email is not None else row.get("personal_email")
    new_phone = phone if phone is not None else row.get("phone")
    _check_unique_profile_fields_mem(credential, new_username, new_college, new_personal, new_phone)
    row.update(username=new_username, college_email=new_college, email=new_college or row.get("email"), personal_email=new_personal, phone=new_phone)
    return get_user_profile_sync(credential)


async def get_user_profile(credential: str) -> dict[str, Any]:
    return await _run_auth(get_user_profile_sync, credential)


async def update_user_profile(
    credential: str,
    username: str | None,
    college_email: str | None,
    personal_email: str | None,
    phone: str | None,
) -> dict[str, Any]:
    return await _run_auth(update_user_profile_sync, credential, username, college_email, personal_email, phone)


def account_has_password_by_credential(credential: str) -> bool:
    if is_db_enabled():
        with get_conn() as conn:
            row = conn.execute("SELECT password_hash FROM users WHERE credential = %s LIMIT 1", (credential,)).fetchone()
    else:
        row = _MEM_USERS.get(credential.lower())
    return bool(row and row.get("password_hash"))


def login_sync(credential: str, password: str | None = None) -> tuple[str, Account]:
    if is_db_enabled():
        return _db_login(credential, password)
    return _mem_login(credential, password)


async def login(credential: str, password: str | None = None) -> tuple[str, Account]:
    if is_db_enabled():
        return await run_db(_db_login, credential, password)
    return _mem_login(credential, password)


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


def _current_password_ok(credential: str, password: str | None) -> bool:
    if is_db_enabled():
        with get_conn() as conn:
            row = conn.execute("SELECT password_hash FROM users WHERE credential = %s", (credential,)).fetchone()
    else:
        row = _MEM_USERS.get(credential.lower())
    stored = row["password_hash"] if row else None
    return not stored or bool(password and verify_password(password, stored))


async def require_current_password(account: Account, password: str | None) -> None:
    if not await _run_auth(_current_password_ok, account.credential, password):
        raise HTTPException(status_code=403, detail="Current password is incorrect")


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
