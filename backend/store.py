from __future__ import annotations

import json
import logging
from datetime import date, datetime, timedelta, timezone
from typing import Any
from uuid import uuid4
from zoneinfo import ZoneInfo

from fastapi import HTTPException

from auth import Account
from db import DEFAULT_MENU, DEFAULT_RIDERS, db_status, get_conn, is_db_enabled
from models import OrderStatus, Role
from parity import DEFAULT_COUPONS, DEFAULT_WALLET_BALANCE, enrich_menu_item

log = logging.getLogger("campusbite.store")
IST = ZoneInfo("Asia/Kolkata")
MAX_STUDENT_ORDERS_PER_DAY = 2
MAX_RIDER_ORDERS_PER_DAY = 15
WEEKLY_BADGE_TARGET = 100
MONTHLY_BADGE_TARGET = 300


def ist_today_date() -> date:
    return datetime.now(IST).date()


def parse_iso_to_ist_date(value: Any) -> date | None:
    if value is None:
        return None
    if isinstance(value, date) and not isinstance(value, datetime):
        return value
    if isinstance(value, datetime):
        dt = value if value.tzinfo else value.replace(tzinfo=timezone.utc)
        return dt.astimezone(IST).date()
    text = str(value).strip()
    if not text:
        return None
    if len(text) == 10 and text[4] == "-" and text[7] == "-":
        try:
            return date.fromisoformat(text)
        except ValueError:
            return None
    try:
        dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(IST).date()
    except ValueError:
        return None


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _serialize_order_item(row: dict[str, Any]) -> dict[str, Any]:
    raw_addons = row.get("addons_json") if "addons_json" in row else row.get("addons")
    if isinstance(raw_addons, str):
        try:
            raw_addons = json.loads(raw_addons)
        except Exception:
            raw_addons = []
    return {
        "item_id": row["item_id"],
        "name": row["name"],
        "quantity": row["quantity"],
        "unit_price": row["unit_price"],
        "vegetarian": bool(row["vegetarian"]),
        "variant_label": row.get("variant_label"),
        "addons": list(raw_addons or []),
    }


def _serialize_order_row(row: dict[str, Any], items: list[dict[str, Any]]) -> dict[str, Any]:
    created_at = row["created_at"].isoformat() if hasattr(row["created_at"], "isoformat") else str(row["created_at"])
    updated_at = row["updated_at"].isoformat() if hasattr(row["updated_at"], "isoformat") else str(row["updated_at"])
    raw_delivered = row.get("delivered_at")
    raw_sched_date = row.get("scheduled_date")
    raw_sched_for = row.get("scheduled_for")
    created_ist = parse_iso_to_ist_date(created_at)
    sched_date_str = (
        raw_sched_date.isoformat()
        if hasattr(raw_sched_date, "isoformat")
        else (str(raw_sched_date) if raw_sched_date else (created_ist.isoformat() if created_ist else None))
    )
    total_val = int(row["total"])
    return {
        "id": row["id"],
        "student": row["student"],
        "canteen": row["canteen"],
        "destination": row["destination"],
        "items": items,
        "subtotal": int(row.get("subtotal") or sum(i["quantity"] * i["unit_price"] for i in items)),
        "is_preorder": bool(row.get("is_preorder")),
        "preorder_slot": row.get("preorder_slot"),
        "total": total_val,
        "grand_total": int(row.get("grand_total") or total_val),
        "packaging_fee": int(row.get("packaging_fee") or 0),
        "gst_amount": int(row.get("gst_amount") or 0),
        "delivery_fee": int(row.get("delivery_fee") if row.get("delivery_fee") is not None else 25),
        "discount_amount": int(row.get("discount_amount") or 0),
        "rider_tip": int(row.get("rider_tip") or 0),
        "wallet_used": int(row.get("wallet_used") or 0),
        "coupon_code": row.get("coupon_code"),
        "cooking_instructions": row.get("cooking_instructions"),
        "delivery_instructions": row.get("delivery_instructions"),
        "no_contact_delivery": bool(row.get("no_contact_delivery")),
        "payment_channel": row.get("payment_channel") or "upi",
        "refund_status": row.get("refund_status") or "NONE",
        "refund_amount": int(row.get("refund_amount") or 0),
        "status": row["status"],
        "cancel_reason": row.get("cancel_reason"),
        "payment_status": row["payment_status"],
        "paid_to": row.get("paid_to"),
        "payment_gateway": row.get("payment_gateway"),
        "payment_method": row.get("payment_method"),
        "payment_app": row.get("payment_app"),
        "payment_id": row.get("payment_id"),
        "payment_utr": row.get("payment_utr"),
        "payment_note": row.get("payment_note"),
        "gateway_order_id": row.get("gateway_order_id"),
        "upi_id": row.get("upi_id"),
        "payment_mode": row.get("payment_mode"),
        "otp": row.get("otp"),
        "rider_id": row.get("rider_id"),
        "rider_name": row.get("rider_name"),
        "rider_status": row.get("rider_status"),
        "rider_accepted": bool(row.get("rider_accepted")),
        "rider_requested_at": row.get("rider_requested_at"),
        "canteen_confirmed": bool(row.get("canteen_confirmed")),
        "prep_minutes": row.get("prep_minutes", 6),
        "prep_duration_sec": row.get("prep_duration_sec", 360),
        "prep_remaining_sec": 0,
        "prep_started_at": row.get("prep_started_at"),
        "ready_for_pickup": bool(row.get("ready_for_pickup")),
        "batch_id": row.get("batch_id"),
        "batch_size": int(row.get("batch_size") or 1),
        "batched_with": list(row.get("batched_with") or []),
        "delivery_slot": row.get("delivery_slot"),
        "jit_state": None,
        "jit_hold_min": 0.0,
        "estimated_delivery_min": 0.0,
        "travel_eta_sec": 0,
        "total_eta_min": 0,
        "remaining_meters": 0,
        "pickup_remaining_meters": 0,
        "road_distance_m": row.get("road_distance_m", 0),
        "delivered_at": raw_delivered.isoformat() if hasattr(raw_delivered, "isoformat") else (str(raw_delivered) if raw_delivered else None),
        "scheduled_date": sched_date_str,
        "scheduled_for": raw_sched_for.isoformat() if hasattr(raw_sched_for, "isoformat") else (str(raw_sched_for) if raw_sched_for else None),
        "created_at": created_at,
        "updated_at": updated_at,
    }


def db_load_menu() -> list[dict[str, Any]]:
    if not is_db_enabled():
        return [
            enrich_menu_item(dict(item))
            for item in DEFAULT_MENU
            if not (item.get("canteen") == "MBA Canteen" and not item.get("vegetarian", True))
        ]
    prep_by_id = {item["id"]: item["prep_minutes"] for item in DEFAULT_MENU}
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT id, name, canteen, price, category, vegetarian, rating::float AS rating, available,
                   COALESCE(prep_minutes, 5) AS prep_minutes,
                   COALESCE(description, '') AS description,
                   COALESCE(allergens, '{}') AS allergens,
                   COALESCE(variants_json, '[]'::jsonb) AS variants,
                   COALESCE(addons_json, '[]'::jsonb) AS addons,
                   COALESCE(rating_count, 24) AS rating_count
            FROM menu_items
            WHERE COALESCE(archived, FALSE) = FALSE
              AND NOT (canteen = 'MBA Canteen' AND vegetarian = FALSE)
            ORDER BY id
            """
        ).fetchall()
    return [
        enrich_menu_item({**dict(row), "prep_minutes": int(row.get("prep_minutes") or prep_by_id.get(row["id"], 5))})
        for row in rows
    ]


def db_insert_menu_item(item: dict[str, Any]) -> dict[str, Any]:
    if not is_db_enabled():
        return enrich_menu_item(item)
    from psycopg.types.json import Jsonb

    enriched = enrich_menu_item(item)
    with get_conn() as conn:
        next_row = conn.execute("SELECT COALESCE(MAX(id), 0) + 1 AS next_id FROM menu_items").fetchone()
        next_id = int(next_row["next_id"])
        row = conn.execute(
            """
            INSERT INTO menu_items (
                id, name, canteen, price, category, vegetarian, rating, available, prep_minutes,
                description, allergens, variants_json, addons_json, rating_count, archived
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, FALSE)
            RETURNING id, name, canteen, price, category, vegetarian, rating::float AS rating, available,
                      prep_minutes, description, allergens, variants_json AS variants, addons_json AS addons, rating_count
            """,
            (
                next_id,
                enriched["name"],
                enriched["canteen"],
                enriched["price"],
                enriched["category"],
                enriched["vegetarian"],
                enriched.get("rating", 4.5),
                enriched.get("available", True),
                enriched.get("prep_minutes", 5),
                enriched.get("description", ""),
                list(enriched.get("allergens") or []),
                Jsonb(list(enriched.get("variants") or [])),
                Jsonb(list(enriched.get("addons") or [])),
                int(enriched.get("rating_count") or 24),
            ),
        ).fetchone()
        conn.commit()
    return enrich_menu_item(dict(row))


def db_update_menu_item(item: dict[str, Any]) -> None:
    if not is_db_enabled():
        return
    with get_conn() as conn:
        conn.execute(
            """
            UPDATE menu_items
            SET name = %s, price = %s, category = %s, vegetarian = %s, available = %s, prep_minutes = %s,
                description = %s, allergens = %s
            WHERE id = %s
            """,
            (
                item["name"],
                item["price"],
                item["category"],
                item["vegetarian"],
                item["available"],
                item.get("prep_minutes", 5),
                item.get("description", ""),
                list(item.get("allergens") or []),
                item["id"],
            ),
        )
        conn.commit()


def db_delete_menu_item(item_id: int) -> None:
    if not is_db_enabled():
        return
    with get_conn() as conn:
        used = conn.execute("SELECT 1 FROM order_items WHERE item_id = %s LIMIT 1", (item_id,)).fetchone()
        if used:
            conn.execute("UPDATE menu_items SET archived = TRUE, available = FALSE WHERE id = %s", (item_id,))
        else:
            conn.execute("DELETE FROM menu_items WHERE id = %s", (item_id,))
        conn.commit()


def db_bulk_menu_availability(canteen: str, available: bool) -> None:
    if not is_db_enabled():
        return
    with get_conn() as conn:
        conn.execute(
            "UPDATE menu_items SET available = %s WHERE canteen = %s AND COALESCE(archived, FALSE) = FALSE",
            (available, canteen),
        )
        conn.commit()


def db_load_active_orders() -> dict[str, dict[str, Any]]:
    if not is_db_enabled():
        return {}
    with get_conn() as conn:
        order_rows = conn.execute(
            "SELECT * FROM orders WHERE status NOT IN ('DELIVERED', 'CANCELLED') ORDER BY created_at DESC"
        ).fetchall()
        if not order_rows:
            return {}
        order_ids = [row["id"] for row in order_rows]
        item_rows = conn.execute(
            "SELECT order_id, item_id, name, quantity, unit_price, vegetarian, variant_label, addons_json FROM order_items WHERE order_id = ANY(%s)",
            (order_ids,),
        ).fetchall()
    items_by_order: dict[str, list[dict[str, Any]]] = {}
    for item in item_rows:
        items_by_order.setdefault(item["order_id"], []).append(_serialize_order_item(item))
    return {row["id"]: _serialize_order_row(row, items_by_order.get(row["id"], [])) for row in order_rows}


def db_insert_order(order: dict[str, Any]) -> None:
    if not is_db_enabled():
        return
    from psycopg import errors
    from psycopg.types.json import Jsonb

    payload = {
        **order,
        "delivered_at": order.get("delivered_at"),
        "scheduled_date": order.get("scheduled_date") or ist_today_date().isoformat(),
        "scheduled_for": order.get("scheduled_for"),
    }
    with get_conn() as conn:
        try:
            conn.execute(
                """
                INSERT INTO orders (
                    id, student, canteen, destination, total, subtotal,
                    is_preorder, preorder_slot, status, cancel_reason,
                    payment_status, paid_to, payment_gateway, payment_method, payment_app,
                    payment_id, payment_utr, payment_note, gateway_order_id, upi_id, payment_mode,
                    otp, rider_id, rider_name, rider_status, rider_accepted, rider_requested_at,
                    prep_minutes, prep_duration_sec, prep_started_at, road_distance_m, canteen_confirmed,
                    ready_for_pickup, batch_id, batch_size, batched_with, delivery_slot,
                    cooking_instructions, delivery_instructions, no_contact_delivery, coupon_code,
                    discount_amount, packaging_fee, gst_amount, delivery_fee, rider_tip, wallet_used,
                    grand_total, payment_channel, refund_status, refund_amount,
                    delivered_at, scheduled_date, scheduled_for
                ) VALUES (
                    %(id)s, %(student)s, %(canteen)s, %(destination)s, %(total)s, %(subtotal)s,
                    %(is_preorder)s, %(preorder_slot)s, %(status)s, %(cancel_reason)s,
                    %(payment_status)s, %(paid_to)s, %(payment_gateway)s, %(payment_method)s, %(payment_app)s,
                    %(payment_id)s, %(payment_utr)s, %(payment_note)s, %(gateway_order_id)s, %(upi_id)s, %(payment_mode)s,
                    %(otp)s, %(rider_id)s, %(rider_name)s, %(rider_status)s, %(rider_accepted)s, %(rider_requested_at)s,
                    %(prep_minutes)s, %(prep_duration_sec)s, %(prep_started_at)s, %(road_distance_m)s, %(canteen_confirmed)s,
                    %(ready_for_pickup)s, %(batch_id)s, %(batch_size)s, %(batched_with)s, %(delivery_slot)s,
                    %(cooking_instructions)s, %(delivery_instructions)s, %(no_contact_delivery)s, %(coupon_code)s,
                    %(discount_amount)s, %(packaging_fee)s, %(gst_amount)s, %(delivery_fee)s, %(rider_tip)s, %(wallet_used)s,
                    %(grand_total)s, %(payment_channel)s, %(refund_status)s, %(refund_amount)s,
                    %(delivered_at)s, %(scheduled_date)s, %(scheduled_for)s
                )
                """,
                payload,
            )
            for idx, item in enumerate(order["items"]):
                addons = list(item.get("addons") or [])
                cfg_key = f"{item.get('variant_label') or ''}|{','.join(a.get('name', '') for a in addons)}|{idx}"
                conn.execute(
                    """
                    INSERT INTO order_items (order_id, item_id, name, quantity, unit_price, vegetarian, variant_label, addons_json, item_config_key)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                    """,
                    (
                        order["id"],
                        item["item_id"],
                        item["name"],
                        item["quantity"],
                        item["unit_price"],
                        item["vegetarian"],
                        item.get("variant_label"),
                        Jsonb(addons),
                        cfg_key,
                    ),
                )
            conn.commit()
        except errors.UniqueViolation as exc:
            conn.rollback()
            raise HTTPException(409, "Order creation conflict with an existing constraint.") from exc


def db_update_order(order: dict[str, Any], *, event: dict[str, Any] | None = None) -> None:
    if not is_db_enabled():
        return
    from psycopg import errors

    payload = {
        **order,
        "delivered_at": order.get("delivered_at"),
        "scheduled_date": order.get("scheduled_date"),
        "scheduled_for": order.get("scheduled_for"),
    }
    with get_conn() as conn:
        try:
            conn.execute(
                """
                UPDATE orders SET
                    status = %(status)s,
                    cancel_reason = %(cancel_reason)s,
                    payment_status = %(payment_status)s,
                    paid_to = %(paid_to)s,
                    payment_gateway = %(payment_gateway)s,
                    payment_method = %(payment_method)s,
                    payment_app = %(payment_app)s,
                    payment_id = %(payment_id)s,
                    payment_utr = %(payment_utr)s,
                    payment_note = %(payment_note)s,
                    gateway_order_id = %(gateway_order_id)s,
                    upi_id = %(upi_id)s,
                    payment_mode = %(payment_mode)s,
                    otp = %(otp)s,
                    rider_id = %(rider_id)s,
                    rider_name = %(rider_name)s,
                    rider_status = %(rider_status)s,
                    rider_accepted = %(rider_accepted)s,
                    rider_requested_at = %(rider_requested_at)s,
                    prep_minutes = %(prep_minutes)s,
                    prep_duration_sec = %(prep_duration_sec)s,
                    prep_started_at = %(prep_started_at)s,
                    canteen_confirmed = %(canteen_confirmed)s,
                    ready_for_pickup = %(ready_for_pickup)s,
                    batch_id = %(batch_id)s,
                    batch_size = %(batch_size)s,
                    batched_with = %(batched_with)s,
                    delivery_slot = %(delivery_slot)s,
                    road_distance_m = %(road_distance_m)s,
                    payment_channel = %(payment_channel)s,
                    refund_status = %(refund_status)s,
                    refund_amount = %(refund_amount)s,
                    delivered_at = COALESCE(%(delivered_at)s, delivered_at),
                    scheduled_date = COALESCE(%(scheduled_date)s, scheduled_date),
                    scheduled_for = COALESCE(%(scheduled_for)s, scheduled_for),
                    updated_at = now()
                WHERE id = %(id)s
                """,
                payload,
            )
            if order.get("rider_id"):
                if order["status"] in (OrderStatus.DELIVERED.value, OrderStatus.CANCELLED.value):
                    conn.execute(
                        "UPDATE riders SET status = 'AVAILABLE', order_id = NULL, updated_at = now() WHERE id = %s",
                        (order["rider_id"],),
                    )
                else:
                    conn.execute(
                        "UPDATE riders SET status = %s, order_id = %s, updated_at = now() WHERE id = %s",
                        (order.get("rider_status") or "RIDER_REQUESTED", order["id"], order["rider_id"]),
                    )
            if event:
                conn.execute(
                    """
                    INSERT INTO payment_events (order_id, gateway, event_type, gateway_order_id, payment_id, utr, amount_paise, status)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                    """,
                    (
                        order["id"],
                        event["gateway"],
                        event["event_type"],
                        event.get("gateway_order_id"),
                        event.get("payment_id"),
                        event.get("utr"),
                        event["amount_paise"],
                        event["status"],
                    ),
                )
            conn.commit()
        except errors.UniqueViolation as exc:
            conn.rollback()
            raise HTTPException(409, "This UTR or active constraint conflicts with an existing order.") from exc


def db_fetch_visible_orders(account: Account) -> list[dict[str, Any]]:
    if not is_db_enabled():
        return []
    where_sql = "TRUE"
    params: tuple[Any, ...] = ()
    if account.role == Role.STUDENT:
        where_sql = "student = %s"
        params = (account.credential,)
    elif account.role == Role.CANTEEN:
        where_sql = "canteen = ANY(%s)"
        params = (list(account.canteens),)
    elif account.role == Role.RIDER:
        where_sql = "rider_id = %s"
        params = (account.rider_id or "",)

    with get_conn() as conn:
        order_rows = conn.execute(
            f"SELECT * FROM orders WHERE {where_sql} ORDER BY created_at DESC LIMIT 100",
            params,
        ).fetchall()
        if not order_rows:
            return []
        order_ids = [row["id"] for row in order_rows]
        item_rows = conn.execute(
            "SELECT order_id, item_id, name, quantity, unit_price, vegetarian, variant_label, addons_json FROM order_items WHERE order_id = ANY(%s)",
            (order_ids,),
        ).fetchall()
        review_rows = conn.execute(
            "SELECT order_id, student, canteen, rider_id, food_rating, rider_rating, tags, comment, created_at FROM order_reviews WHERE order_id = ANY(%s)",
            (order_ids,),
        ).fetchall()

    items_by_order: dict[str, list[dict[str, Any]]] = {}
    for item in item_rows:
        items_by_order.setdefault(item["order_id"], []).append(_serialize_order_item(item))
    reviews_by_order: dict[str, dict[str, Any]] = {
        r["order_id"]: {**dict(r), "created_at": r["created_at"].isoformat()}
        for r in review_rows
    }
    serialized = []
    for row in order_rows:
        entry = _serialize_order_row(row, items_by_order.get(row["id"], []))
        if row["id"] in reviews_by_order:
            entry["review"] = reviews_by_order[row["id"]]
        serialized.append(entry)
    return serialized


def db_fetch_order(order_id: str) -> dict[str, Any] | None:
    if not is_db_enabled():
        return None
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM orders WHERE id = %s LIMIT 1", (order_id,)).fetchone()
        if not row:
            return None
        items = conn.execute(
            "SELECT item_id, name, quantity, unit_price, vegetarian, variant_label, addons_json FROM order_items WHERE order_id = %s",
            (order_id,),
        ).fetchall()
        rev = conn.execute(
            "SELECT order_id, student, canteen, rider_id, food_rating, rider_rating, tags, comment, created_at FROM order_reviews WHERE order_id = %s LIMIT 1",
            (order_id,),
        ).fetchone()
    entry = _serialize_order_row(row, [_serialize_order_item(i) for i in items])
    if rev:
        entry["review"] = {**dict(rev), "created_at": rev["created_at"].isoformat()}
    return entry


def db_count_student_prior_orders(student: str) -> int:
    if not is_db_enabled():
        return 0
    with get_conn() as conn:
        row = conn.execute(
            "SELECT COUNT(*) AS cnt FROM orders WHERE student = %s AND status <> 'CANCELLED'",
            (student,),
        ).fetchone()
    return int((row or {}).get("cnt") or 0)


def db_utr_exists(utr: str, exclude_order_id: str) -> bool:
    if not is_db_enabled():
        return False
    with get_conn() as conn:
        row = conn.execute(
            "SELECT id FROM orders WHERE payment_utr = %s AND id <> %s LIMIT 1",
            (utr, exclude_order_id),
        ).fetchone()
    return row is not None


def db_get_stats(
    mem_user_count: int,
    mem_order_count: int,
    mem_active_orders: int,
    mem_student_count: int | None = None,
) -> dict[str, Any]:
    status_info = db_status()
    if not is_db_enabled():
        students = mem_student_count if mem_student_count is not None else max(0, mem_user_count - 7)
        return {
            **status_info,
            "total_users": mem_user_count,
            "students": students,
            "riders": len(DEFAULT_RIDERS),
            "total_orders": mem_order_count,
            "active_orders": mem_active_orders,
            "paid_orders": 0,
            "capacity_target": "9,000+ users (set DATABASE_URL in backend/.env for PostgreSQL persistence)",
        }
    with get_conn() as conn:
        counts = conn.execute(
            """
            SELECT
              (SELECT COUNT(*) FROM users) AS total_users,
              (SELECT COUNT(*) FROM users WHERE role = 'STUDENT') AS students,
              (SELECT COUNT(*) FROM riders) AS riders,
              (SELECT COUNT(*) FROM orders) AS total_orders,
              (SELECT COUNT(*) FROM orders WHERE status NOT IN ('DELIVERED', 'CANCELLED')) AS active_orders,
              (SELECT COUNT(*) FROM orders WHERE payment_status = 'PAID') AS paid_orders
            """
        ).fetchone()
    return {
        **status_info,
        **counts,
        "capacity_target": "9,000+ users (PostgreSQL indexed + connection pooled)",
    }


def db_record_demand(items: list[dict[str, Any]]) -> None:
    if not is_db_enabled() or not items:
        return
    with get_conn() as conn:
        for item in items:
            conn.execute(
                "INSERT INTO demand_history (menu_item_id, occurred_at, quantity, source) VALUES (%s, now(), %s, 'order')",
                (int(item["item_id"]), int(item["quantity"])),
            )
        conn.execute("DELETE FROM demand_history WHERE occurred_at < now() - interval '28 days'")
        conn.commit()


def db_fetch_order_sequences(student: str | None = None, *, limit: int = 3000) -> list[dict[str, Any]]:
    """Delivered baskets, oldest first: one student's recent history, or the campus-wide training window."""
    where, params = ("AND o.student = %s", (student, 50)) if student else ("", (limit,))
    with get_conn() as conn:
        rows = conn.execute(
            f"""
            SELECT recent.student, recent.created_at, array_agg(DISTINCT oi.item_id) AS item_ids
            FROM (
                SELECT o.id, o.student, o.created_at FROM orders o
                WHERE o.status = 'DELIVERED' AND o.created_at >= now() - interval '180 days' {where}
                ORDER BY o.created_at DESC LIMIT %s
            ) recent
            JOIN order_items oi ON oi.order_id = recent.id
            GROUP BY recent.id, recent.student, recent.created_at
            ORDER BY recent.created_at
            """,
            params,
        ).fetchall()
    return [dict(row) for row in rows]


def db_fetch_demand_history(student_credential: str) -> tuple[list[dict[str, Any]], set[int]]:
    if not is_db_enabled():
        return [], set()
    with get_conn() as conn:
        history_rows = conn.execute(
            "SELECT menu_item_id, occurred_at, quantity FROM demand_history WHERE occurred_at >= now() - interval '28 days'"
        ).fetchall()
        pref_rows = conn.execute(
            """
            SELECT DISTINCT oi.item_id
            FROM orders o
            JOIN order_items oi ON oi.order_id = o.id
            WHERE o.student = %s AND o.created_at >= now() - interval '180 days'
            """,
            (student_credential,),
        ).fetchall()
    return [dict(r) for r in history_rows], {int(r["item_id"]) for r in pref_rows}


_MEM_PROFILES: dict[str, dict[str, Any]] = {}
_MEM_WALLET_LEDGER: list[dict[str, Any]] = []
_MEM_ADDRESSES: dict[str, dict[str, Any]] = {}
_MEM_REVIEWS: dict[str, dict[str, Any]] = {}
_MEM_MESSAGES: dict[str, list[dict[str, Any]]] = {}
_MEM_TICKETS: dict[str, dict[str, Any]] = {}


def reset_parity_memory() -> None:
    _MEM_PROFILES.clear()
    _MEM_WALLET_LEDGER.clear()
    _MEM_ADDRESSES.clear()
    _MEM_REVIEWS.clear()
    _MEM_MESSAGES.clear()
    _MEM_TICKETS.clear()


def _mem_profile(credential: str) -> dict[str, Any]:
    return _MEM_PROFILES.setdefault(
        credential,
        {"wallet_balance": DEFAULT_WALLET_BALANCE, "campus_one_member": False},
    )


def store_get_profile(credential: str) -> dict[str, Any]:
    if not is_db_enabled():
        prof = _mem_profile(credential)
        ledger = [row for row in _MEM_WALLET_LEDGER if row["student"] == credential][-20:]
        return {
            "wallet_balance": int(prof["wallet_balance"]),
            "campus_one_member": bool(prof["campus_one_member"]),
            "wallet_ledger": list(reversed(ledger)),
        }
    with get_conn() as conn:
        user_row = conn.execute(
            "SELECT COALESCE(wallet_balance, 150) AS wallet_balance, COALESCE(campus_one_member, FALSE) AS campus_one_member FROM users WHERE credential = %s LIMIT 1",
            (credential,),
        ).fetchone()
        ledger_rows = conn.execute(
            "SELECT id, order_id, delta, reason, created_at FROM wallet_ledger WHERE student = %s ORDER BY created_at DESC LIMIT 20",
            (credential,),
        ).fetchall()
    return {
        "wallet_balance": int(user_row["wallet_balance"]) if user_row else DEFAULT_WALLET_BALANCE,
        "campus_one_member": bool(user_row["campus_one_member"]) if user_row else False,
        "wallet_ledger": [
            {
                "id": row["id"],
                "order_id": row["order_id"],
                "delta": int(row["delta"]),
                "reason": row["reason"],
                "created_at": row["created_at"].isoformat() if hasattr(row["created_at"], "isoformat") else str(row["created_at"]),
            }
            for row in ledger_rows
        ],
    }


def store_set_campus_one(credential: str, active: bool) -> dict[str, Any]:
    if not is_db_enabled():
        prof = _mem_profile(credential)
        prof["campus_one_member"] = bool(active)
        return store_get_profile(credential)
    with get_conn() as conn:
        conn.execute("UPDATE users SET campus_one_member = %s WHERE credential = %s", (bool(active), credential))
        conn.commit()
    return store_get_profile(credential)


def store_adjust_wallet(credential: str, delta: int, reason: str, order_id: str | None = None) -> int:
    if delta == 0:
        return store_get_profile(credential)["wallet_balance"]
    if not is_db_enabled():
        prof = _mem_profile(credential)
        next_bal = int(prof["wallet_balance"]) + int(delta)
        if next_bal < 0:
            raise HTTPException(409, "Insufficient Campus Wallet balance")
        prof["wallet_balance"] = next_bal
        _MEM_WALLET_LEDGER.append(
            {"id": len(_MEM_WALLET_LEDGER) + 1, "student": credential, "order_id": order_id, "delta": int(delta), "reason": reason, "created_at": _now_iso()}
        )
        return next_bal
    with get_conn() as conn:
        if delta < 0:
            row = conn.execute(
                """
                UPDATE users SET wallet_balance = COALESCE(wallet_balance, 150) + %s
                WHERE credential = %s AND COALESCE(wallet_balance, 150) + %s >= 0
                RETURNING wallet_balance
                """,
                (int(delta), credential, int(delta)),
            ).fetchone()
            if not row:
                conn.rollback()
                raise HTTPException(409, "Insufficient Campus Wallet balance")
        else:
            row = conn.execute(
                "UPDATE users SET wallet_balance = COALESCE(wallet_balance, 150) + %s WHERE credential = %s RETURNING wallet_balance",
                (int(delta), credential),
            ).fetchone()
            if not row:
                conn.rollback()
                raise HTTPException(404, "Student account not found")
        conn.execute(
            "INSERT INTO wallet_ledger (student, order_id, delta, reason) VALUES (%s, %s, %s, %s)",
            (credential, order_id, int(delta), reason),
        )
        conn.commit()
    return int(row["wallet_balance"])


def store_list_coupons() -> list[dict[str, Any]]:
    if not is_db_enabled():
        return [dict(c) for c in DEFAULT_COUPONS if c.get("active", True)]
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM coupons WHERE active = TRUE ORDER BY min_order ASC").fetchall()
    return [dict(r) for r in rows]


def store_get_coupon(code: str | None) -> dict[str, Any] | None:
    clean = (code or "").strip().upper()
    if not clean:
        return None
    if not is_db_enabled():
        return next((dict(c) for c in DEFAULT_COUPONS if c["code"] == clean), None)
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM coupons WHERE code = %s LIMIT 1", (clean,)).fetchone()
    return dict(row) if row else None


def store_list_addresses(credential: str) -> list[dict[str, Any]]:
    if not is_db_enabled():
        items = [dict(a) for a in _MEM_ADDRESSES.values() if a["student"] == credential]
        return sorted(items, key=lambda x: x["created_at"], reverse=True)
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT id, student, label, landmark, note, lat, lon, created_at FROM saved_addresses WHERE student = %s ORDER BY created_at DESC",
            (credential,),
        ).fetchall()
    return [
        {**dict(r), "created_at": r["created_at"].isoformat() if hasattr(r["created_at"], "isoformat") else str(r["created_at"])}
        for r in rows
    ]


def store_save_address(credential: str, *, label: str, landmark: str, note: str, lat: float | None, lon: float | None) -> dict[str, Any]:
    addr_id = f"ADDR-{str(uuid4())[:6].upper()}"
    entry = {"id": addr_id, "student": credential, "label": label.strip(), "landmark": landmark, "note": note.strip(), "lat": lat, "lon": lon, "created_at": _now_iso()}
    if not is_db_enabled():
        _MEM_ADDRESSES[addr_id] = entry
        return entry
    with get_conn() as conn:
        row = conn.execute(
            """
            INSERT INTO saved_addresses (id, student, label, landmark, note, lat, lon)
            VALUES (%s, %s, %s, %s, %s, %s, %s)
            RETURNING id, student, label, landmark, note, lat, lon, created_at
            """,
            (addr_id, credential, entry["label"], landmark, entry["note"], lat, lon),
        ).fetchone()
        conn.commit()
    return {**dict(row), "created_at": row["created_at"].isoformat()}


def store_delete_address(credential: str, addr_id: str) -> bool:
    if not is_db_enabled():
        existing = _MEM_ADDRESSES.get(addr_id)
        if not existing or existing["student"] != credential:
            return False
        _MEM_ADDRESSES.pop(addr_id, None)
        return True
    with get_conn() as conn:
        res = conn.execute("DELETE FROM saved_addresses WHERE id = %s AND student = %s", (addr_id, credential))
        conn.commit()
        return (res.rowcount or 0) > 0


def store_save_review(order: dict[str, Any], *, food_rating: int, rider_rating: int, tags: list[str], comment: str, menu_list: list[dict[str, Any]]) -> dict[str, Any]:
    order_id = order["id"]
    clean_tags = [t.strip()[:40] for t in tags if t.strip()][:8]
    entry = {
        "order_id": order_id,
        "student": order["student"],
        "canteen": order["canteen"],
        "rider_id": order.get("rider_id"),
        "food_rating": int(food_rating),
        "rider_rating": int(rider_rating),
        "tags": clean_tags,
        "comment": comment.strip(),
        "created_at": _now_iso(),
    }
    ordered_ids = {int(i["item_id"]) for i in order.get("items", [])}
    if not is_db_enabled():
        if order_id in _MEM_REVIEWS:
            raise HTTPException(409, "You have already rated this order")
        _MEM_REVIEWS[order_id] = entry
        for item in menu_list:
            if int(item["id"]) in ordered_ids:
                cnt = int(item.get("rating_count") or 24)
                avg = float(item.get("rating") or 4.5)
                new_cnt = cnt + 1
                item["rating"] = round((avg * cnt + food_rating) / new_cnt, 1)
                item["rating_count"] = new_cnt
        return entry

    from psycopg import errors

    with get_conn() as conn:
        try:
            row = conn.execute(
                """
                INSERT INTO order_reviews (order_id, student, canteen, rider_id, food_rating, rider_rating, tags, comment)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                RETURNING order_id, student, canteen, rider_id, food_rating, rider_rating, tags, comment, created_at
                """,
                (order_id, order["student"], order["canteen"], order.get("rider_id"), int(food_rating), int(rider_rating), clean_tags, entry["comment"]),
            ).fetchone()
            for item_id in ordered_ids:
                conn.execute(
                    """
                    UPDATE menu_items
                    SET rating = ROUND(((rating::numeric * COALESCE(rating_count, 24) + %s) / (COALESCE(rating_count, 24) + 1))::numeric, 1),
                        rating_count = COALESCE(rating_count, 24) + 1
                    WHERE id = %s
                    """,
                    (int(food_rating), item_id),
                )
            conn.commit()
        except errors.UniqueViolation as exc:
            conn.rollback()
            raise HTTPException(409, "You have already rated this order") from exc
    return {**dict(row), "created_at": row["created_at"].isoformat()}


def store_get_order_review(order_id: str) -> dict[str, Any] | None:
    if not is_db_enabled():
        rev = _MEM_REVIEWS.get(order_id)
        return dict(rev) if rev else None
    with get_conn() as conn:
        row = conn.execute(
            "SELECT order_id, student, canteen, rider_id, food_rating, rider_rating, tags, comment, created_at FROM order_reviews WHERE order_id = %s LIMIT 1",
            (order_id,),
        ).fetchone()
    return {**dict(row), "created_at": row["created_at"].isoformat()} if row else None


def store_student_delivery_signals(
    student_credential: str,
    *,
    mem_orders: dict[str, dict[str, Any]] | None = None,
    menu_list: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Collect past DELIVERED order item counts and post-delivery ratings for personalization."""
    delivered_counts: dict[int, int] = {}
    item_rating_sums: dict[int, list[int]] = {}
    category_rating_sums: dict[str, list[int]] = {}
    canteen_rating_sums: dict[str, list[int]] = {}
    menu_cat_by_id = {int(m["id"]): str(m.get("category") or "") for m in (menu_list or [])}

    if not is_db_enabled():
        delivered_orders = [
            o
            for o in (mem_orders or {}).values()
            if o.get("student") == student_credential and o.get("status") == OrderStatus.DELIVERED.value
        ]
        reviews_count = 0
        for order in delivered_orders:
            rev = _MEM_REVIEWS.get(order["id"])
            if rev:
                reviews_count += 1
                canteen_rating_sums.setdefault(order["canteen"], []).append(int(rev["food_rating"]))
            for item in order.get("items", []):
                iid = int(item["item_id"])
                delivered_counts[iid] = delivered_counts.get(iid, 0) + int(item.get("quantity") or 1)
                if rev:
                    score = int(rev["food_rating"])
                    item_rating_sums.setdefault(iid, []).append(score)
                    cat = menu_cat_by_id.get(iid)
                    if cat:
                        category_rating_sums.setdefault(cat, []).append(score)
        return {
            "delivered_counts": delivered_counts,
            "item_ratings": {k: sum(v) / len(v) for k, v in item_rating_sums.items()},
            "category_ratings": {k: sum(v) / len(v) for k, v in category_rating_sums.items()},
            "canteen_ratings": {k: sum(v) / len(v) for k, v in canteen_rating_sums.items()},
            "delivered_orders_count": len(delivered_orders),
            "reviews_count": reviews_count,
        }

    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT o.id, o.canteen, oi.item_id, oi.quantity, r.food_rating
            FROM orders o
            JOIN order_items oi ON oi.order_id = o.id
            LEFT JOIN order_reviews r ON r.order_id = o.id
            WHERE o.student = %s
              AND o.status = 'DELIVERED'
              AND o.created_at >= now() - interval '180 days'
            """,
            (student_credential,),
        ).fetchall()
    seen_orders: set[str] = set()
    reviewed_orders: set[str] = set()
    for row in rows:
        oid = str(row["id"])
        seen_orders.add(oid)
        iid = int(row["item_id"])
        delivered_counts[iid] = delivered_counts.get(iid, 0) + int(row.get("quantity") or 1)
        if row.get("food_rating") is not None:
            score = int(row["food_rating"])
            if oid not in reviewed_orders:
                reviewed_orders.add(oid)
                canteen_rating_sums.setdefault(str(row["canteen"]), []).append(score)
            item_rating_sums.setdefault(iid, []).append(score)
            cat = menu_cat_by_id.get(iid)
            if cat:
                category_rating_sums.setdefault(cat, []).append(score)
    return {
        "delivered_counts": delivered_counts,
        "item_ratings": {k: sum(v) / len(v) for k, v in item_rating_sums.items()},
        "category_ratings": {k: sum(v) / len(v) for k, v in category_rating_sums.items()},
        "canteen_ratings": {k: sum(v) / len(v) for k, v in canteen_rating_sums.items()},
        "delivered_orders_count": len(seen_orders),
        "reviews_count": len(reviewed_orders),
    }


def store_list_reviews(*, canteen: str | None = None, rider_id: str | None = None, student: str | None = None) -> list[dict[str, Any]]:
    if not is_db_enabled():
        out = list(_MEM_REVIEWS.values())
        if canteen:
            out = [r for r in out if r["canteen"] == canteen]
        if rider_id:
            out = [r for r in out if r.get("rider_id") == rider_id]
        if student:
            out = [r for r in out if r["student"] == student]
        return sorted(out, key=lambda x: x["created_at"], reverse=True)
    clauses = ["TRUE"]
    params: list[Any] = []
    if canteen:
        clauses.append("canteen = %s")
        params.append(canteen)
    if rider_id:
        clauses.append("rider_id = %s")
        params.append(rider_id)
    if student:
        clauses.append("student = %s")
        params.append(student)
    with get_conn() as conn:
        rows = conn.execute(
            f"SELECT order_id, student, canteen, rider_id, food_rating, rider_rating, tags, comment, created_at FROM order_reviews WHERE {' AND '.join(clauses)} ORDER BY created_at DESC LIMIT 100",
            tuple(params),
        ).fetchall()
    return [{**dict(r), "created_at": r["created_at"].isoformat()} for r in rows]


def store_list_order_messages(order_id: str) -> list[dict[str, Any]]:
    if not is_db_enabled():
        return list(_MEM_MESSAGES.get(order_id, []))
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT id, order_id, sender_role, sender_name, body, created_at FROM order_messages WHERE order_id = %s ORDER BY created_at ASC",
            (order_id,),
        ).fetchall()
    return [{**dict(r), "created_at": r["created_at"].isoformat()} for r in rows]


def store_add_order_message(order_id: str, *, sender_role: str, sender_name: str, body: str) -> dict[str, Any]:
    clean = body.strip()
    if not is_db_enabled():
        msgs = _MEM_MESSAGES.setdefault(order_id, [])
        msg = {"id": len(msgs) + 1, "order_id": order_id, "sender_role": sender_role, "sender_name": sender_name, "body": clean, "created_at": _now_iso()}
        msgs.append(msg)
        return msg
    with get_conn() as conn:
        row = conn.execute(
            "INSERT INTO order_messages (order_id, sender_role, sender_name, body) VALUES (%s, %s, %s, %s) RETURNING id, order_id, sender_role, sender_name, body, created_at",
            (order_id, sender_role, sender_name, clean),
        ).fetchone()
        conn.commit()
    return {**dict(row), "created_at": row["created_at"].isoformat()}


def store_list_support_tickets(account: Account) -> list[dict[str, Any]]:
    if not is_db_enabled():
        all_items = list(_MEM_TICKETS.values())
        if account.role == Role.STUDENT:
            all_items = [t for t in all_items if t["student"] == account.credential]
        return sorted(all_items, key=lambda x: x["created_at"], reverse=True)
    with get_conn() as conn:
        if account.role == Role.STUDENT:
            rows = conn.execute("SELECT * FROM support_tickets WHERE student = %s ORDER BY created_at DESC LIMIT 50", (account.credential,)).fetchall()
        else:
            rows = conn.execute("SELECT * FROM support_tickets ORDER BY created_at DESC LIMIT 100").fetchall()
    return [
        {
            **dict(r),
            "created_at": r["created_at"].isoformat() if hasattr(r["created_at"], "isoformat") else str(r["created_at"]),
            "updated_at": r["updated_at"].isoformat() if hasattr(r["updated_at"], "isoformat") else str(r["updated_at"]),
        }
        for r in rows
    ]


def store_create_support_ticket(*, student: str, order_id: str | None, category: str, message: str) -> dict[str, Any]:
    tid = f"TKT-{str(uuid4())[:6].upper()}"
    ts = _now_iso()
    entry = {"id": tid, "student": student, "order_id": order_id, "category": category, "message": message.strip(), "status": "OPEN", "resolution_note": "", "refund_credited": 0, "created_at": ts, "updated_at": ts}
    if not is_db_enabled():
        _MEM_TICKETS[tid] = entry
        return entry
    with get_conn() as conn:
        row = conn.execute(
            """
            INSERT INTO support_tickets (id, student, order_id, category, message)
            VALUES (%s, %s, %s, %s, %s)
            RETURNING *
            """,
            (tid, student, order_id, category, entry["message"]),
        ).fetchone()
        conn.commit()
    return {**dict(row), "created_at": row["created_at"].isoformat(), "updated_at": row["updated_at"].isoformat()}


def store_resolve_support_ticket(ticket_id: str, *, status: str, resolution_note: str, refund_amount: int) -> dict[str, Any]:
    if not is_db_enabled():
        tkt = _MEM_TICKETS.get(ticket_id)
        if not tkt:
            raise HTTPException(404, "Support ticket not found")
        already_refunded = int(tkt.get("refund_credited") or 0)
        credit_delta = max(0, int(refund_amount)) if already_refunded == 0 else 0
        if credit_delta > 0:
            store_adjust_wallet(tkt["student"], credit_delta, f"Support refund ({ticket_id})", order_id=tkt.get("order_id"))
        tkt.update(
            status=status,
            resolution_note=resolution_note.strip(),
            refund_credited=already_refunded + credit_delta,
            updated_at=_now_iso(),
        )
        return dict(tkt)
    with get_conn() as conn:
        tkt = conn.execute("SELECT * FROM support_tickets WHERE id = %s LIMIT 1", (ticket_id,)).fetchone()
        if not tkt:
            raise HTTPException(404, "Support ticket not found")
        already_refunded = int(tkt.get("refund_credited") or 0)
        credit_delta = max(0, int(refund_amount)) if already_refunded == 0 else 0
        row = conn.execute(
            """
            UPDATE support_tickets
            SET status = %s, resolution_note = %s, refund_credited = %s, updated_at = now()
            WHERE id = %s
            RETURNING *
            """,
            (status, resolution_note.strip(), already_refunded + credit_delta, ticket_id),
        ).fetchone()
        conn.commit()
    if credit_delta > 0:
        store_adjust_wallet(tkt["student"], credit_delta, f"Support refund ({ticket_id})", order_id=tkt.get("order_id"))
    return {**dict(row), "created_at": row["created_at"].isoformat(), "updated_at": row["updated_at"].isoformat()}


def store_count_student_orders_today(
    student: str,
    *,
    mem_orders: dict[str, dict[str, Any]] | None = None,
    target_date: date | None = None,
) -> int:
    today = target_date or ist_today_date()
    if not is_db_enabled():
        source = mem_orders or {}
        return sum(
            1
            for o in source.values()
            if o.get("student") == student
            and o.get("status") != OrderStatus.CANCELLED.value
            and parse_iso_to_ist_date(o.get("created_at")) == today
        )
    with get_conn() as conn:
        row = conn.execute(
            """
            SELECT COUNT(*) AS cnt
            FROM orders
            WHERE student = %s
              AND status <> 'CANCELLED'
              AND (created_at AT TIME ZONE 'Asia/Kolkata')::date = %s
            """,
            (student, today),
        ).fetchone()
    return int(row["cnt"] if row else 0)


def store_get_all_riders_daily_counts(
    *,
    mem_orders: dict[str, dict[str, Any]] | None = None,
    target_date: date | None = None,
) -> dict[str, int]:
    today = target_date or ist_today_date()
    counts: dict[str, int] = {rid: 0 for rid, _ in DEFAULT_RIDERS}
    if not is_db_enabled():
        for o in (mem_orders or {}).values():
            rid = o.get("rider_id")
            if rid and o.get("status") == OrderStatus.DELIVERED.value:
                del_date = parse_iso_to_ist_date(o.get("delivered_at") or o.get("updated_at"))
                if del_date == today:
                    counts[rid] = counts.get(rid, 0) + 1
        return counts
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT rider_id, COUNT(*) AS cnt
            FROM orders
            WHERE status = 'DELIVERED'
              AND rider_id IS NOT NULL
              AND (COALESCE(delivered_at, updated_at) AT TIME ZONE 'Asia/Kolkata')::date = %s
            GROUP BY rider_id
            """,
            (today,),
        ).fetchall()
    for row in rows:
        counts[row["rider_id"]] = int(row["cnt"])
    return counts


def _build_rider_badges(week_count: int, month_count: int) -> list[dict[str, Any]]:
    return [
        {
            "id": "weekly_century",
            "title": "100+ Weekly Sprinter",
            "description": f"Cross {WEEKLY_BADGE_TARGET} completed deliveries in 7 days",
            "target": WEEKLY_BADGE_TARGET,
            "current": week_count,
            "unlocked": week_count >= WEEKLY_BADGE_TARGET,
            "motivation": (
                f"Badge unlocked with {week_count} deliveries this week!"
                if week_count >= WEEKLY_BADGE_TARGET
                else f"Great hustle! {max(0, WEEKLY_BADGE_TARGET - week_count)} more order(s) this week to unlock 100+ badge."
            ),
        },
        {
            "id": "monthly_legend",
            "title": "300+ Monthly Campus Legend",
            "description": f"Cross {MONTHLY_BADGE_TARGET} completed deliveries in 30 days",
            "target": MONTHLY_BADGE_TARGET,
            "current": month_count,
            "unlocked": month_count >= MONTHLY_BADGE_TARGET,
            "motivation": (
                f"Monthly Legend earned with {month_count} deliveries!"
                if month_count >= MONTHLY_BADGE_TARGET
                else f"Keep rolling! {max(0, MONTHLY_BADGE_TARGET - month_count)} more order(s) in 30 days to unlock 300+ badge."
            ),
        },
    ]


def store_get_rider_stats(
    rider_id: str,
    *,
    mem_orders: dict[str, dict[str, Any]] | None = None,
    selected_date: str | None = None,
) -> dict[str, Any]:
    today = ist_today_date()
    sel_date = parse_iso_to_ist_date(selected_date) if selected_date else today
    sel_date = sel_date or today
    week_start = today - timedelta(days=6)
    month_start = today - timedelta(days=29)

    delivered_rows: list[dict[str, Any]] = []
    active_count = 0
    if not is_db_enabled():
        for o in (mem_orders or {}).values():
            if o.get("rider_id") != rider_id:
                continue
            if o.get("status") == OrderStatus.DELIVERED.value:
                delivered_rows.append(o)
            elif o.get("status") != OrderStatus.CANCELLED.value:
                active_count += 1
        delivered_rows.sort(
            key=lambda x: str(x.get("delivered_at") or x.get("updated_at") or ""),
            reverse=True,
        )
    else:
        with get_conn() as conn:
            active_row = conn.execute(
                "SELECT COUNT(*) AS cnt FROM orders WHERE rider_id = %s AND status NOT IN ('DELIVERED', 'CANCELLED')",
                (rider_id,),
            ).fetchone()
            active_count = int(active_row["cnt"] if active_row else 0)
            rows = conn.execute(
                """
                SELECT * FROM orders
                WHERE rider_id = %s AND status = 'DELIVERED'
                ORDER BY COALESCE(delivered_at, updated_at) DESC
                LIMIT 500
                """,
                (rider_id,),
            ).fetchall()
            order_ids = [r["id"] for r in rows]
            items_by_order: dict[str, list[dict[str, Any]]] = {}
            if order_ids:
                item_rows = conn.execute(
                    "SELECT order_id, item_id, name, quantity, unit_price, vegetarian, variant_label, addons_json FROM order_items WHERE order_id = ANY(%s)",
                    (order_ids,),
                ).fetchall()
                for item in item_rows:
                    items_by_order.setdefault(item["order_id"], []).append(_serialize_order_item(item))
            delivered_rows = [_serialize_order_row(r, items_by_order.get(r["id"], [])) for r in rows]

    today_count = 0
    selected_date_count = 0
    week_count = 0
    month_count = 0
    history: list[dict[str, Any]] = []
    for o in delivered_rows:
        d_ist = parse_iso_to_ist_date(o.get("delivered_at") or o.get("updated_at"))
        if d_ist == today:
            today_count += 1
        if d_ist == sel_date:
            selected_date_count += 1
        if d_ist and week_start <= d_ist <= today:
            week_count += 1
        if d_ist and month_start <= d_ist <= today:
            month_count += 1
        items = o.get("items") or []
        summary = ", ".join(f"{it.get('quantity', 1)}x {it.get('name', 'Item')}" for it in items[:4])
        history.append(
            {
                "order_id": o["id"],
                "canteen": o["canteen"],
                "destination": o["destination"],
                "student": o["student"],
                "grand_total": int(o.get("grand_total") or o.get("total") or 0),
                "rider_tip": int(o.get("rider_tip") or 0),
                "items_summary": summary or "Campus Order",
                "delivered_at": o.get("delivered_at") or o.get("updated_at"),
                "created_at": o.get("created_at"),
                "delivered_date": d_ist.isoformat() if d_ist else today.isoformat(),
                "scheduled_date": o.get("scheduled_date"),
            }
        )

    rider_name = next((name for rid, name in DEFAULT_RIDERS if rid == rider_id), rider_id)
    badges = _build_rider_badges(week_count, month_count)
    return {
        "rider_id": rider_id,
        "rider_name": rider_name,
        "today_date": today.isoformat(),
        "selected_date": sel_date.isoformat(),
        "today_count": today_count,
        "selected_date_count": selected_date_count,
        "daily_cap": MAX_RIDER_ORDERS_PER_DAY,
        "remaining_today": max(0, MAX_RIDER_ORDERS_PER_DAY - today_count),
        "active_count": active_count,
        "week_count": week_count,
        "month_count": month_count,
        "lifetime_count": len(delivered_rows),
        "badges": badges,
        "history": history[:100],
    }


def store_fetch_calendar_orders(
    account: Account,
    *,
    target_date: str | None = None,
    mem_orders: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    today = ist_today_date()
    sel_date = (parse_iso_to_ist_date(target_date) if target_date else today) or today
    sel_str = sel_date.isoformat()

    merged_by_id: dict[str, dict[str, Any]] = {}
    if is_db_enabled():
        where_sql = "TRUE"
        params: tuple[Any, ...] = ()
        if account.role == Role.STUDENT:
            where_sql = "student = %s"
            params = (account.credential,)
        elif account.role == Role.CANTEEN:
            where_sql = "canteen = ANY(%s)"
            params = (list(account.canteens),)
        elif account.role == Role.RIDER:
            where_sql = "rider_id = %s"
            params = (account.rider_id or "",)
        with get_conn() as conn:
            order_rows = conn.execute(
                f"SELECT * FROM orders WHERE {where_sql} ORDER BY COALESCE(scheduled_date, (created_at AT TIME ZONE 'Asia/Kolkata')::date) DESC, created_at DESC LIMIT 400",
                params,
            ).fetchall()
            order_ids = [r["id"] for r in order_rows]
            items_by_order: dict[str, list[dict[str, Any]]] = {}
            if order_ids:
                item_rows = conn.execute(
                    "SELECT order_id, item_id, name, quantity, unit_price, vegetarian, variant_label, addons_json FROM order_items WHERE order_id = ANY(%s)",
                    (order_ids,),
                ).fetchall()
                for item in item_rows:
                    items_by_order.setdefault(item["order_id"], []).append(_serialize_order_item(item))
            for row in order_rows:
                merged_by_id[row["id"]] = _serialize_order_row(row, items_by_order.get(row["id"], []))

    for oid, o in (mem_orders or {}).items():
        if account.role == Role.STUDENT and o.get("student") != account.credential:
            continue
        if account.role == Role.CANTEEN and o.get("canteen") not in account.canteens:
            continue
        if account.role == Role.RIDER and o.get("rider_id") != account.rider_id:
            continue
        merged_by_id[oid] = dict(o)

    counts_by_date: dict[str, dict[str, int]] = {}
    day_orders: list[dict[str, Any]] = []
    for o in merged_by_id.values():
        eff_date = (
            parse_iso_to_ist_date(o.get("scheduled_date"))
            or parse_iso_to_ist_date(o.get("created_at"))
            or today
        ).isoformat()
        bucket = counts_by_date.setdefault(
            eff_date,
            {"total": 0, "preorder": 0, "delivered": 0, "cancelled": 0, "active": 0},
        )
        bucket["total"] += 1
        if o.get("is_preorder"):
            bucket["preorder"] += 1
        st = o.get("status")
        if st == OrderStatus.DELIVERED.value:
            bucket["delivered"] += 1
        elif st == OrderStatus.CANCELLED.value:
            bucket["cancelled"] += 1
        else:
            bucket["active"] += 1
        if eff_date == sel_str:
            view = dict(o)
            if account.role != Role.STUDENT or account.credential != view.get("student"):
                view.pop("otp", None)
            day_orders.append(view)

    day_orders.sort(key=lambda x: str(x.get("scheduled_for") or x.get("created_at") or ""), reverse=True)
    return {
        "selected_date": sel_str,
        "today_date": today.isoformat(),
        "counts_by_date": counts_by_date,
        "orders": day_orders,
    }
