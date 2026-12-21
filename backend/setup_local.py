"""One-time setup helpers. Secrets go to gitignored files and are never printed.

  python backend/setup_local.py db      Create and start a PostgreSQL database for this project only
  python backend/setup_local.py staff   Give every staff account a password, then require passwords
  python backend/setup_local.py email   Save email-sending details (Brevo by default) and send yourself a test email

To set staff passwords on another database (such as the live one), put its URL in DATABASE_URL first.
"""
from __future__ import annotations

import argparse
import getpass
import os
import secrets
import shutil
import smtplib
import subprocess
import sys
import tempfile
from email.message import EmailMessage
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import db  # noqa: E402

ENV_FILE = BACKEND_DIR / ".env"
DB_PORT = 15433
DB_HOME = Path(os.environ.get("LOCALAPPDATA") or Path.home() / ".local" / "share") / "campus-connect" / "pgdata"


def read_env(key: str) -> str:
    if ENV_FILE.is_file():
        for line in ENV_FILE.read_text(encoding="utf-8").splitlines():
            name, separator, value = line.partition("=")
            if separator and name.strip() == key:
                return value.strip().strip('"').strip("'")
    return ""


def write_env(values: dict[str, str]) -> None:
    """Update keys in backend/.env in place, keeping comments and every other line."""
    lines = ENV_FILE.read_text(encoding="utf-8").splitlines() if ENV_FILE.is_file() else []
    remaining = dict(values)
    for i, line in enumerate(lines):
        key = line.partition("=")[0].strip()
        if "=" in line and key in remaining:
            lines[i] = f"{key}={remaining.pop(key)}"
    lines += [f"{key}={value}" for key, value in remaining.items()]
    ENV_FILE.write_text("\n".join(lines) + "\n", encoding="utf-8")


def find_postgres() -> Path | None:
    on_path = shutil.which("pg_ctl")
    if on_path:
        return Path(on_path).parent
    root = Path(os.environ.get("ProgramFiles", "C:/Program Files")) / "PostgreSQL"
    versions = [path for path in root.glob("*/bin") if path.parent.name.isdigit() and (path / "pg_ctl.exe").is_file()]
    return max(versions, key=lambda path: int(path.parent.name), default=None)


def setup_db(start_only: bool) -> None:
    if start_only and not DB_HOME.is_dir():
        return
    postgres = find_postgres()
    if not postgres:
        raise SystemExit("PostgreSQL is not installed. Install it, or put a hosted DATABASE_URL in backend/.env.")
    if not DB_HOME.is_dir():
        if read_env("DATABASE_URL"):
            raise SystemExit("backend/.env already has a DATABASE_URL; leaving it alone.")
        password = secrets.token_urlsafe(24)
        DB_HOME.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory() as folder:
            password_file = Path(folder) / "pw"
            password_file.write_text(password, encoding="ascii")
            subprocess.run(
                [postgres / "initdb", "-D", DB_HOME, "-U", "campus", "-E", "UTF8", "-A", "scram-sha-256", f"--pwfile={password_file}"],
                check=True,
                stdout=subprocess.DEVNULL,
            )
        write_env({"DATABASE_URL": f"postgresql://campus:{password}@127.0.0.1:{DB_PORT}/postgres"})

    running = subprocess.run([postgres / "pg_ctl", "-D", DB_HOME, "status"], stdout=subprocess.DEVNULL).returncode == 0
    if not running:
        # Detach from this console so Ctrl+C or closing the window does not stop the database.
        flags = subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP if os.name == "nt" else 0
        subprocess.run(
            [postgres / "pg_ctl", "-D", DB_HOME, "-l", DB_HOME.parent / "postgres.log", "-o", f"-p {DB_PORT} -h 127.0.0.1", "-w", "start"],
            check=True,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=flags,
        )
    print(f"Campus Connect database is running on port {DB_PORT}.")


def setup_staff(output: Path) -> None:
    if output.exists():
        raise SystemExit(f"{output} already exists. Move it somewhere safe first so it is not overwritten.")
    if not db.init_db():
        raise SystemExit(f"Could not connect to the database: {db.db_status()['error']}")
    try:
        with db.get_conn() as conn:
            rows = conn.execute(
                "SELECT credential, role FROM users WHERE role <> 'STUDENT' AND password_hash IS NULL ORDER BY role, credential"
            ).fetchall()
            passwords = {row["credential"]: secrets.token_urlsafe(12) for row in rows}
            for credential, password in passwords.items():
                conn.execute("UPDATE users SET password_hash = %s WHERE credential = %s", (db.hash_password(password), credential))
                # Anyone who got in before a password existed must sign in again.
                conn.execute("DELETE FROM sessions WHERE user_credential = %s", (credential,))
            if passwords:
                # Saved before the commit, so a password can never be set without being recorded.
                output.write_text("".join(f"{name}: {value}\n" for name, value in passwords.items()), encoding="utf-8")
            conn.commit()
    finally:
        db.close_db()
    write_env({"ENFORCE_STAFF_PASSWORDS": "true"})
    print(f"Set {len(passwords)} staff passwords" + (f", saved in {output}" if passwords else "") + ". Staff now need a password to sign in.")


EMAIL_PROVIDERS = {
    "brevo": {
        "host": "smtp-relay.brevo.com",
        "steps": (
            "1. Sign up free at https://www.brevo.com\n"
            "2. Senders, Domains & Dedicated IPs > Senders > Add a sender, and confirm it from the email Brevo sends you\n"
            "3. SMTP & API > SMTP > Generate a new SMTP key (it can only send mail)"
        ),
        "login": "SMTP login shown on Brevo's SMTP page (ends in @smtp-brevo.com): ",
        "secret": "SMTP key (hidden while you paste): ",
    },
    "gmail": {
        "host": "smtp.gmail.com",
        "steps": "Use a Gmail account made only for this app, and create an App Password at https://myaccount.google.com/apppasswords",
        "login": "Gmail address that will send the codes: ",
        "secret": "App Password (hidden while you paste): ",
    },
    "outlook": {
        "host": "smtp.office365.com",
        "steps": "Use an Outlook / Microsoft 365 account with Authenticated SMTP enabled (or an App Password if 2FA is on).",
        "login": "Outlook / Office 365 email address: ",
        "secret": "Password or App Password (hidden while you paste): ",
    },
}


def setup_email(provider: str) -> None:
    settings = EMAIL_PROVIDERS[provider]
    print(settings["steps"])
    login = input(settings["login"]).strip()
    secret = getpass.getpass(settings["secret"]).strip()
    if provider in ("gmail", "outlook"):
        secret, sender = (secret.replace(" ", "") if provider == "gmail" else secret), login
    else:
        sender = input("Sender address you confirmed in Brevo: ").strip()
    recipient = input("Campus address to send a test email to: ").strip()
    message = EmailMessage()
    message["Subject"] = "Campus Connect test email"
    message["From"] = f"Campus Connect <{sender}>"
    message["To"] = recipient
    message.set_content("Email delivery works. Sign-up and password reset codes will arrive here.")
    try:
        with smtplib.SMTP(settings["host"], 587, timeout=20) as client:
            client.starttls()
            client.login(login, secret)
            client.send_message(message)
    except smtplib.SMTPAuthenticationError:
        raise SystemExit("The login or key was rejected. Nothing was saved.")
    except smtplib.SMTPException as exc:
        raise SystemExit(f"The email was refused ({exc}). Check the sender address is confirmed. Nothing was saved.")
    except OSError as exc:
        raise SystemExit(f"Could not reach {settings['host']} ({exc}). Check your connection. Nothing was saved.")
    write_env({
        "SMTP_HOST": settings["host"],
        "SMTP_PORT": "587",
        "SMTP_SECURE": "false",
        "SMTP_USER": login,
        "SMTP_PASSWORD": secret,
        "SMTP_FROM": f"Campus Connect <{sender}>",
    })
    print(f"Saved to backend/.env. Test email sent to {recipient}; check Outlook, including Junk Email.")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("db").add_argument("--start-only", action="store_true", help="start the database if it was created before")
    commands.add_parser("staff").add_argument("--output", type=Path, default=BACKEND_DIR / ".env.staff-passwords")
    commands.add_parser("email").add_argument("--provider", choices=sorted(EMAIL_PROVIDERS), default="brevo")
    args = parser.parse_args()
    if args.command == "db":
        setup_db(args.start_only)
    elif args.command == "staff":
        setup_staff(args.output)
    else:
        setup_email(args.provider)


if __name__ == "__main__":
    main()
