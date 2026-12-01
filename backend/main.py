from __future__ import annotations

import asyncio
import json
import logging
import math
import os
import secrets
import time
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Any
from uuid import uuid4

from fastapi import Depends, FastAPI, Header, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware

from auth import Account, _MEM_USERS, current_account, login, register_student, require_role, resolve_session, scale_memory_students
from campus_map import CANTEENS, DESTINATIONS, CampusMap
from db import DEFAULT_MENU, close_db, db_status, get_conn, init_db, is_db_enabled, run_db, seed_students
from gps_simulator import GpsSimulator
from models import (
    AcceptOrderRequest,
    CancelOrderRequest,
    CancelReason,
    ConfirmUtrRequest,
    CreateOrderRequest,
    CreatePaymentResponse,
    LoginRequest,
    LoginResponse,
    OrderStatus,
    RegisterRequest,
    Role,
    ScaleUsersRequest,
    SubmitUtrRequest,
    VerifyOtpRequest,
    VerifyPaymentRequest,
)
from payments import (
    create_gateway_order,
    fetch_razorpay_payment,
    get_payment_config,
    infer_upi_app,
    is_plausible_utr,
    verify_razorpay_signature,
    verify_webhook_signature,
)
from store import (
    db_fetch_order,
    db_fetch_visible_orders,
    db_get_stats,
    db_insert_order,
    db_load_active_orders,
    db_load_menu,
    db_update_order,
    db_utr_exists,
)

logging.basicConfig(level=logging.INFO)
log = logging.getLogger("campusbite")
campus = CampusMap()
simulator: GpsSimulator | None = None
orders: dict[str, dict[str, Any]] = {}
connections: dict[WebSocket, Account] = {}
menu: list[dict[str, Any]] = [dict(item) for item in DEFAULT_MENU]


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def new_delivery_otp() -> str:
    used = {order["otp"] for order in orders.values() if order.get("otp")}
    available = [f"{value:04d}" for value in range(1000, 10_000) if f"{value:04d}" not in used]
    if not available:
        raise HTTPException(503, "No unused delivery codes are available right now")
    return secrets.choice(available)


def order_view(order: dict[str, Any], account: Account | None = None) -> dict[str, Any]:
    refresh_order_metrics()
    view = dict(order)
    if account is None or account.role != Role.STUDENT or account.credential != order["student"]:
        view.pop("otp", None)
    return view


async def persist_order(order: dict[str, Any], *, event: dict[str, Any] | None = None) -> None:
    if is_db_enabled():
        await run_db(db_update_order, order, event=event)


def refresh_order_metrics() -> list[dict[str, Any]]:
    now = time.time()
    changed: list[dict[str, Any]] = []
    for order in orders.values():
        status = order["status"]
        if status == OrderStatus.PREPARING_AWAITING_RIDER.value:
            deadline = order.get("prep_started_at")
            order["prep_remaining_sec"] = max(0, math.ceil(order["prep_duration_sec"] - (now - deadline))) if deadline else order["prep_duration_sec"]
            if simulator and order.get("rider_id"):
                rider = simulator.riders.get(order["rider_id"])
                new_rider_status = rider["status"] if rider else "RIDER_REQUESTED"
                if order.get("rider_status") != new_rider_status:
                    order["rider_status"] = new_rider_status
                    changed.append(order)
                order["pickup_remaining_meters"] = int(round(simulator.remaining_meters(order["rider_id"]))) if rider and rider["status"] == "HEADING_TO_CANTEEN" else 0
            order["remaining_meters"] = int(order.get("road_distance_m", 0))
            distance = float(order.get("road_distance_m", 0))
            # Campus-scale ETA is calibrated to a five-minute full ride; the
            # scooty itself moves at 1.5x so the demo route completes sooner.
            eta_speed = max(0.1, distance / 300.0)
            order["travel_eta_sec"] = math.ceil(distance / eta_speed) if distance else 0
        elif status == OrderStatus.OUT_FOR_DELIVERY.value:
            order["prep_remaining_sec"] = 0
            if simulator and order.get("rider_id"):
                rider = simulator.riders.get(order["rider_id"])
                order["rider_status"] = rider["status"] if rider else "OUT_FOR_DELIVERY"
                order["remaining_meters"] = int(round(simulator.remaining_meters(order["rider_id"])))
                order["pickup_remaining_meters"] = 0
                if rider and rider["status"] == "ARRIVED_AT_HOSTEL":
                    order.update(status=OrderStatus.ARRIVED_AT_HOSTEL.value, updated_at=now_iso())
                    changed.append(order)
            remaining = float(order.get("remaining_meters", 0))
            eta_speed = max(0.1, float(order.get("road_distance_m", 0)) / 300.0)
            order["travel_eta_sec"] = math.ceil(remaining / eta_speed) if remaining else 0
        elif status == OrderStatus.ARRIVED_AT_HOSTEL.value:
            order["prep_remaining_sec"] = 0
            order["remaining_meters"] = 0
            order["pickup_remaining_meters"] = 0
            order["travel_eta_sec"] = 0
        else:
            order["prep_remaining_sec"] = 0
            order["travel_eta_sec"] = 0
            order["remaining_meters"] = 0
            order["pickup_remaining_meters"] = 0
        order["total_eta_min"] = math.ceil((order["prep_remaining_sec"] + order["travel_eta_sec"]) / 60)
    return changed


def visible_orders(account: Account) -> list[dict[str, Any]]:
    values = list(orders.values())
    if account.role == Role.STUDENT:
        values = [item for item in values if item["student"] == account.credential]
    elif account.role == Role.CANTEEN:
        values = [item for item in values if item["canteen"] in account.canteens]
    elif account.role == Role.RIDER:
        values = [item for item in values if item.get("rider_id") == account.rider_id]
    return [order_view(item, account) for item in sorted(values, key=lambda item: item["created_at"], reverse=True)]


def auto_progress_demo_orders() -> list[dict[str, Any]]:
    if not isinstance(simulator, GpsSimulator):
        return []
    if os.environ.get("AUTO_DISPATCH_DEMO", "true").strip().lower() == "false":
        return []
    now = time.time()
    changed: list[dict[str, Any]] = []
    for order in list(orders.values()):
        if order["status"] != OrderStatus.PREPARING_AWAITING_RIDER.value:
            continue
        rider_id = order.get("rider_id")
        if not rider_id:
            continue
        rider = simulator.riders.get(rider_id)
        if not rider:
            continue
        requested_at = order.get("rider_requested_at") or now
        if not order.get("rider_accepted") and (now - requested_at) >= 2.5:
            simulator.accept_request(rider_id, order)
            order.update(rider_accepted=True, rider_status="HEADING_TO_CANTEEN", updated_at=now_iso())
            changed.append(order)
            continue
        deadline = order.get("prep_started_at")
        prep_remaining = max(0, math.ceil(order["prep_duration_sec"] - (now - deadline))) if deadline else order["prep_duration_sec"]
        if order.get("rider_accepted") and rider["status"] == "AT_CANTEEN" and prep_remaining == 0:
            simulator.handover(rider_id, order)
            order.update(
                status=OrderStatus.OUT_FOR_DELIVERY.value,
                prep_remaining_sec=0,
                rider_status="OUT_FOR_DELIVERY",
                updated_at=now_iso(),
            )
            changed.append(order)
    return changed


async def broadcast() -> None:
    changed = auto_progress_demo_orders()
    changed.extend(refresh_order_metrics())
    if changed and is_db_enabled():
        seen: set[str] = set()
        for item in changed:
            if item["id"] not in seen:
                seen.add(item["id"])
                await persist_order(item)
    if not connections:
        return
    stale = []
    base = simulator.snapshot() if simulator else {"type": "live", "riders": [], "routes": []}
    for socket, account in tuple(connections.items()):
        payload = dict(base)
        payload["orders"] = visible_orders(account)
        try:
            await socket.send_json(payload)
        except Exception:
            stale.append(socket)
    for socket in stale:
        connections.pop(socket, None)


@asynccontextmanager
async def lifespan(app: FastAPI):
    global simulator, menu
    await asyncio.to_thread(init_db)
    if is_db_enabled():
        menu = await run_db(db_load_menu)
        active = await run_db(db_load_active_orders)
        orders.clear()
        orders.update(active)
    await asyncio.to_thread(campus.load)
    simulator = GpsSimulator(campus, broadcast)
    if orders:
        simulator.sync_active_orders(orders)
    simulator.start()
    yield
    if simulator:
        await simulator.stop()
    await asyncio.to_thread(close_db)


app = FastAPI(title="Campus Connect API", version="1.0.0", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"], allow_credentials=True, allow_methods=["*"], allow_headers=["*"])


async def allowed_order(order_id: str, account: Account, roles: tuple[Role, ...], canteen_action: bool = False) -> dict[str, Any]:
    order = orders.get(order_id)
    if not order and is_db_enabled():
        order = await run_db(db_fetch_order, order_id)
        if order:
            orders[order_id] = order
    if not order:
        raise HTTPException(404, "Order not found")
    if account.role not in roles:
        raise HTTPException(403, "This account cannot update orders")
    if canteen_action and account.role == Role.CANTEEN and order["canteen"] not in account.canteens:
        raise HTTPException(403, "This canteen is not assigned to your account")
    if account.role == Role.STUDENT and account.credential != order["student"]:
        raise HTTPException(403, "This order belongs to another student")
    if account.role == Role.RIDER and account.rider_id != order.get("rider_id"):
        raise HTTPException(403, "This order is assigned to another rider")
    return order


@app.get("/api/health")
async def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "map": "ready" if campus.graph.number_of_nodes() else "loading",
        "database": db_status(),
    }


@app.post("/api/auth/login", response_model=LoginResponse)
async def auth_login(body: LoginRequest) -> LoginResponse:
    token, account = await login(body.credential, body.password)
    return LoginResponse(token=token, role=account.role, name=account.name, credential=account.credential, canteens=list(account.canteens), rider_id=account.rider_id)


@app.post("/api/auth/register", response_model=LoginResponse)
async def auth_register(body: RegisterRequest) -> LoginResponse:
    token, account = await register_student(body.credential, body.name, body.email, body.password)
    return LoginResponse(token=token, role=account.role, name=account.name, credential=account.credential, canteens=list(account.canteens), rider_id=account.rider_id)


@app.get("/api/admin/stats")
async def admin_stats(_: Account = Depends(require_role(Role.ADMIN))) -> dict[str, Any]:
    terminal = (OrderStatus.DELIVERED.value, OrderStatus.CANCELLED.value)
    mem_active = sum(1 for item in orders.values() if item["status"] not in terminal)
    mem_students = sum(1 for row in _MEM_USERS.values() if row["role"] == "STUDENT")
    if is_db_enabled():
        return await run_db(db_get_stats, len(_MEM_USERS), len(orders), mem_active, mem_students)
    return db_get_stats(len(_MEM_USERS), len(orders), mem_active, mem_students)


@app.post("/api/admin/scale-users")
async def admin_scale_users(
    body: ScaleUsersRequest,
    _: Account = Depends(require_role(Role.ADMIN)),
) -> dict[str, Any]:
    if is_db_enabled():
        def _scale_db() -> int:
            with get_conn() as conn:
                added = seed_students(conn, target_count=body.target_count)
                conn.commit()
                return added
        added = await run_db(_scale_db)
    else:
        added = scale_memory_students(body.target_count)

    terminal = (OrderStatus.DELIVERED.value, OrderStatus.CANCELLED.value)
    mem_active = sum(1 for item in orders.values() if item["status"] not in terminal)
    mem_students = sum(1 for row in _MEM_USERS.values() if row["role"] == "STUDENT")
    stats = await run_db(db_get_stats, len(_MEM_USERS), len(orders), mem_active, mem_students) if is_db_enabled() else db_get_stats(len(_MEM_USERS), len(orders), mem_active, mem_students)
    return {"added": added, **stats}


@app.get("/api/auth/me")
async def auth_me(account: Account = Depends(current_account)) -> dict[str, Any]:
    return {"credential": account.credential, "role": account.role, "name": account.name, "canteens": list(account.canteens), "rider_id": account.rider_id}


@app.get("/api/menu")
async def get_menu() -> list[dict[str, Any]]:
    return menu


@app.get("/api/campus/map")
async def get_map(_: Account = Depends(current_account)) -> dict[str, Any]:
    return campus.geojson()


@app.get("/api/orders")
async def get_orders(account: Account = Depends(current_account)) -> list[dict[str, Any]]:
    if not is_db_enabled():
        return visible_orders(account)
    db_rows = await run_db(db_fetch_visible_orders, account)
    merged: list[dict[str, Any]] = []
    for row in db_rows:
        live_row = orders.get(row["id"])
        if live_row:
            merged.append(order_view(live_row, account))
        else:
            if account.role != Role.STUDENT or account.credential != row["student"]:
                row.pop("otp", None)
            merged.append(row)
    return merged


@app.post("/api/orders")
async def create_order(body: CreateOrderRequest, account: Account = Depends(require_role(Role.STUDENT))) -> dict[str, Any]:
    terminal_statuses = (OrderStatus.DELIVERED.value, OrderStatus.CANCELLED.value)
    active_order = next(
        (item for item in orders.values() if item["student"] == account.credential and item["status"] not in terminal_statuses),
        None,
    )
    if active_order:
        raise HTTPException(
            409,
            f"You already have an active order (#{active_order['id']}). Only one active order is allowed at a time.",
        )
    if body.canteen not in CANTEENS:
        raise HTTPException(422, "Choose a listed campus canteen")
    if body.destination not in DESTINATIONS:
        raise HTTPException(422, "Choose a listed campus destination")
    catalog = {item["id"]: item for item in menu if item["available"]}
    selected = []
    for requested in body.items:
        item = catalog.get(requested.item_id)
        if not item or item["canteen"] != body.canteen:
            raise HTTPException(422, "Cart items must be available from the selected canteen")
        selected.append({"item_id": item["id"], "name": item["name"], "quantity": requested.quantity,
                         "unit_price": item["price"], "vegetarian": item["vegetarian"]})
    timestamp = now_iso()
    order = {"id": str(uuid4())[:8].upper(), "student": account.credential, "canteen": body.canteen,
             "destination": body.destination, "items": selected,
             "total": sum(item["quantity"] * item["unit_price"] for item in selected) + 25,
             "status": OrderStatus.PLACED.value, "cancel_reason": None, "payment_status": "UNPAID",
             "paid_to": None, "payment_gateway": None, "payment_method": None, "payment_app": None,
             "payment_id": None, "payment_utr": None, "payment_note": None,
             "gateway_order_id": None, "upi_id": None, "payment_mode": None,
             "otp": None, "rider_id": None, "rider_name": None,
             "rider_status": None, "rider_accepted": False, "rider_requested_at": None,
             "prep_minutes": 6, "prep_duration_sec": 360, "prep_remaining_sec": 0, "prep_started_at": None,
             "travel_eta_sec": 0, "total_eta_min": 0, "remaining_meters": 0, "pickup_remaining_meters": 0, "road_distance_m": 0,
             "created_at": timestamp, "updated_at": timestamp}
    orders[order["id"]] = order
    try:
        if is_db_enabled():
            await run_db(db_insert_order, order)
    except Exception:
        orders.pop(order["id"], None)
        raise
    await broadcast()
    return order_view(order, account)


@app.post("/api/orders/{order_id}/cancel")
async def cancel_order(order_id: str, body: CancelOrderRequest, account: Account = Depends(require_role(Role.CANTEEN, Role.ADMIN, Role.STUDENT))) -> dict[str, Any]:
    order = await allowed_order(order_id, account, (Role.CANTEEN, Role.ADMIN, Role.STUDENT), canteen_action=True)
    if account.role == Role.STUDENT:
        if order["status"] not in (OrderStatus.PLACED.value, OrderStatus.AVAILABLE_PENDING_PAYMENT.value):
            raise HTTPException(409, "You can only cancel an order before preparation starts")
        if order["payment_status"] != "UNPAID":
            raise HTTPException(409, "Orders with submitted or verified payments can only be cancelled by the canteen or admin")
        reason = CancelReason.STUDENT_CANCELLED.value
    else:
        if order["status"] not in (OrderStatus.PLACED.value, OrderStatus.AVAILABLE_PENDING_PAYMENT.value, OrderStatus.PREPARING_AWAITING_RIDER.value):
            raise HTTPException(409, "An order can only be cancelled before handover to the rider")
        reason = body.reason.value
    order.update(status=OrderStatus.CANCELLED.value, cancel_reason=reason, updated_at=now_iso())
    if simulator and order.get("rider_id"):
        simulator.release(order["rider_id"])
    await persist_order(order)
    await broadcast()
    return order_view(order, account)


def _dispatch_paid_order(order: dict[str, Any], *, fast_demo: bool = False) -> None:
    if not simulator:
        raise HTTPException(503, "Rider dispatch is starting; try again shortly")
    otp = new_delivery_otp()
    try:
        rider_id = simulator.request_rider(order)
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    distance = simulator.route_distance(order["canteen"], order["destination"])
    requested_at = time.time()
    prep_duration_sec = order["prep_duration_sec"]
    prep_minutes = order["prep_minutes"]
    if fast_demo:
        demo_sec = max(5, int(os.environ.get("DEMO_PREP_SECONDS", "12")))
        prep_duration_sec = demo_sec
        prep_minutes = max(1, math.ceil(demo_sec / 60))
    order.update(
        status=OrderStatus.PREPARING_AWAITING_RIDER.value,
        otp=otp,
        rider_id=rider_id,
        rider_name=simulator.riders[rider_id]["name"],
        rider_status="RIDER_REQUESTED",
        rider_accepted=False,
        rider_requested_at=requested_at,
        prep_minutes=prep_minutes,
        prep_duration_sec=prep_duration_sec,
        prep_started_at=requested_at,
        prep_remaining_sec=prep_duration_sec,
        road_distance_m=int(round(distance)),
        travel_eta_sec=300,
        total_eta_min=math.ceil((prep_duration_sec + 300) / 60),
        updated_at=now_iso(),
    )


@app.post("/api/orders/{order_id}/accept")
async def accept_order(order_id: str, body: AcceptOrderRequest = AcceptOrderRequest(), account: Account = Depends(require_role(Role.CANTEEN, Role.ADMIN))) -> dict[str, Any]:
    order = await allowed_order(order_id, account, (Role.CANTEEN, Role.ADMIN), canteen_action=True)
    if order["status"] != OrderStatus.PLACED.value:
        raise HTTPException(409, "Only placed orders can be accepted")
    order.update(
        prep_minutes=body.prep_minutes,
        prep_duration_sec=body.prep_minutes * 60,
        prep_remaining_sec=body.prep_minutes * 60,
        updated_at=now_iso(),
    )
    if order["payment_status"] == "PAID":
        _dispatch_paid_order(order)
    else:
        order.update(status=OrderStatus.AVAILABLE_PENDING_PAYMENT.value)
    await persist_order(order)
    await broadcast()
    return order_view(order, account)


async def _finalize_paid_order(
    order: dict[str, Any],
    *,
    payment_gateway: str,
    payment_method: str,
    payment_app: str | None,
    payment_id: str,
    gateway_order_id: str,
    upi_id: str | None,
    payment_mode: str,
) -> None:
    if order["payment_status"] == "PAID":
        return
    if order["status"] not in (OrderStatus.PLACED.value, OrderStatus.AVAILABLE_PENDING_PAYMENT.value):
        raise HTTPException(409, "This order is not awaiting payment")
    was_placed = order["status"] == OrderStatus.PLACED.value
    order.update(
        payment_status="PAID",
        paid_to=order["canteen"],
        payment_gateway=payment_gateway,
        payment_method=payment_method,
        payment_app=payment_app,
        payment_id=payment_id,
        gateway_order_id=gateway_order_id,
        upi_id=upi_id,
        payment_mode=payment_mode,
        updated_at=now_iso(),
    )
    _dispatch_paid_order(order, fast_demo=was_placed)
    await persist_order(
        order,
        event={
            "gateway": payment_gateway,
            "event_type": "payment_verified",
            "gateway_order_id": gateway_order_id,
            "payment_id": payment_id,
            "utr": None,
            "amount_paise": int(order["total"]) * 100,
            "status": "PAID",
        },
    )
    await broadcast()


@app.get("/api/payments/config")
async def payment_config(_: Account = Depends(current_account)) -> dict[str, Any]:
    config = get_payment_config()
    return {
        "mode": config.mode,
        "key_mode": config.key_mode,
        "key_id_configured": bool(config.key_id),
        "merchant_name": config.merchant_name,
        "merchant_vpa": config.merchant_vpa,
        "supported_apps": ["Google Pay", "PhonePe", "Paytm", "BHIM UPI", "UPI QR / ID"],
    }


@app.post("/api/orders/{order_id}/payment/create", response_model=CreatePaymentResponse)
async def create_order_payment(order_id: str, account: Account = Depends(require_role(Role.STUDENT))) -> dict[str, Any]:
    order = await allowed_order(order_id, account, (Role.STUDENT,))
    if order["payment_status"] == "PAID":
        raise HTTPException(409, "This order has already been paid")
    if order["payment_status"] == "PENDING_VERIFICATION":
        raise HTTPException(409, "A UPI UTR has already been submitted and is awaiting canteen verification")
    if order["status"] not in (OrderStatus.PLACED.value, OrderStatus.AVAILABLE_PENDING_PAYMENT.value):
        raise HTTPException(409, "This order is not awaiting payment")
    if not simulator:
        raise HTTPException(503, "Rider dispatch is starting; try again shortly")
    config = get_payment_config()
    payload = await create_gateway_order(order, config)
    order.update(
        gateway_order_id=payload["gateway_order_id"],
        payment_mode=payload["mode"],
        updated_at=now_iso(),
    )
    await persist_order(
        order,
        event={
            "gateway": payload["mode"],
            "event_type": "session_created",
            "gateway_order_id": payload["gateway_order_id"],
            "payment_id": None,
            "utr": None,
            "amount_paise": payload["amount"],
            "status": "CREATED",
        },
    )
    return payload


@app.post("/api/orders/{order_id}/payment/verify")
async def verify_order_payment(
    order_id: str,
    body: VerifyPaymentRequest,
    account: Account = Depends(require_role(Role.STUDENT)),
) -> dict[str, Any]:
    order = await allowed_order(order_id, account, (Role.STUDENT,))
    if order["payment_status"] == "PAID" and order.get("payment_id") == body.payment_id:
        return order_view(order, account)
    if order["status"] not in (OrderStatus.PLACED.value, OrderStatus.AVAILABLE_PENDING_PAYMENT.value):
        raise HTTPException(409, "This order is not awaiting payment")

    expected_gateway_order_id = order.get("gateway_order_id")
    if not expected_gateway_order_id or expected_gateway_order_id != body.gateway_order_id:
        raise HTTPException(400, "Payment session does not match this order; please retry checkout")

    config = get_payment_config()
    if config.mode == "direct_upi":
        raise HTTPException(400, "Direct UPI payments require submitting your 12-digit UTR for canteen verification")
    if not verify_razorpay_signature(config.key_secret, body.gateway_order_id, body.payment_id, body.signature):
        raise HTTPException(400, "Payment signature verification failed")

    payment_method = "upi"
    payment_app = body.payment_app or "UPI"
    upi_id = body.upi_id

    if config.mode == "razorpay":
        rzp_payment = await fetch_razorpay_payment(body.payment_id, config)
        if rzp_payment:
            if rzp_payment.get("order_id") and rzp_payment.get("order_id") != body.gateway_order_id:
                raise HTTPException(400, "Razorpay payment belongs to a different order")
            if rzp_payment.get("amount") is not None and int(rzp_payment["amount"]) != int(order["total"]) * 100:
                raise HTTPException(400, "Razorpay payment amount does not match order total")
            if rzp_payment.get("currency") and rzp_payment.get("currency") != "INR":
                raise HTTPException(400, "Razorpay payment currency must be INR")
            if rzp_payment.get("status") not in ("captured", "authorized"):
                raise HTTPException(402, f"Payment is not completed (status: {rzp_payment.get('status')})")
            payment_method = str(rzp_payment.get("method") or "upi")
            upi_section = rzp_payment.get("upi") if isinstance(rzp_payment.get("upi"), dict) else {}
            upi_id = rzp_payment.get("vpa") or upi_section.get("vpa") or upi_id
            if not body.payment_app:
                payment_app = str(
                    rzp_payment.get("wallet")
                    or rzp_payment.get("bank")
                    or (infer_upi_app(upi_id) if payment_method == "upi" else payment_method.upper())
                )

    await _finalize_paid_order(
        order,
        payment_gateway="razorpay" if config.mode == "razorpay" else "razorpay_sandbox",
        payment_method=payment_method,
        payment_app=payment_app,
        payment_id=body.payment_id,
        gateway_order_id=body.gateway_order_id,
        upi_id=upi_id,
        payment_mode=config.mode,
    )
    return order_view(order, account)


@app.post("/api/payments/razorpay/webhook")
async def razorpay_webhook(
    request: Request,
    x_razorpay_signature: str | None = Header(default=None),
) -> dict[str, str]:
    config = get_payment_config()
    if not config.webhook_secret:
        raise HTTPException(503, "RAZORPAY_WEBHOOK_SECRET is not configured")
    if not x_razorpay_signature:
        raise HTTPException(400, "Missing X-Razorpay-Signature header")

    raw_body = await request.body()
    if not verify_webhook_signature(config.webhook_secret, raw_body, x_razorpay_signature):
        raise HTTPException(400, "Invalid Razorpay webhook signature")

    event = json.loads(raw_body.decode("utf-8"))
    event_name = event.get("event")
    if event_name not in ("payment.captured", "order.paid"):
        return {"status": "ignored"}

    payment_entity = event.get("payload", {}).get("payment", {}).get("entity", {})
    gateway_order_id = payment_entity.get("order_id") or event.get("payload", {}).get("order", {}).get("entity", {}).get("id")
    notes = payment_entity.get("notes") or {}
    campus_order_id = notes.get("campus_order_id") if isinstance(notes, dict) else None

    target_order = orders.get(campus_order_id) if campus_order_id else None
    if not target_order and gateway_order_id:
        target_order = next((item for item in orders.values() if item.get("gateway_order_id") == gateway_order_id), None)

    if not target_order:
        return {"status": "order_not_found"}

    if target_order["payment_status"] != "PAID" and target_order["status"] in (OrderStatus.PLACED.value, OrderStatus.AVAILABLE_PENDING_PAYMENT.value):
        await _finalize_paid_order(
            target_order,
            payment_gateway="razorpay",
            payment_method=str(payment_entity.get("method") or "upi"),
            payment_app=str(payment_entity.get("wallet") or payment_entity.get("bank") or "UPI"),
            payment_id=str(payment_entity.get("id") or f"pay_wh_{secrets.token_hex(6)}"),
            gateway_order_id=str(gateway_order_id or target_order.get("gateway_order_id") or ""),
            upi_id=payment_entity.get("vpa"),
            payment_mode="razorpay",
        )
    return {"status": "ok"}


@app.post("/api/orders/{order_id}/payment/submit-utr")
async def submit_order_utr(
    order_id: str,
    body: SubmitUtrRequest,
    account: Account = Depends(require_role(Role.STUDENT)),
) -> dict[str, Any]:
    order = await allowed_order(order_id, account, (Role.STUDENT,))
    if order["payment_status"] == "PAID":
        raise HTTPException(409, "This order has already been paid")
    if order["status"] not in (OrderStatus.PLACED.value, OrderStatus.AVAILABLE_PENDING_PAYMENT.value):
        raise HTTPException(409, "This order is not awaiting payment")

    expected_gateway_order_id = order.get("gateway_order_id")
    if not expected_gateway_order_id or expected_gateway_order_id != body.gateway_order_id:
        raise HTTPException(400, "Payment session does not match this order; please retry checkout")

    config = get_payment_config()
    if config.mode != "direct_upi":
        raise HTTPException(400, "Direct UPI UTR submission is only active in Direct UPI mode")
    if not verify_razorpay_signature(config.key_secret, body.gateway_order_id, order["id"], body.session_token):
        raise HTTPException(400, "Invalid payment session token; please reopen checkout")

    utr = body.utr.strip()
    if not is_plausible_utr(utr):
        raise HTTPException(422, "Enter the genuine 12-digit UPI UTR / reference number from your UPI app")
    if any(other.get("payment_utr") == utr and other["id"] != order_id for other in orders.values()) or (
        is_db_enabled() and await run_db(db_utr_exists, utr, order_id)
    ):
        raise HTTPException(409, "This UTR number has already been used for another order")

    order.update(
        payment_status="PENDING_VERIFICATION",
        payment_gateway="direct_upi",
        payment_method="upi",
        payment_app=body.payment_app,
        payment_utr=utr,
        payment_id=f"UTR-{utr}",
        payment_note=None,
        upi_id=body.upi_id,
        payment_mode="direct_upi",
        updated_at=now_iso(),
    )
    await persist_order(
        order,
        event={
            "gateway": "direct_upi",
            "event_type": "utr_submitted",
            "gateway_order_id": body.gateway_order_id,
            "payment_id": f"UTR-{utr}",
            "utr": utr,
            "amount_paise": int(order["total"]) * 100,
            "status": "PENDING_VERIFICATION",
        },
    )
    await broadcast()
    return order_view(order, account)


@app.post("/api/orders/{order_id}/payment/confirm-utr")
async def confirm_order_utr(
    order_id: str,
    body: ConfirmUtrRequest,
    account: Account = Depends(require_role(Role.CANTEEN, Role.ADMIN)),
) -> dict[str, Any]:
    order = await allowed_order(order_id, account, (Role.CANTEEN, Role.ADMIN), canteen_action=True)
    if order["payment_status"] != "PENDING_VERIFICATION":
        raise HTTPException(409, "This order does not have a pending UPI UTR to verify")
    if order["status"] not in (OrderStatus.PLACED.value, OrderStatus.AVAILABLE_PENDING_PAYMENT.value):
        raise HTTPException(409, "This order cannot verify payment in its current state")

    if not body.approved:
        rejected_utr = order.get("payment_utr")
        order.update(
            payment_status="UNPAID",
            payment_utr=None,
            payment_id=None,
            payment_note=(body.rejection_reason or "").strip() or "Payment not received yet. Verify your 12-digit UTR and resubmit.",
            updated_at=now_iso(),
        )
        await persist_order(
            order,
            event={
                "gateway": "direct_upi",
                "event_type": "utr_rejected",
                "gateway_order_id": order.get("gateway_order_id"),
                "payment_id": None,
                "utr": rejected_utr,
                "amount_paise": int(order["total"]) * 100,
                "status": "REJECTED",
            },
        )
        await broadcast()
        return order_view(order, account)

    if order["status"] == OrderStatus.PLACED.value:
        order.update(
            prep_minutes=body.prep_minutes,
            prep_duration_sec=body.prep_minutes * 60,
            prep_remaining_sec=body.prep_minutes * 60,
        )
    order.update(
        payment_status="PAID",
        paid_to=order["canteen"],
        payment_note=None,
        updated_at=now_iso(),
    )
    _dispatch_paid_order(order)
    await persist_order(
        order,
        event={
            "gateway": "direct_upi",
            "event_type": "utr_confirmed",
            "gateway_order_id": order.get("gateway_order_id"),
            "payment_id": order.get("payment_id"),
            "utr": order.get("payment_utr"),
            "amount_paise": int(order["total"]) * 100,
            "status": "PAID",
        },
    )
    await broadcast()
    return order_view(order, account)


@app.post("/api/orders/{order_id}/pay")
async def pay_order(order_id: str, account: Account = Depends(require_role(Role.STUDENT))) -> dict[str, Any]:
    config = get_payment_config()
    if config.mode in ("razorpay", "direct_upi"):
        raise HTTPException(400, "Complete UPI checkout and verification to pay for this order")
    order = await allowed_order(order_id, account, (Role.STUDENT,))
    gateway_order_id = order.get("gateway_order_id") or f"order_sbx_{order['id']}_{secrets.token_hex(4)}"
    await _finalize_paid_order(
        order,
        payment_gateway="razorpay_sandbox",
        payment_method="upi",
        payment_app="Sandbox UPI",
        payment_id=f"pay_sbx_{secrets.token_hex(6)}",
        gateway_order_id=gateway_order_id,
        upi_id=None,
        payment_mode="sandbox",
    )
    return order_view(order, account)


@app.post("/api/orders/{order_id}/rider-accept")
async def rider_accept(order_id: str, account: Account = Depends(require_role(Role.RIDER))) -> dict[str, Any]:
    order = await allowed_order(order_id, account, (Role.RIDER,))
    if order["status"] != OrderStatus.PREPARING_AWAITING_RIDER.value or order.get("rider_accepted"):
        raise HTTPException(409, "This delivery request is no longer available")
    if not simulator:
        raise HTTPException(503, "Rider dispatch is starting; try again shortly")
    simulator.accept_request(account.rider_id or "RIDER-01", order)
    order.update(rider_accepted=True, rider_status="HEADING_TO_CANTEEN", updated_at=now_iso())
    await persist_order(order)
    await broadcast()
    return order_view(order, account)


@app.post("/api/orders/{order_id}/handover")
async def handover_order(order_id: str, account: Account = Depends(require_role(Role.CANTEEN, Role.ADMIN))) -> dict[str, Any]:
    order = await allowed_order(order_id, account, (Role.CANTEEN, Role.ADMIN), canteen_action=True)
    if order["status"] != OrderStatus.PREPARING_AWAITING_RIDER.value:
        raise HTTPException(409, "The order is not being prepared")
    refresh_order_metrics()
    if order["prep_remaining_sec"] > 0:
        raise HTTPException(409, "Kitchen preparation is still in progress")
    rider = simulator.riders.get(order["rider_id"]) if simulator and order.get("rider_id") else None
    if not order.get("rider_accepted") or not rider or rider["status"] != "AT_CANTEEN":
        raise HTTPException(409, "Rider must accept the request and reach the canteen before handover")
    simulator.handover(order["rider_id"], order)
    order.update(status=OrderStatus.OUT_FOR_DELIVERY.value, prep_remaining_sec=0, rider_status="OUT_FOR_DELIVERY", updated_at=now_iso())
    await persist_order(order)
    await broadcast()
    return order_view(order, account)


@app.post("/api/orders/{order_id}/verify-otp")
async def verify_otp(order_id: str, body: VerifyOtpRequest, account: Account = Depends(require_role(Role.RIDER))) -> dict[str, Any]:
    order = await allowed_order(order_id, account, (Role.RIDER,))
    if order["status"] != OrderStatus.ARRIVED_AT_HOSTEL.value:
        raise HTTPException(409, "Mark arrival at the hostel before verifying delivery")
    if not secrets.compare_digest(order["otp"] or "", body.otp):
        raise HTTPException(400, "Invalid OTP. Ask the student for their 4-digit delivery code.")
    order.update(status=OrderStatus.DELIVERED.value, updated_at=now_iso())
    if simulator:
        simulator.release(account.rider_id or "RIDER-01")
    await persist_order(order)
    await broadcast()
    return order_view(order, account)


@app.websocket("/ws/live")
async def live(websocket: WebSocket) -> None:
    token = websocket.query_params.get("token", "")
    account = await resolve_session(token)
    if not account:
        await websocket.close(code=4401, reason="Sign in required")
        return
    await websocket.accept()
    connections[websocket] = account
    try:
        await websocket.send_json({**(simulator.snapshot() if simulator else {"type": "live", "riders": [], "routes": []}), "orders": visible_orders(account)})
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        pass
    finally:
        connections.pop(websocket, None)
