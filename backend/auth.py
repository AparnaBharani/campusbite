from __future__ import annotations

import secrets
from dataclasses import dataclass

from fastapi import Depends, Header, HTTPException, status

from models import Role


@dataclass(frozen=True)
class Account:
    credential: str
    role: Role
    name: str
    canteens: tuple[str, ...] = ()
    rider_id: str | None = None


ACCOUNTS: dict[str, Account] = {
    "CB.SC.U4AIE24220": Account("CB.SC.U4AIE24220", Role.STUDENT, "Student (CB.SC.U4AIE24220)"),
    "MC": Account("MC", Role.CANTEEN, "Main Canteen Partner (MC)", ("Main Canteen", "IT Canteen")),
    "Ravi": Account("Ravi", Role.RIDER, "Ravi (Campus Rider)", rider_id="RIDER-01"),
    "Admin1": Account("Admin1", Role.ADMIN, "Admin Ops (Admin1)"),
}

SESSIONS: dict[str, Account] = {}


def login(credential: str) -> tuple[str, Account]:
    account = ACCOUNTS.get(credential.strip())
    if account is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Unknown test credential")
    token = secrets.token_urlsafe(32)
    SESSIONS[token] = account
    return token, account


def current_account(authorization: str | None = Header(default=None)) -> Account:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Sign in to continue")
    account = SESSIONS.get(authorization[7:].strip())
    if account is None:
        raise HTTPException(status_code=401, detail="Session expired; sign in again")
    return account


def require_role(*roles: Role):
    def dependency(account: Account = Depends(current_account)) -> Account:
        if account.role not in roles:
            raise HTTPException(status_code=403, detail="This account cannot perform that action")
        return account

    return dependency
