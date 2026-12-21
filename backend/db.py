from __future__ import annotations

import asyncio
import hashlib
import hmac
import logging
import os
import secrets
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Callable, Iterator, TypeVar

import bcrypt

from payments import load_local_env

log = logging.getLogger("campusbite.db")

T = TypeVar("T")
MIGRATIONS_DIR = Path(__file__).resolve().parent / "migrations"
DEFAULT_SEED_USERS = 1200

DEFAULT_MENU = [
    {"id": 3, "name": "Paneer Roll", "canteen": "MBA Canteen", "price": 70, "category": "Rolls", "vegetarian": True, "rating": 4.6, "available": True, "prep_minutes": 5},
    {"id": 4, "name": "Veg Sandwich", "canteen": "Main Canteen", "price": 45, "category": "Snacks", "vegetarian": True, "rating": 4.4, "available": True, "prep_minutes": 4},
    {"id": 5, "name": "Masala Dosa", "canteen": "IT Canteen", "price": 45, "category": "Meals", "vegetarian": True, "rating": 4.5, "available": True, "prep_minutes": 6},
    {"id": 6, "name": "Masala Dosa", "canteen": "MBA Canteen", "price": 40, "category": "Meals", "vegetarian": True, "rating": 4.7, "available": True, "prep_minutes": 6},
    {"id": 7, "name": "Fried Rice", "canteen": "Main Canteen", "price": 85, "category": "Meals", "vegetarian": True, "rating": 4.3, "available": True, "prep_minutes": 7},
    {"id": 8, "name": "Veg Fried Rice", "canteen": "IT Canteen", "price": 90, "category": "Meals", "vegetarian": True, "rating": 4.5, "available": True, "prep_minutes": 7},
    {"id": 9, "name": "Samosa", "canteen": "MBA Canteen", "price": 20, "category": "Snacks", "vegetarian": True, "rating": 4.8, "available": True, "prep_minutes": 3},
    {"id": 10, "name": "Lime Juice", "canteen": "Main Canteen", "price": 30, "category": "Drinks", "vegetarian": True, "rating": 4.6, "available": True, "prep_minutes": 2},
    {"id": 11, "name": "Paneer Roll", "canteen": "Main Canteen", "price": 75, "category": "Rolls", "vegetarian": True, "rating": 4.4, "available": True, "prep_minutes": 5},
    {"id": 12, "name": "Tea", "canteen": "IT Canteen", "price": 15, "category": "Drinks", "vegetarian": True, "rating": 4.7, "available": True, "prep_minutes": 2},
    {"id": 13, "name": "Cold Coffee", "canteen": "Main Canteen", "price": 45, "category": "Drinks", "vegetarian": True, "rating": 4.6, "available": True, "prep_minutes": 3},
    {"id": 14, "name": "Veg Puff", "canteen": "IT Canteen", "price": 25, "category": "Snacks", "vegetarian": True, "rating": 4.5, "available": True, "prep_minutes": 3},
    {"id": 15, "name": "Chilli Parotta", "canteen": "IT Canteen", "price": 70, "category": "Meals", "vegetarian": True, "rating": 4.6, "available": True, "prep_minutes": 7},
    {"id": 16, "name": "Filter Coffee", "canteen": "MBA Canteen", "price": 20, "category": "Drinks", "vegetarian": True, "rating": 4.8, "available": True, "prep_minutes": 2},
    {"id": 17, "name": "Veg Biryani", "canteen": "MBA Canteen", "price": 95, "category": "Meals", "vegetarian": True, "rating": 4.5, "available": True, "prep_minutes": 8},
    {"id": 18, "name": "Chole Bhature", "canteen": "Main Canteen", "price": 80, "category": "Meals", "vegetarian": True, "rating": 4.6, "available": True, "prep_minutes": 6},
    {"id": 19, "name": "Chicken Biryani", "canteen": "Main Canteen", "price": 120, "category": "Meals", "vegetarian": False, "rating": 4.7, "available": True, "prep_minutes": 9},
    {"id": 20, "name": "Egg Fried Rice", "canteen": "Main Canteen", "price": 85, "category": "Meals", "vegetarian": False, "rating": 4.4, "available": True, "prep_minutes": 6},
    {"id": 21, "name": "Chicken Roll", "canteen": "IT Canteen", "price": 85, "category": "Rolls", "vegetarian": False, "rating": 4.6, "available": True, "prep_minutes": 6},
    {"id": 22, "name": "Egg Puff", "canteen": "IT Canteen", "price": 30, "category": "Snacks", "vegetarian": False, "rating": 4.5, "available": True, "prep_minutes": 3},
]

DEFAULT_RIDERS = [
    ("RIDER-01", "Ravi"),
    ("RIDER-02", "Arjun"),
    ("RIDER-03", "Karthik"),
    ("RIDER-04", "Deepak"),
    ("RIDER-05", "Vikram"),
]

CORE_STUDENT_USERNAMES: dict[str, str] = {
    "CB.SC.U4AIE24220": "ishu",
    "CB.SC.U4CSE24107": "aparna",
    "CB.ME.U4MEE23090": "thanur",
    "CB.AI.U4AID26004": "valli",
}

CORE_ACCOUNTS = [
    ("CB.SC.U4AIE24220", "cb.sc.u4aie24220@cb.students.amrita.edu", "Ishu", "STUDENT", [], None),
    ("CB.SC.U4CSE24107", "cb.sc.u4cse24107@cb.students.amrita.edu", "Aparna", "STUDENT", [], None),
    ("CB.ME.U4MEE23090", "cb.me.u4mee23090@cb.students.amrita.edu", "Thanur", "STUDENT", [], None),
    ("CB.AI.U4AID26004", "cb.ai.u4aid26004@cb.students.amrita.edu", "Valli", "STUDENT", [], None),
    ("MC", "mc.canteen@amrita.edu", "Main Canteen Partner (MC)", "CANTEEN", ["Main Canteen"], None),
    ("IT", "it.canteen@amrita.edu", "IT Canteen Partner (IT)", "CANTEEN", ["IT Canteen"], None),
    ("MBA", "mba.canteen@amrita.edu", "MBA Canteen Partner (MBA)", "CANTEEN", ["MBA Canteen"], None),
    ("Admin1", "admin@amrita.edu", "Admin Ops (Admin1)", "ADMIN", [], None),
    ("Ravi", "ravi.rider01@amrita.edu", "Ravi (Campus Rider)", "RIDER", [], "RIDER-01"),
    ("Arjun", "arjun.rider02@amrita.edu", "Arjun (Campus Rider)", "RIDER", [], "RIDER-02"),
    ("Karthik", "karthik.rider03@amrita.edu", "Karthik (Campus Rider)", "RIDER", [], "RIDER-03"),
    ("Deepak", "deepak.rider04@amrita.edu", "Deepak (Campus Rider)", "RIDER", [], "RIDER-04"),
    ("Vikram", "vikram.rider05@amrita.edu", "Vikram (Campus Rider)", "RIDER", [], "RIDER-05"),
]

_pool: Any = None
_db_error: str | None = None
_SESSION_SECRET = os.environ.get("SESSION_SECRET", "").strip() or secrets.token_hex(32)


def get_database_url() -> str | None:
    env_url = os.environ.get("DATABASE_URL", "").strip()
    if env_url:
        return env_url
    backend_env = Path(__file__).resolve().parent / ".env"
    if backend_env.is_file():
        for raw_line in backend_env.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, _, value = line.partition("=")
            if key.strip() == "DATABASE_URL":
                cleaned = value.strip().strip('"').strip("'")
                return cleaned or None
    return None


def hash_session_token(token: str) -> str:
    local_env = load_local_env()
    secret = os.environ.get("SESSION_SECRET", "").strip() or local_env.get("SESSION_SECRET", "").strip() or _SESSION_SECRET
    return hmac.new(secret.encode("utf-8"), token.encode("utf-8"), hashlib.sha256).hexdigest()


def hash_password(password: str) -> str:
    """Hash password with bcrypt (cost 12)."""
    return bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt(rounds=12)).decode("ascii")


def verify_password(password: str, stored_hash: str) -> bool:
    try:
        if stored_hash.startswith(("$2a$", "$2b$", "$2y$")):
            return bcrypt.checkpw(password.encode("utf-8"), stored_hash.encode("ascii"))
        scheme, salt_hex, digest_hex = stored_hash.split("$", 2)
        if scheme != "scrypt":
            return False
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(digest_hex)
        actual = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=16384, r=8, p=1)
        return hmac.compare_digest(actual, expected)
    except Exception:
        return False


def is_db_enabled() -> bool:
    return _pool is not None


def db_status() -> dict[str, Any]:
    if _pool is not None:
        return {"backend": "postgresql", "connected": True, "error": None}
    return {"backend": "memory", "connected": False, "error": _db_error}


@contextmanager
def get_conn() -> Iterator[Any]:
    if _pool is None:
        raise RuntimeError("PostgreSQL pool is not initialized")
    with _pool.connection() as conn:
        yield conn


async def run_db(fn: Callable[..., T], *args: Any, **kwargs: Any) -> T:
    return await asyncio.to_thread(fn, *args, **kwargs)


def init_db(database_url: str | None = None, *, seed_count: int = DEFAULT_SEED_USERS) -> bool:
    global _pool, _db_error
    url = database_url if database_url is not None else get_database_url()
    if not url:
        _pool = None
        _db_error = "DATABASE_URL not configured in backend/.env"
        log.warning("DATABASE_URL not set; running with in-memory fallback store")
        return False

    pool: Any = None
    try:
        from psycopg.rows import dict_row
        from psycopg_pool import ConnectionPool

        local_env = load_local_env()
        min_size = int(os.environ.get("DB_POOL_MIN") or local_env.get("DB_POOL_MIN") or 2)
        max_size = int(os.environ.get("DB_POOL_MAX") or local_env.get("DB_POOL_MAX") or 25)
        pool = ConnectionPool(
            conninfo=url,
            min_size=min_size,
            max_size=max_size,
            timeout=5.0,
            kwargs={"row_factory": dict_row, "connect_timeout": 3},
            open=True,
        )
        with pool.connection() as conn:
            conn.execute("SELECT pg_advisory_lock(88421001)")
            try:
                for sql_file in sorted(MIGRATIONS_DIR.glob("*.sql")):
                    conn.execute(sql_file.read_text(encoding="utf-8"))
                _seed_initial_data(conn, seed_count=seed_count)
                conn.commit()
            except Exception:
                conn.rollback()
                raise
            finally:
                conn.execute("SELECT pg_advisory_unlock(88421001)")
        _pool = pool
        _db_error = None
        log.info("PostgreSQL pool ready (min=%s, max=%s)", min_size, max_size)
        return True
    except Exception as exc:
        if pool is not None:
            try:
                pool.close()
            except Exception:
                pass
        _pool = None
        _db_error = str(exc)
        log.exception("Failed to initialize PostgreSQL pool: %s", exc)
        return False


def close_db() -> None:
    global _pool
    if _pool is not None:
        _pool.close()
        _pool = None


def _seed_initial_data(conn: Any, *, seed_count: int = DEFAULT_SEED_USERS) -> None:
    from psycopg.types.json import Jsonb
    from parity import enrich_menu_item

    for raw_item in DEFAULT_MENU:
        item = enrich_menu_item(raw_item)
        conn.execute(
            """
            INSERT INTO menu_items (
              id, name, canteen, price, category, vegetarian, rating, available, prep_minutes,
              description, allergens, variants_json, addons_json
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (id) DO UPDATE SET
              description = CASE WHEN COALESCE(menu_items.description, '') = '' THEN EXCLUDED.description ELSE menu_items.description END,
              allergens = CASE WHEN cardinality(menu_items.allergens) = 0 THEN EXCLUDED.allergens ELSE menu_items.allergens END,
              variants_json = CASE WHEN jsonb_array_length(menu_items.variants_json) = 0 THEN EXCLUDED.variants_json ELSE menu_items.variants_json END,
              addons_json = CASE WHEN jsonb_array_length(menu_items.addons_json) = 0 THEN EXCLUDED.addons_json ELSE menu_items.addons_json END
            """,
            (
                item["id"],
                item["name"],
                item["canteen"],
                item["price"],
                item["category"],
                item["vegetarian"],
                item["rating"],
                item["available"],
                item.get("prep_minutes", 5),
                item["description"],
                item["allergens"],
                Jsonb(item["variants"]),
                Jsonb(item["addons"]),
            ),
        )

    for rider_id, name in DEFAULT_RIDERS:
        conn.execute(
            """
            INSERT INTO riders (id, name, status)
            VALUES (%s, %s, 'AVAILABLE')
            ON CONFLICT (id) DO NOTHING
            """,
            (rider_id, name),
        )

    for cred, email, name, role, canteens, rider_id in CORE_ACCOUNTS:
        uname = CORE_STUDENT_USERNAMES.get(cred, cred.lower())
        conn.execute(
            """
            INSERT INTO users (credential, username, email, college_email, name, role, canteens, rider_id)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (credential) DO UPDATE SET
              username = EXCLUDED.username,
              email = EXCLUDED.email,
              college_email = EXCLUDED.college_email,
              name = EXCLUDED.name,
              role = EXCLUDED.role,
              canteens = EXCLUDED.canteens,
              rider_id = EXCLUDED.rider_id
            """,
            (cred, uname, email, email.lower(), name, role, canteens, rider_id),
        )

    existing_students = conn.execute("SELECT COUNT(*) AS cnt FROM users WHERE role = 'STUDENT'").fetchone()["cnt"]
    if existing_students < seed_count:
        seed_students(conn, target_count=seed_count)


def seed_students(conn: Any, *, target_count: int = 1200) -> int:
    """Fast bulk-insert up to target_count realistic Amrita student records via temp table + COPY."""
    existing_creds = {
        row["credential"]
        for row in conn.execute("SELECT credential FROM users WHERE role = 'STUDENT'").fetchall()
    }
    if len(existing_creds) >= target_count:
        return 0

    needed = target_count - len(existing_creds)
    conn.execute(
        """
        CREATE TEMP TABLE _seed_users_stage (
            credential TEXT,
            email TEXT,
            name TEXT
        ) ON COMMIT DROP
        """
    )

    batches = [
        ("AIE", 24), ("CSE", 24), ("ECE", 24), ("EEE", 24), ("MEE", 24),
        ("AIE", 25), ("CSE", 25), ("ECE", 25), ("CYB", 25),
    ]
    rows: list[tuple[str, str, str]] = []
    seq = 1
    while len(rows) < needed:
        dept, year = batches[(seq - 1) % len(batches)]
        roll_num = 10001 + ((seq - 1) // len(batches))
        cred = f"CB.SC.U4{dept}{year}{roll_num:05d}"
        if cred not in existing_creds:
            existing_creds.add(cred)
            rows.append((cred, f"{cred.lower()}@cb.students.amrita.edu", f"Student {cred}"))
        seq += 1

    with conn.cursor().copy("COPY _seed_users_stage (credential, email, name) FROM STDIN") as copy:
        for row in rows:
            copy.write_row(row)

    result = conn.execute(
        """
        INSERT INTO users (credential, email, name, role, canteens, rider_id)
        SELECT credential, email, name, 'STUDENT', '{}', NULL
        FROM _seed_users_stage
        ON CONFLICT DO NOTHING
        """
    )
    return result.rowcount or 0
