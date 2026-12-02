from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import time
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import Depends, Header, HTTPException, status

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
_TOKEN_TTL_SEC = 7 * 24 * 3600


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
    if not token:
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
    if not token:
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


async def current_account(authorization: str | None = Header(default=None)) -> Account:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Sign in to continue")
    account = await resolve_session(authorization[7:].strip())
    if account is None:
        raise HTTPException(status_code=401, detail="Session expired; sign in again")
    return account


def require_role(*roles: Role):
    async def dependency(account: Account = Depends(current_account)) -> Account:
        if account.role not in roles:
            raise HTTPException(status_code=403, detail="This account cannot perform that action")
        return account

    return dependency
