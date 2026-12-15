from __future__ import annotations

import logging
from typing import Any

from fastapi import HTTPException

from auth import Account
from db import DEFAULT_MENU, DEFAULT_RIDERS, db_status, get_conn, is_db_enabled
from models import OrderStatus, Role

log = logging.getLogger("campusbite.store")


def _serialize_order_row(row: dict[str, Any], items: list[dict[str, Any]]) -> dict[str, Any]:
    created_at = row["created_at"].isoformat() if hasattr(row["created_at"], "isoformat") else str(row["created_at"])
    updated_at = row["updated_at"].isoformat() if hasattr(row["updated_at"], "isoformat") else str(row["updated_at"])
    return {
        "id": row["id"],
        "student": row["student"],
        "canteen": row["canteen"],
        "destination": row["destination"],
        "items": items,
        "subtotal": int(row.get("subtotal") or sum(i["quantity"] * i["unit_price"] for i in items)),
        "discount_amount": int(row.get("discount_amount") or 0),
        "coupon_code": row.get("coupon_code"),
        "is_preorder": bool(row.get("is_preorder")),
        "preorder_slot": row.get("preorder_slot"),
        "total": row["total"],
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
        "created_at": created_at,
        "updated_at": updated_at,
    }


def db_load_menu() -> list[dict[str, Any]]:
    if not is_db_enabled():
        return [dict(item) for item in DEFAULT_MENU]
    prep_by_id = {item["id"]: item["prep_minutes"] for item in DEFAULT_MENU}
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT id, name, canteen, price, category, vegetarian, rating::float AS rating, available,
                   COALESCE(prep_minutes, 5) AS prep_minutes
            FROM menu_items
            WHERE COALESCE(archived, FALSE) = FALSE
            ORDER BY id
            """
        ).fetchall()
    return [
        {**dict(row), "prep_minutes": int(row.get("prep_minutes") or prep_by_id.get(row["id"], 5))}
        for row in rows
    ]


def db_insert_menu_item(item: dict[str, Any]) -> dict[str, Any]:
    if not is_db_enabled():
        return item
    with get_conn() as conn:
        next_row = conn.execute("SELECT COALESCE(MAX(id), 0) + 1 AS next_id FROM menu_items").fetchone()
        next_id = int(next_row["next_id"])
        row = conn.execute(
            """
            INSERT INTO menu_items (id, name, canteen, price, category, vegetarian, rating, available, prep_minutes, archived)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, FALSE)
            RETURNING id, name, canteen, price, category, vegetarian, rating::float AS rating, available, prep_minutes
            """,
            (
                next_id,
                item["name"],
                item["canteen"],
                item["price"],
                item["category"],
                item["vegetarian"],
                item.get("rating", 4.5),
                item.get("available", True),
                item.get("prep_minutes", 5),
            ),
        ).fetchone()
        conn.commit()
    return dict(row)


def db_update_menu_item(item: dict[str, Any]) -> None:
    if not is_db_enabled():
        return
    with get_conn() as conn:
        conn.execute(
            """
            UPDATE menu_items
            SET name = %s, price = %s, category = %s, vegetarian = %s, available = %s, prep_minutes = %s
            WHERE id = %s
            """,
            (
                item["name"],
                item["price"],
                item["category"],
                item["vegetarian"],
                item["available"],
                item.get("prep_minutes", 5),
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
            "SELECT order_id, item_id, name, quantity, unit_price, vegetarian FROM order_items WHERE order_id = ANY(%s)",
            (order_ids,),
        ).fetchall()
    items_by_order: dict[str, list[dict[str, Any]]] = {}
    for item in item_rows:
        items_by_order.setdefault(item["order_id"], []).append(
            {
                "item_id": item["item_id"],
                "name": item["name"],
                "quantity": item["quantity"],
                "unit_price": item["unit_price"],
                "vegetarian": bool(item["vegetarian"]),
            }
        )
    return {row["id"]: _serialize_order_row(row, items_by_order.get(row["id"], [])) for row in order_rows}


def db_insert_order(order: dict[str, Any]) -> None:
    if not is_db_enabled():
        return
    from psycopg import errors

    with get_conn() as conn:
        try:
            conn.execute(
                """
                INSERT INTO orders (
                    id, student, canteen, destination, total, subtotal, discount_amount, coupon_code,
                    is_preorder, preorder_slot, status, cancel_reason,
                    payment_status, paid_to, payment_gateway, payment_method, payment_app,
                    payment_id, payment_utr, payment_note, gateway_order_id, upi_id, payment_mode,
                    otp, rider_id, rider_name, rider_status, rider_accepted, rider_requested_at,
                    prep_minutes, prep_duration_sec, prep_started_at, road_distance_m, canteen_confirmed,
                    ready_for_pickup, batch_id, batch_size, batched_with, delivery_slot
                ) VALUES (
                    %(id)s, %(student)s, %(canteen)s, %(destination)s, %(total)s, %(subtotal)s, %(discount_amount)s, %(coupon_code)s,
                    %(is_preorder)s, %(preorder_slot)s, %(status)s, %(cancel_reason)s,
                    %(payment_status)s, %(paid_to)s, %(payment_gateway)s, %(payment_method)s, %(payment_app)s,
                    %(payment_id)s, %(payment_utr)s, %(payment_note)s, %(gateway_order_id)s, %(upi_id)s, %(payment_mode)s,
                    %(otp)s, %(rider_id)s, %(rider_name)s, %(rider_status)s, %(rider_accepted)s, %(rider_requested_at)s,
                    %(prep_minutes)s, %(prep_duration_sec)s, %(prep_started_at)s, %(road_distance_m)s, %(canteen_confirmed)s,
                    %(ready_for_pickup)s, %(batch_id)s, %(batch_size)s, %(batched_with)s, %(delivery_slot)s
                )
                """,
                order,
            )
            for item in order["items"]:
                conn.execute(
                    """
                    INSERT INTO order_items (order_id, item_id, name, quantity, unit_price, vegetarian)
                    VALUES (%s, %s, %s, %s, %s, %s)
                    """,
                    (order["id"], item["item_id"], item["name"], item["quantity"], item["unit_price"], item["vegetarian"]),
                )
            conn.commit()
        except errors.UniqueViolation as exc:
            conn.rollback()
            raise HTTPException(409, "You already have an active order. Only one active order is allowed at a time.") from exc


def db_update_order(order: dict[str, Any], *, event: dict[str, Any] | None = None) -> None:
    if not is_db_enabled():
        return
    from psycopg import errors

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
                    updated_at = now()
                WHERE id = %(id)s
                """,
                order,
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
            "SELECT order_id, item_id, name, quantity, unit_price, vegetarian FROM order_items WHERE order_id = ANY(%s)",
            (order_ids,),
        ).fetchall()

    items_by_order: dict[str, list[dict[str, Any]]] = {}
    for item in item_rows:
        items_by_order.setdefault(item["order_id"], []).append(
            {
                "item_id": item["item_id"],
                "name": item["name"],
                "quantity": item["quantity"],
                "unit_price": item["unit_price"],
                "vegetarian": bool(item["vegetarian"]),
            }
        )
    return [_serialize_order_row(row, items_by_order.get(row["id"], [])) for row in order_rows]


def db_fetch_order(order_id: str) -> dict[str, Any] | None:
    if not is_db_enabled():
        return None
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM orders WHERE id = %s LIMIT 1", (order_id,)).fetchone()
        if not row:
            return None
        items = conn.execute(
            "SELECT item_id, name, quantity, unit_price, vegetarian FROM order_items WHERE order_id = %s",
            (order_id,),
        ).fetchall()
    return _serialize_order_row(
        row,
        [
            {
                "item_id": i["item_id"],
                "name": i["name"],
                "quantity": i["quantity"],
                "unit_price": i["unit_price"],
                "vegetarian": bool(i["vegetarian"]),
            }
            for i in items
        ],
    )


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
