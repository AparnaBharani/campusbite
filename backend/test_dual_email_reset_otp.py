from __future__ import annotations

import os
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import patch

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from fastapi import HTTPException, Response  # noqa: E402
from pydantic import ValidationError  # noqa: E402
from starlette.requests import Request  # noqa: E402

import auth  # noqa: E402
import db  # noqa: E402
import main  # noqa: E402
from models import ForgotPasswordRequest, ProfileUpdateRequest, RegisterRequest, ResetPasswordRequest  # noqa: E402


def _fake_request(ip: str = "127.0.0.1") -> Request:
    scope = {
        "type": "http",
        "method": "POST",
        "path": "/",
        "headers": [],
        "client": (ip, 50000),
    }
    return Request(scope)


class TestBcryptAndSmtpWarning(unittest.TestCase):
    def test_bcrypt_cost_12_and_legacy_scrypt_compat(self) -> None:
        hashed = db.hash_password("Campus@2026")
        self.assertTrue(hashed.startswith("$2b$12$") or hashed.startswith("$2a$12$"))
        self.assertTrue(db.verify_password("Campus@2026", hashed))
        self.assertFalse(db.verify_password("WrongPass!", hashed))

        # Legacy scrypt hash still verifies cleanly
        import hashlib, secrets
        salt = secrets.token_bytes(16)
        derived = hashlib.scrypt(b"Legacy@123", salt=salt, n=16384, r=8, p=1)
        legacy = f"scrypt${salt.hex()}${derived.hex()}"
        self.assertTrue(db.verify_password("Legacy@123", legacy))

    def test_smtp_startup_warning_lists_missing_vars(self) -> None:
        env = {
            "SMTP_HOST": "smtp.gmail.com",
            "SMTP_PORT": "587",
            "SMTP_USER": "your-gmail@gmail.com",
            "SMTP_PASSWORD": "",
            "SMTP_FROM": "",
        }
        with patch.dict(os.environ, env, clear=False), patch.object(auth, "load_local_env", return_value={}):
            missing = auth.validate_smtp_startup_warning()
            self.assertEqual(set(missing), {"SMTP_USER", "SMTP_PASSWORD", "SMTP_FROM"})

    def test_smtp_startup_warning_clear_when_all_set(self) -> None:
        env = {
            "SMTP_HOST": "smtp.gmail.com",
            "SMTP_PORT": "587",
            "SMTP_USER": "mailer@gmail.com",
            "SMTP_PASSWORD": "real-app-password",
            "SMTP_FROM": "Campus Connect <mailer@gmail.com>",
        }
        with patch.dict(os.environ, env, clear=False), patch.object(auth, "load_local_env", return_value={}):
            missing = auth.validate_smtp_startup_warning()
            self.assertEqual(missing, [])


class TestDualEmailRegistrationAndReset(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self._orig_db = auth.is_db_enabled
        self._orig_main_db = main.is_db_enabled
        auth.is_db_enabled = lambda: False
        main.is_db_enabled = lambda: False
        self._created_creds: list[str] = []

    def tearDown(self) -> None:
        for cred in self._created_creds:
            auth._MEM_USERS.pop(cred.lower(), None)
        auth.is_db_enabled = self._orig_db
        main.is_db_enabled = self._orig_main_db

    def test_phone_e164_validation(self) -> None:
        with self.assertRaises(ValidationError):
            RegisterRequest(
                name="Test User",
                college_email="cb.sc.u4test01@cb.students.amrita.edu",
                phone="9876543210",  # missing +
                code="123456",
                password="Password@1",
            )
        req = RegisterRequest(
            name="Test User",
            college_email="CB.SC.U4TEST01@cb.students.amrita.edu",
            personal_email="Test.Personal@GMAIL.com",
            username="Test.User01",
            phone="+919876543210",
            code="123456",
            password="Password@1",
        )
        self.assertEqual(req.college_email, "cb.sc.u4test01@cb.students.amrita.edu")
        self.assertEqual(req.personal_email, "test.personal@gmail.com")
        self.assertEqual(req.username, "test.user01")
        self.assertEqual(req.phone, "+919876543210")

    async def test_register_dual_email_forgot_targets_and_reset_flow(self) -> None:
        sent: list[tuple[str, str, str]] = []

        def fake_send(to_email: str, code: str, purpose: str = "login") -> None:
            sent.append((to_email, code, purpose))

        with patch.object(auth, "_send_smtp_email", side_effect=fake_send):
            college = "cb.sc.u4dual01@cb.students.amrita.edu"
            personal = "dual.user01@gmail.com"
            self._created_creds.append("CB.SC.U4DUAL01")

            # 1. Request signup OTP & register with dual emails + username + phone
            await auth.request_email_otp(college, "signup")
            signup_code = sent[-1][1]
            token, acc = await auth.register_student(
                name="Dual Email Student",
                email=college,
                password="InitialPass@1",
                code=signup_code,
                username="dual.student",
                personal_email=personal,
                phone="+919811122233",
            )
            self.assertEqual(acc.credential, "CB.SC.U4DUAL01")

            # 2. Login works by username, college_email, and personal_email
            t_user, _ = await auth.login("dual.student", "InitialPass@1")
            t_col, _ = await auth.login(college, "InitialPass@1")
            t_per, _ = await auth.login(personal, "InitialPass@1")
            self.assertTrue(t_user and t_col and t_per)

            # 3. Profile read & update
            prof = await auth.get_user_profile(acc.credential)
            self.assertEqual(prof["username"], "dual.student")
            self.assertEqual(prof["college_email"], college)
            self.assertEqual(prof["personal_email"], personal)
            self.assertEqual(prof["phone"], "+919811122233")

            # 4. Forgot password -> target="both" sends OTP to both college & personal
            sent.clear()
            res_both = await main.auth_forgot_password(
                ForgotPasswordRequest(identifier="dual.student", target="both"),
                _fake_request(),
            )
            self.assertIn("If an account matches", res_both["message"])
            self.assertEqual({s[0] for s in sent}, {college, personal})
            otp_both = sent[0][1]
            self.assertEqual(sent[0][1], sent[1][1])

            # Unknown identifier returns exact same generic anti-enumeration message
            sent.clear()
            res_unknown = await main.auth_forgot_password(
                ForgotPasswordRequest(identifier="nobody_exists_999", target="college"),
                _fake_request(),
            )
            self.assertEqual(res_unknown["message"], res_both["message"])
            self.assertEqual(sent, [])

            # 5. Forgot password -> target="personal" sends ONLY to personal
            res_pers = await main.auth_forgot_password(
                ForgotPasswordRequest(identifier=personal, target="personal"),
                _fake_request(),
            )
            self.assertEqual([s[0] for s in sent], [personal])
            reset_code = sent[0][1]

            # 6. Max 5 attempts enforcement & clearing after success
            for _ in range(4):
                with self.assertRaises(HTTPException) as ctx:
                    await auth.reset_password_by_identifier("dual.student", "000000", "NewPass@123")
                self.assertEqual(ctx.exception.status_code, 401)

            # 5th attempt with valid code succeeds, clears OTP fields, and revokes old sessions
            out = await main.auth_reset_password_redirect_flow(
                ResetPasswordRequest(identifier="dual.student", code=reset_code, password="NewPassword@99"),
                _fake_request(),
                Response(),
            )
            self.assertIn("Password reset successfully", out["message"])
            user_row = auth._MEM_USERS["cb.sc.u4dual01"]
            self.assertIsNone(user_row["reset_otp_hash"])
            self.assertIsNone(user_row["reset_otp_expires_at"])
            self.assertEqual(user_row["reset_otp_attempts"], 0)
            self.assertIsNone(user_row["reset_otp_target"])
            self.assertTrue(user_row["password_hash"].startswith("$2b$12$") or user_row["password_hash"].startswith("$2a$12$"))

            # Old token revoked; new password works
            self.assertIsNone(await auth.resolve_session(token))
            _, acc_new = await auth.login(personal, "NewPassword@99")
            self.assertEqual(acc_new.credential, "CB.SC.U4DUAL01")

            # Reusing same OTP fails
            with self.assertRaises(HTTPException):
                await auth.reset_password_by_identifier("dual.student", reset_code, "Another@123")

    async def test_four_preset_students_shared_password_login(self) -> None:
        expected = [
            ("Ishu", "CB.SC.U4AIE24220"),
            ("Aparna", "CB.SC.U4CSE24107"),
            ("Thanur", "CB.ME.U4MEE23090"),
            ("Valli", "CB.AI.U4AID26004"),
        ]
        with patch.dict(os.environ, {"DEMO_STUDENT_PASSWORD": "Campus@2026"}, clear=False):
            for name, roll in expected:
                _, by_name = await auth.login(name, "Campus@2026")
                self.assertEqual(by_name.credential, roll)
                self.assertEqual(by_name.name, name)
                _, by_roll = await auth.login(roll, "Campus@2026")
                self.assertEqual(by_roll.credential, roll)
                self.assertEqual(by_roll.name, name)
                with self.assertRaises(HTTPException) as ctx:
                    await auth.login(name, "WrongPass")
                self.assertEqual(ctx.exception.status_code, 401)


if __name__ == "__main__":
    unittest.main()
