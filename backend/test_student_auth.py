from __future__ import annotations

import os
import sys
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from fastapi import HTTPException
from pydantic import ValidationError

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import auth  # noqa: E402
from models import RegisterRequest  # noqa: E402

MTECH = "cb.en.p2aid24007@cb.students.amrita.edu"
SCHOLAR = "cb.en.d4cse23011@cb.students.amrita.edu"


class StudentAuthTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.codes: dict[str, str] = {}
        users = {key: dict(row) for key, row in auth._MEM_USERS.items()}
        self.addCleanup(lambda: (auth._MEM_USERS.clear(), auth._MEM_USERS.update(users)))
        sender = patch.object(auth, "_send_smtp_email", lambda to, code, purpose="login": self.codes.__setitem__(to, code))
        sender.start()
        self.addCleanup(sender.stop)
        env = patch.dict(os.environ, {"ALLOWED_STUDENT_DOMAINS": "cb.students.amrita.edu", "DEMO_STUDENT_PASSWORD": ""})
        env.start()
        self.addCleanup(env.stop)
        auth._MEM_OTP_CHALLENGES.clear()

    async def assert_status(self, status: int, awaitable) -> str:
        with self.assertRaises(HTTPException) as caught:
            await awaitable
        self.assertEqual(caught.exception.status_code, status)
        return caught.exception.detail

    async def sign_up(self, email: str, password: str = "first-pass-1"):
        await auth.request_email_otp(email, "signup")
        return await auth.register_student("Test Person", email, password, self.codes[email])

    async def test_roll_number_alone_no_longer_signs_a_student_in(self) -> None:
        detail = await self.assert_status(401, auth.login("CB.SC.U4AIE24220"))
        self.assertIn("Sign Up", detail)
        await self.assert_status(401, auth.login("CB.SC.U4AIE24220", "guess"))

    async def test_mtech_and_research_scholars_register_with_campus_mail(self) -> None:
        for email in (MTECH, SCHOLAR):
            _, account = await self.sign_up(email)
            self.assertEqual(account.credential, email.split("@")[0].upper())
            self.assertEqual(account.role.value, "STUDENT")
            _, again = await auth.login(account.credential, "first-pass-1")
            self.assertEqual(again.email, email)

    async def test_only_campus_mail_can_register(self) -> None:
        for email in ("someone@gmail.com", "x@cb.students.amrita.edu.evil.com", "a+b@cb.students.amrita.edu", "admin@amrita.edu"):
            await self.assert_status(403, auth.request_email_otp(email, "signup"))
        self.assertEqual(self.codes, {})

    async def test_register_needs_the_emailed_code(self) -> None:
        await auth.request_email_otp(MTECH, "signup")
        wrong = "000000"
        for _ in range(5):
            await self.assert_status(401, auth.register_student("Test Person", MTECH, "first-pass-1", wrong))
        # The right code is refused too once the attempts are used up.
        await self.assert_status(401, auth.register_student("Test Person", MTECH, "first-pass-1", self.codes[MTECH]))

    async def test_existing_account_cannot_be_registered_again(self) -> None:
        await self.sign_up(MTECH)
        await self.assert_status(409, auth.request_email_otp(MTECH, "signup"))

    async def test_staff_credential_cannot_be_taken_over_by_mailbox_name(self) -> None:
        email = "mc@cb.students.amrita.edu"
        await auth.request_email_otp(email, "login")
        await self.assert_status(409, auth.verify_email_otp(email, self.codes[email]))
        self.assertEqual(auth._MEM_USERS["mc"]["role"], "CANTEEN")

    async def test_forgot_password_replaces_password_and_ends_old_sessions(self) -> None:
        old_token, _ = await self.sign_up(MTECH)
        await auth.request_email_otp(MTECH, "reset")
        code = self.codes[MTECH]
        new_token, account = await auth.reset_password(MTECH, code, "second-pass-2")

        self.assertEqual(account.name, "Test Person")
        self.assertIsNone(await auth.resolve_session(old_token))
        self.assertIsNotNone(await auth.resolve_session(new_token))
        await self.assert_status(401, auth.login(MTECH, "first-pass-1"))
        await auth.login(MTECH, "second-pass-2")
        await self.assert_status(401, auth.reset_password(MTECH, code, "third-pass-3"))

    async def test_codes_only_work_for_the_purpose_they_were_sent_for(self) -> None:
        await self.sign_up(MTECH)
        await auth.request_email_otp(MTECH, "login")
        await self.assert_status(401, auth.reset_password(MTECH, self.codes[MTECH], "second-pass-2"))

    async def test_demo_password_only_applies_to_the_demo_student(self) -> None:
        with patch.dict(os.environ, {"DEMO_STUDENT_PASSWORD": "demo-pass"}):
            await auth.login("CB.SC.U4AIE24220", "demo-pass")
            await self.assert_status(401, auth.login("CB.SC.U4AIE24220"))
            await self.assert_status(401, auth.login("CB.SC.U4CSE2410001", "demo-pass"))

    def test_weak_password_is_rejected(self) -> None:
        with self.assertRaises(ValidationError):
            RegisterRequest(name="Test", email=MTECH, code="123456", password="short")


class EmailMessageTests(unittest.TestCase):
    def test_reset_mail_is_sent_with_outlook_friendly_headers(self) -> None:
        env = {
            "SMTP_HOST": "smtp.example.com", "SMTP_PORT": "587", "SMTP_SECURE": "false",
            "SMTP_USER": "sender@example.com", "SMTP_PASSWORD": "x", "SMTP_FROM": "Campus Connect <sender@example.com>",
        }
        client = MagicMock()
        with patch.dict(os.environ, env), patch.object(auth.smtplib, "SMTP") as smtp:
            smtp.return_value.__enter__.return_value = client
            auth._send_smtp_email(MTECH, "123456", "reset")
        client.starttls.assert_called_once()
        message = client.send_message.call_args.args[0]
        self.assertEqual(message["To"], MTECH)
        self.assertIn("password reset", message["Subject"])
        self.assertTrue(message["Date"])
        self.assertIn("@example.com>", message["Message-ID"])
        self.assertIn("123456", message.get_body(("plain",)).get_content())
        self.assertIn("123456", message.get_body(("html",)).get_content())


if __name__ == "__main__":
    unittest.main()
