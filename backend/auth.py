from __future__ import annotations

import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import Depends, Header, HTTPException, status

from db import CORE_ACCOUNTS, get_conn, hash_password, hash_session_token, is_db_enabled, run_db, verify_password
from models import Role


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
    token = secrets.token_urlsafe(32)
    account = _row_to_account(row)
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
    token = secrets.token_urlsafe(32)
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
    return SESSIONS.get(token)


async def resolve_session(token: str) -> Account | None:
    if is_db_enabled():
        return await run_db(resolve_session_sync, token)
    return SESSIONS.get(token)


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
