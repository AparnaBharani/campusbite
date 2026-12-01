"""Create/migrate the Campus Connect PostgreSQL database and scale user count (1K -> 9K+).

Usage:
  python backend/seed_users.py --count 1200
  python backend/seed_users.py --count 9000
"""
from __future__ import annotations

import argparse
import sys
import time
import urllib.parse
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from db import get_conn, get_database_url, init_db, seed_students  # noqa: E402


def ensure_database_exists(database_url: str) -> None:
    """Create the target database if it does not yet exist on the PostgreSQL server."""
    import psycopg

    parsed = urllib.parse.urlparse(database_url)
    db_name = parsed.path.lstrip("/") or "campus_connect"
    admin_url = urllib.parse.urlunparse(parsed._replace(path="/postgres"))
    try:
        with psycopg.connect(database_url, autocommit=True) as _:
            return
    except psycopg.OperationalError:
        with psycopg.connect(admin_url, autocommit=True) as conn:
            exists = conn.execute("SELECT 1 FROM pg_database WHERE datname = %s", (db_name,)).fetchone()
            if not exists:
                quoted = '"' + db_name.replace('"', '""') + '"'
                conn.execute(f"CREATE DATABASE {quoted}")
                print(f"Created PostgreSQL database: {db_name}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Seed Campus Connect users in PostgreSQL (1K to 9K+)")
    parser.add_argument("--count", type=int, default=1200, help="Target total student accounts (e.g. 1200 or 9000)")
    parser.add_argument("--database-url", type=str, default=None, help="Optional PostgreSQL connection URL")
    args = parser.parse_args()

    url = args.database_url or get_database_url()
    if not url:
        raise SystemExit(
            "ERROR: DATABASE_URL is not set. Add DATABASE_URL=postgresql://postgres:<password>@localhost:5432/campus_connect to backend/.env"
        )

    start = time.perf_counter()
    ensure_database_exists(url)
    if not init_db(url, seed_count=args.count):
        raise SystemExit("ERROR: Could not connect/initialize PostgreSQL database.")

    with get_conn() as conn:
        added = seed_students(conn, target_count=args.count)
        conn.commit()
        total_users = conn.execute("SELECT COUNT(*) AS cnt FROM users").fetchone()["cnt"]
        students = conn.execute("SELECT COUNT(*) AS cnt FROM users WHERE role = 'STUDENT'").fetchone()["cnt"]
        riders = conn.execute("SELECT COUNT(*) AS cnt FROM riders").fetchone()["cnt"]

    elapsed = time.perf_counter() - start
    print(f"Database ready in {elapsed:.2f}s | added={added} | total_users={total_users} | students={students} | riders={riders}")


if __name__ == "__main__":
    main()
