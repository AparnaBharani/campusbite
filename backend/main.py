from __future__ import annotations

import asyncio
import hashlib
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
from zoneinfo import ZoneInfo

from fastapi import Cookie, Depends, FastAPI, Header, HTTPException, Query, Request, Response, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware

from auth import (
    Account,
    _MEM_USERS,
    account_has_password_by_credential,
    current_account,
    extract_session_token,
    forgot_password_otp,
    get_user_profile,
    login,
    logout_session,
    register_student,
    request_email_otp,
    require_current_password,
    require_role,
    reset_password,
    reset_password_by_identifier,
    resolve_session,
    scale_memory_students,
    set_account_password,
    smtp_status,
    update_user_profile,
    validate_smtp_startup_warning,
    verify_email_otp,
)
from campus_map import CANTEENS, DESTINATIONS, CampusMap
from db import DEFAULT_MENU, close_db, db_status, get_conn, init_db, is_db_enabled, run_db, seed_students
from gps_simulator import GpsSimulator
from load_balancer import (
    DEFAULT_WEIGHTS,
    DispatchTracker,
    MAX_RIDER_ORDERS_PER_DAY,
    MENU_PREP_MINUTES,
    build_distance_matrix,
    compute_fleet_utilization,
    compute_jit_status,
    is_order_scheduled_hold,
    solve_min_cost_bipartite_matching,
)
from models import (
    AcceptOrderRequest,
    AutoAssignRequest,
    BulkMenuAvailabilityRequest,
    CampusOneToggleRequest,
    CancelOrderRequest,
    CancelReason,
    ConfirmUtrRequest,
    ForgotPasswordRequest,
    ProfileUpdateRequest,
    CouponPreviewRequest,
    CreateMenuItemRequest,
    CreateOrderRequest,
    CreatePaymentResponse,
    CreateReviewRequest,
    CreateSupportTicketRequest,
    LocalSmtpSetupRequest,
    LoginRequest,
    LoginResponse,
    ManualAssignRequest,
    OrderStatus,
    RegisterRequest,
    RequestOtpRequest,
    ResetPasswordRequest,
    ResolveSupportTicketRequest,
    Role,
    SavedAddressRequest,
    ScaleUsersRequest,
    SendOrderMessageRequest,
    SetPasswordRequest,
    SimulateDropRequest,
    SubmitUtrRequest,
    UpdateMenuItemRequest,
    VerifyEmailOtpRequest,
    VerifyOtpRequest,
    VerifyPaymentRequest,
    WalletTopupRequest,
)
from parity import (
    MAX_CONCURRENT_ACTIVE_ORDERS,
    calculate_order_bill,
    enrich_menu_item,
    normalize_selected_unit_price,
)
from offers import (
    DELIVERY_FEE_INR,
    PREORDER_MIN_SUBTOTAL,
    PREORDER_SLOTS,
)
from payments import (
    load_local_env,
    create_gateway_order,
    fetch_razorpay_payment,
    get_payment_config,
    infer_upi_app,
    is_plausible_utr,
    verify_razorpay_signature,
    verify_webhook_signature,
)
from next_order import MIN_ORDERS, NextOrderModel
from recommendations import fallback_memory_history, personalize_recommendations, predict_demand
from redis_cache import (
    cache_delete_prefix,
    cache_get,
    cache_set,
    close_redis,
    distributed_lock,
    enforce_rate_limit,
    init_redis,
    publish_call_signal,
    publish_dispatch_event,
    redis_status,
    start_call_signal_listener,
    stop_call_signal_listener,
    verify_redis_connection,
)
from search_engine import search_menu_items
from store import (
    MAX_STUDENT_ORDERS_PER_DAY,
    db_bulk_menu_availability,
    db_count_student_prior_orders,
    db_delete_menu_item,
    db_fetch_demand_history,
    db_fetch_order,
    db_fetch_order_sequences,
    db_fetch_visible_orders,
    db_get_stats,
    db_insert_menu_item,
    db_insert_order,
    db_load_active_orders,
    db_load_menu,
    db_record_demand,
    db_update_menu_item,
    db_update_order,
    db_utr_exists,
    ist_today_date,
    parse_iso_to_ist_date,
    store_add_order_message,
    store_adjust_wallet,
    store_count_student_orders_today,
    store_create_support_ticket,
    store_delete_address,
    store_fetch_calendar_orders,
    store_get_all_riders_daily_counts,
    store_get_coupon,
    store_get_order_review,
    store_get_profile,
    store_get_rider_stats,
    store_list_addresses,
    store_list_coupons,
    store_list_order_messages,
    store_list_reviews,
    store_list_support_tickets,
    store_resolve_support_ticket,
    store_save_address,
    store_save_review,
    store_set_campus_one,
    store_student_delivery_signals,
)

logging.basicConfig(level=logging.INFO)
log = logging.getLogger("campusbite")
campus = CampusMap()
simulator: GpsSimulator | None = None
dispatcher = DispatchTracker()
orders: dict[str, dict[str, Any]] = {}
connections: dict[WebSocket, Account] = {}
menu: list[dict[str, Any]] = [enrich_menu_item(dict(item)) for item in DEFAULT_MENU]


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
    view.setdefault("canteen_confirmed", False)
    if view.get("review") is None and not is_db_enabled():
        view["review"] = store_get_order_review(order["id"])
    if account is None or account.role != Role.STUDENT or account.credential != order["student"]:
        view.pop("otp", None)
    return view


async def persist_order(order: dict[str, Any], *, event: dict[str, Any] | None = None) -> None:
    order.setdefault("canteen_confirmed", False)
    if is_db_enabled():
        await run_db(db_update_order, order, event=event)


def _route_travel_eta_sec(canteen: str, destination: str, road_distance_m: float = 0.0) -> int:
    if campus.graph.number_of_nodes() and canteen in campus.landmark_nodes and destination in campus.landmark_nodes:
        try:
            eta = campus.route_with_eta(canteen, destination)
            return int(eta["travel_sec"])
        except Exception:
            pass
    dist = float(road_distance_m or 0.0)
    if dist <= 0:
        return 0
    return max(15, math.ceil(dist / (16.5 / 3.6)))


def refresh_order_metrics() -> list[dict[str, Any]]:
    now = time.time()
    changed: list[dict[str, Any]] = []
    dispatcher.sync_from_simulator(simulator)
    cmap = campus if campus.graph.number_of_nodes() else None
    for order in orders.values():
        status = order["status"]
        if status in (OrderStatus.PREPARING_AWAITING_RIDER.value, OrderStatus.RIDER_AT_CANTEEN.value):
            deadline = order.get("prep_started_at")
            order["prep_remaining_sec"] = (
                0 if order.get("ready_for_pickup")
                else max(0, math.ceil(order["prep_duration_sec"] - (now - deadline))) if deadline
                else order["prep_duration_sec"]
            )
            pickup_eta_sec = 0
            if simulator and order.get("rider_id"):
                rider = simulator.riders.get(order["rider_id"])
                new_rider_status = rider["status"] if rider else "RIDER_REQUESTED"
                if order.get("rider_status") != new_rider_status:
                    order["rider_status"] = new_rider_status
                    changed.append(order)
                if rider and rider["status"] == "AT_CANTEEN" and order.get("rider_accepted") and status != OrderStatus.RIDER_AT_CANTEEN.value:
                    order.update(status=OrderStatus.RIDER_AT_CANTEEN.value, updated_at=now_iso())
                    changed.append(order)
                order["pickup_remaining_meters"] = int(round(simulator.remaining_meters(order["rider_id"]))) if rider and rider["status"] == "HEADING_TO_CANTEEN" else 0
                if rider and rider["status"] == "HEADING_TO_CANTEEN" and hasattr(simulator, "remaining_eta_sec"):
                    pickup_eta_sec = int(simulator.remaining_eta_sec(order["rider_id"]))
            order["remaining_meters"] = int(order.get("road_distance_m", 0))
            last_mile_sec = _route_travel_eta_sec(order["canteen"], order["destination"], order.get("road_distance_m", 0))
            order["travel_eta_sec"] = last_mile_sec + max(0, pickup_eta_sec - order["prep_remaining_sec"])
        elif status == OrderStatus.OUT_FOR_DELIVERY.value:
            order["prep_remaining_sec"] = 0
            live_speed_mps = 0.0
            sim_eta_sec = 0
            if simulator and order.get("rider_id"):
                rider = simulator.riders.get(order["rider_id"])
                order["rider_status"] = rider["status"] if rider else "OUT_FOR_DELIVERY"
                order["remaining_meters"] = int(round(simulator.remaining_meters(order["rider_id"])))
                order["pickup_remaining_meters"] = 0
                if rider and float(rider.get("speed_kmh") or 0) > 1.0:
                    live_speed_mps = float(rider["speed_kmh"]) / 3.6
                if hasattr(simulator, "remaining_eta_sec"):
                    sim_eta_sec = int(simulator.remaining_eta_sec(order["rider_id"]))
                if rider and rider["status"] == "ARRIVED_AT_HOSTEL":
                    order.update(status=OrderStatus.ARRIVED_AT_HOSTEL.value, updated_at=now_iso())
                    changed.append(order)
            remaining = float(order.get("remaining_meters", 0))
            if remaining <= 0:
                order["travel_eta_sec"] = 0
            elif sim_eta_sec > 0:
                order["travel_eta_sec"] = sim_eta_sec
            else:
                eta_speed = max(live_speed_mps, 16.5 / 3.6)
                order["travel_eta_sec"] = math.ceil(remaining / eta_speed)
        elif status == OrderStatus.ARRIVED_AT_HOSTEL.value:
            order["prep_remaining_sec"] = 0
            order["remaining_meters"] = 0
            order["pickup_remaining_meters"] = 0
            order["travel_eta_sec"] = 0
        elif status == OrderStatus.FOOD_RECEIVED.value:
            order["prep_remaining_sec"] = 0
            order["remaining_meters"] = int(order.get("road_distance_m", 0))
            order["pickup_remaining_meters"] = 0
            order["travel_eta_sec"] = _route_travel_eta_sec(order["canteen"], order["destination"], order.get("road_distance_m", 0))
        elif status in (OrderStatus.PLACED.value, OrderStatus.AVAILABLE_PENDING_PAYMENT.value, OrderStatus.PREPARING.value):
            deadline = order.get("prep_started_at")
            if order.get("ready_for_pickup"):
                order["prep_remaining_sec"] = 0
            elif deadline:
                order["prep_remaining_sec"] = max(0, math.ceil(order["prep_duration_sec"] - (now - deadline)))
            else:
                order["prep_remaining_sec"] = order["prep_duration_sec"]
            order["travel_eta_sec"] = _route_travel_eta_sec(order["canteen"], order["destination"], order.get("road_distance_m", 0))
            order["remaining_meters"] = 0
            order["pickup_remaining_meters"] = 0
        else:
            order["prep_remaining_sec"] = 0
            order["travel_eta_sec"] = 0
            order["remaining_meters"] = 0
            order["pickup_remaining_meters"] = 0
        jit = compute_jit_status(order, dispatcher.riders, now=now, campus_map=cmap)
        order["jit_state"] = jit["jit_badge"]
        order["jit_hold_min"] = jit["jit_hold_min"]
        order["estimated_delivery_min"] = jit["estimated_delivery_min"]
        if status == OrderStatus.PREPARING.value:
            dispatcher.record_jit_if_held(order["id"], jit)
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
    auto_dispatch_enabled = os.environ.get("AUTO_DISPATCH_DEMO", "true").strip().lower() != "false"
    now = time.time()
    changed: list[dict[str, Any]] = []
    for order in list(orders.values()):
        if order["status"] == OrderStatus.PREPARING.value and (order.get("payment_status") == "PAID" or order.get("payment_mode") == "cod") and not order.get("rider_id"):
            if auto_dispatch_enabled and order.get("auto_dispatch_eligible", True):
                sched_held, sched_badge = is_order_scheduled_hold(order, now)
                if sched_held:
                    order["jit_state"] = sched_badge
                    continue
                jit = compute_jit_status(order, dispatcher.riders, now=now, campus_map=campus if campus.graph.number_of_nodes() else None)
                if jit["ready_for_dispatch"]:
                    assigned = _assign_orders_with_bipartite([order])
                    changed.extend(assigned)
            continue
        if order["status"] == OrderStatus.FOOD_RECEIVED.value:
            received_at = order.setdefault("food_received_at", now)
            if now - received_at >= 0.8:
                order.update(status=OrderStatus.OUT_FOR_DELIVERY.value, rider_status="OUT_FOR_DELIVERY", updated_at=now_iso())
                changed.append(order)
            continue
        if order["status"] not in (OrderStatus.PREPARING_AWAITING_RIDER.value, OrderStatus.RIDER_AT_CANTEEN.value):
            continue
        rider_id = order.get("rider_id")
        if not rider_id:
            continue
        rider = simulator.riders.get(rider_id)
        if not rider:
            continue
        requested_at = order.get("rider_requested_at") or now
        if order["status"] == OrderStatus.PREPARING_AWAITING_RIDER.value and not order.get("rider_accepted") and (now - requested_at) >= 2.5:
            simulator.accept_request(rider_id, order)
            order.update(rider_accepted=True, rider_status="HEADING_TO_CANTEEN", updated_at=now_iso())
            changed.append(order)
            continue
        deadline = order.get("prep_started_at")
        prep_remaining = max(0, math.ceil(order["prep_duration_sec"] - (now - deadline))) if deadline else order["prep_duration_sec"]
        if order.get("rider_accepted") and rider["status"] == "AT_CANTEEN" and order["status"] == OrderStatus.PREPARING_AWAITING_RIDER.value:
            order.update(status=OrderStatus.RIDER_AT_CANTEEN.value, rider_status="AT_CANTEEN", updated_at=now_iso())
            changed.append(order)
            continue
        if order.get("rider_accepted") and rider["status"] == "AT_CANTEEN" and prep_remaining == 0 and order["status"] == OrderStatus.RIDER_AT_CANTEEN.value:
            simulator.handover(rider_id, order)
            order.update(
                status=OrderStatus.FOOD_RECEIVED.value,
                prep_remaining_sec=0,
                rider_status="FOOD_RECEIVED",
                food_received_at=now,
                updated_at=now_iso(),
            )
            changed.append(order)
    return changed


def _scoped_live_payload(
    base: dict[str, Any],
    account: Account,
    account_orders: list[dict[str, Any]],
) -> dict[str, Any]:
    all_riders = list(base.get("riders") or [])
    all_routes = list(base.get("routes") or [])
    if account.role == Role.STUDENT:
        allowed_riders = {
            o["rider_id"]
            for o in account_orders
            if o.get("rider_id") and o.get("status") not in (OrderStatus.DELIVERED.value, OrderStatus.CANCELLED.value)
        }
        scoped_riders = [r for r in all_riders if r.get("id") in allowed_riders]
        scoped_routes = [rt for rt in all_routes if rt.get("rider_id") in allowed_riders]
    elif account.role == Role.RIDER:
        scoped_riders = [r for r in all_riders if r.get("id") == account.rider_id]
        scoped_routes = [rt for rt in all_routes if rt.get("rider_id") == account.rider_id]
    elif account.role == Role.CANTEEN:
        allowed_riders = {
            o["rider_id"]
            for o in account_orders
            if o.get("rider_id") and o.get("status") not in (OrderStatus.DELIVERED.value, OrderStatus.CANCELLED.value)
        }
        scoped_riders = [r for r in all_riders if r.get("id") in allowed_riders]
        scoped_routes = [rt for rt in all_routes if rt.get("rider_id") in allowed_riders]
    else:
        scoped_riders = all_riders
        scoped_routes = all_routes
    return {
        **base,
        "riders": scoped_riders,
        "routes": scoped_routes,
        "orders": account_orders,
        "menu": menu,
    }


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
        payload = _scoped_live_payload(base, account, visible_orders(account))
        try:
            await socket.send_json(payload)
        except Exception:
            stale.append(socket)
    for socket in stale:
        connections.pop(socket, None)


@asynccontextmanager
async def lifespan(app: FastAPI):
    global simulator, menu
    validate_smtp_startup_warning()
    await asyncio.to_thread(init_db)
    init_redis()
    await verify_redis_connection()
    if is_db_enabled():
        menu = await run_db(db_load_menu)
        active = await run_db(db_load_active_orders)
        orders.clear()
        orders.update(active)
        daily_counts = await run_db(store_get_all_riders_daily_counts)
    else:
        daily_counts = store_get_all_riders_daily_counts(mem_orders=orders)
    for rid, cnt in daily_counts.items():
        if rid in dispatcher.riders:
            dispatcher.riders[rid].completed_deliveries_today = cnt
    for order in orders.values():
        if order.get("rider_id") and order.get("status") not in (OrderStatus.DELIVERED.value, OrderStatus.CANCELLED.value):
            dispatcher.sync_rider_from_order_assignment(order["rider_id"], order["id"])
    await asyncio.to_thread(campus.load)
    simulator = GpsSimulator(campus, broadcast)
    if orders:
        simulator.sync_active_orders(orders)
    dispatcher.sync_from_simulator(simulator)
    await start_call_signal_listener(_deliver_remote_call_signal)
    simulator.start()
    yield
    if simulator:
        await simulator.stop()
    await stop_call_signal_listener()
    await close_redis()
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


def _set_session_cookie(response: Response, token: str) -> None:
    is_prod = os.environ.get("ENV", "").lower() == "production" or os.environ.get("NODE_ENV", "").lower() == "production"
    response.set_cookie(
        key="cc_session",
        value=token,
        httponly=True,
        samesite="lax",
        secure=is_prod,
        path="/",
        max_age=7 * 24 * 3600,
    )


def _clear_session_cookie(response: Response) -> None:
    response.delete_cookie(key="cc_session", path="/")


def _client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
    return forwarded or (request.client.host if request.client else "unknown")


@app.get("/api/health")
async def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "map": "ready" if campus.graph.number_of_nodes() else "loading",
        "database": db_status(),
        "redis": redis_status(),
        "smtp": smtp_status(),
    }


@app.get("/api/auth/otp-status")
async def auth_otp_status() -> dict[str, Any]:
    return smtp_status()


def _is_loopback_client(request: Request) -> bool:
    host = (request.client.host if request.client else "").strip().lower()
    return host in ("127.0.0.1", "::1", "localhost", "testclient")


@app.post("/api/auth/setup-smtp")
async def auth_setup_smtp(body: LocalSmtpSetupRequest, request: Request) -> dict[str, Any]:
    """Localhost-only helper to configure Gmail, Outlook, Brevo, or local Mailpit SMTP cleanly in backend/.env."""
    if not _is_loopback_client(request):
        raise HTTPException(403, "SMTP configuration from the UI is restricted to localhost.")
    import smtplib
    from email.message import EmailMessage
    from setup_local import write_env

    if body.mode == "mailpit":
        def _test_mailpit() -> None:
            with smtplib.SMTP("127.0.0.1", 1025, timeout=5) as client:
                client.ehlo()
        try:
            await asyncio.to_thread(_test_mailpit)
        except Exception as exc:
            raise HTTPException(502, "Local Mailpit catcher is not reachable at 127.0.0.1:1025. Start Docker Mailpit first.") from exc
        write_env({
            "SMTP_HOST": "127.0.0.1",
            "SMTP_PORT": "1025",
            "SMTP_SECURE": "false",
            "SMTP_USER": "",
            "SMTP_PASSWORD": "",
            "SMTP_FROM": "Campus Connect <no-reply@campusbite.local>",
            "SMTP_ALLOW_LOCAL_CATCHER": "true",
        })
        for k in ("SMTP_HOST", "SMTP_PORT", "SMTP_SECURE", "SMTP_USER", "SMTP_PASSWORD", "SMTP_FROM", "SMTP_ALLOW_LOCAL_CATCHER"):
            os.environ.pop(k, None)
        return {"message": "Local Mailpit enabled! View OTP emails at http://localhost:8025", "smtp": smtp_status()}

    host_map = {
        "gmail": "smtp.gmail.com",
        "outlook": "smtp.office365.com",
        "brevo": "smtp-relay.brevo.com",
    }
    smtp_host = host_map[body.mode]
    user = body.smtp_user.strip()
    secret = body.smtp_password.strip()
    if body.mode == "gmail":
        secret = secret.replace(" ", "")
    sender_addr = body.smtp_from.strip() or user
    if not user or not secret or not sender_addr:
        raise HTTPException(422, "Enter SMTP user, app password/key, and sender email address.")
    formatted_from = sender_addr if "<" in sender_addr else f"Campus Connect <{sender_addr}>"

    def _verify_and_optionally_send() -> None:
        with smtplib.SMTP(smtp_host, 587, timeout=15) as client:
            client.ehlo()
            client.starttls()
            client.ehlo()
            client.login(user, secret)
            if body.test_recipient.strip():
                msg = EmailMessage()
                msg["Subject"] = "Campus Connect SMTP Test"
                msg["From"] = formatted_from
                msg["To"] = body.test_recipient.strip()
                msg.set_content("SMTP works! Verification and password-reset codes will arrive here.")
                client.send_message(msg)

    try:
        await asyncio.to_thread(_verify_and_optionally_send)
    except smtplib.SMTPAuthenticationError as exc:
        raise HTTPException(400, f"{smtp_host} rejected those credentials. For Gmail, use a 16-character App Password.") from exc
    except Exception as exc:
        raise HTTPException(502, f"Could not connect to {smtp_host}: {type(exc).__name__}") from exc

    write_env({
        "SMTP_HOST": smtp_host,
        "SMTP_PORT": "587",
        "SMTP_SECURE": "false",
        "SMTP_USER": user,
        "SMTP_PASSWORD": secret,
        "SMTP_FROM": formatted_from,
        "SMTP_ALLOW_LOCAL_CATCHER": "false",
    })
    for k in ("SMTP_HOST", "SMTP_PORT", "SMTP_SECURE", "SMTP_USER", "SMTP_PASSWORD", "SMTP_FROM", "SMTP_ALLOW_LOCAL_CATCHER"):
        os.environ.pop(k, None)
    return {"message": f"SMTP saved and verified via {smtp_host}!", "smtp": smtp_status()}


async def _login_response(token: str, account: Account) -> LoginResponse:
    has_pw = (
        await run_db(account_has_password_by_credential, account.credential)
        if is_db_enabled()
        else account_has_password_by_credential(account.credential)
    )
    return LoginResponse(
        token=token,
        role=account.role,
        name=account.name,
        credential=account.credential,
        canteens=list(account.canteens),
        rider_id=account.rider_id,
        has_password=has_pw,
    )


@app.post("/api/auth/request-otp")
async def auth_request_otp(body: RequestOtpRequest, request: Request) -> dict[str, str]:
    ip = _client_ip(request)
    if not await enforce_rate_limit(f"otp-req-ip:{ip}", 20, 900):
        raise HTTPException(429, "Too many OTP requests from this network. Try again later.")
    if not await enforce_rate_limit(f"otp-req-email:{body.email.strip().lower()}", 5, 900):
        raise HTTPException(429, "Too many OTP requests for this email. Wait 15 minutes and try again.")
    return await request_email_otp(body.email, body.purpose)


@app.post("/api/auth/verify-otp-login", response_model=LoginResponse)
async def auth_verify_otp_login(body: VerifyEmailOtpRequest, request: Request, response: Response) -> LoginResponse:
    await _limit_code_attempts(request, body.email)
    token, account = await verify_email_otp(body.email, body.code)
    _set_session_cookie(response, token)
    return await _login_response(token, account)


@app.post("/api/auth/login", response_model=LoginResponse)
async def auth_login(body: LoginRequest, request: Request, response: Response) -> LoginResponse:
    ip = _client_ip(request)
    if not await enforce_rate_limit(f"login-ip:{ip}", 60, 300):
        raise HTTPException(429, "Too many sign-in attempts. Wait a few minutes and try again.")
    if not await enforce_rate_limit(f"login-cred:{body.credential.strip().lower()}", 10, 300):
        raise HTTPException(429, "Too many sign-in attempts for this account. Wait a few minutes and try again.")
    token, account = await login(body.credential, body.password)
    _set_session_cookie(response, token)
    return await _login_response(token, account)


async def _limit_code_attempts(request: Request, email: str) -> None:
    if not await enforce_rate_limit(f"otp-verify-ip:{_client_ip(request)}", 30, 900):
        raise HTTPException(429, "Too many verification attempts from this network. Try again later.")
    if not await enforce_rate_limit(f"otp-verify-email:{email.strip().lower()}", 10, 900):
        raise HTTPException(429, "Too many attempts. Request a new code later.")


@app.post("/api/auth/register", response_model=LoginResponse)
async def auth_register(body: RegisterRequest, request: Request, response: Response) -> LoginResponse:
    target_email = body.college_email or body.email or ""
    await _limit_code_attempts(request, target_email)
    token, account = await register_student(
        body.name,
        target_email,
        body.password,
        body.code,
        username=body.username,
        personal_email=body.personal_email,
        phone=body.phone,
    )
    _set_session_cookie(response, token)
    return await _login_response(token, account)


@app.post("/api/auth/forgot-password")
@app.post("/auth/forgot-password")
async def auth_forgot_password(body: ForgotPasswordRequest, request: Request) -> dict[str, str]:
    ip = _client_ip(request)
    if not await enforce_rate_limit(f"forgot-ip:{ip}", 20, 900):
        raise HTTPException(429, "Too many reset requests from this network. Wait 15 minutes.")
    if not await enforce_rate_limit(f"forgot-id:{body.identifier.strip().lower()}", 6, 900):
        raise HTTPException(429, "Too many reset requests for this account. Wait 15 minutes.")
    return await forgot_password_otp(body.identifier, body.target)


@app.post("/api/auth/reset-password", response_model=LoginResponse)
async def auth_reset_password(body: ResetPasswordRequest, request: Request, response: Response) -> LoginResponse:
    key = (body.identifier or body.email or "").strip()
    await _limit_code_attempts(request, key)
    token, account = await reset_password_by_identifier(key, body.code, body.password)
    _set_session_cookie(response, token)
    return await _login_response(token, account)


@app.post("/auth/reset-password")
async def auth_reset_password_redirect_flow(body: ResetPasswordRequest, request: Request, response: Response) -> dict[str, str]:
    key = (body.identifier or body.email or "").strip()
    await _limit_code_attempts(request, key)
    await reset_password_by_identifier(key, body.code, body.password)
    _clear_session_cookie(response)
    return {"message": "Password reset successfully. Please sign in with your new password."}


@app.get("/api/auth/profile")
async def auth_get_profile(account: Account = Depends(current_account)) -> dict[str, Any]:
    return await get_user_profile(account.credential)


@app.patch("/api/auth/profile")
async def auth_update_profile(body: ProfileUpdateRequest, account: Account = Depends(current_account)) -> dict[str, Any]:
    return await update_user_profile(
        account.credential,
        body.username,
        body.college_email,
        body.personal_email,
        body.phone,
    )


@app.post("/api/auth/logout")
async def auth_logout(
    response: Response,
    authorization: str | None = Header(default=None),
    cc_session: str | None = Cookie(default=None),
) -> dict[str, str]:
    token = extract_session_token(authorization, cc_session)
    await logout_session(token)
    _clear_session_cookie(response)
    return {"message": "Signed out"}


@app.post("/api/auth/set-password")
async def auth_set_password(
    body: SetPasswordRequest,
    account: Account = Depends(current_account),
) -> dict[str, str]:
    await require_current_password(account, body.current_password)
    await set_account_password(account, body.password)
    return {"message": "Password updated"}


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
    has_pw = (
        await run_db(account_has_password_by_credential, account.credential)
        if is_db_enabled()
        else account_has_password_by_credential(account.credential)
    )
    return {"credential": account.credential, "role": account.role, "name": account.name, "canteens": list(account.canteens), "rider_id": account.rider_id, "has_password": has_pw}


def _assert_canteen_access(account: Account, canteen_name: str) -> None:
    if canteen_name not in CANTEENS:
        raise HTTPException(422, "Choose a valid campus canteen")
    if account.role == Role.CANTEEN and canteen_name not in account.canteens:
        raise HTTPException(403, f"Your account does not manage {canteen_name}")


async def _invalidate_catalog_caches() -> None:
    await cache_delete_prefix("menu:")
    await cache_delete_prefix("search:")
    await cache_delete_prefix("recommendations:")


@app.get("/api/menu")
async def get_menu(
    canteen: str | None = None,
    vegetarian: bool | None = None,
    category: str | None = None,
    max_price: int | None = None,
    min_rating: float | None = None,
    max_prep: int | None = None,
    sort_by: str | None = None,
) -> list[dict[str, Any]]:
    cache_key = "menu:all"
    items: list[dict[str, Any]] | None = None
    if is_db_enabled():
        items = await cache_get(cache_key)
        if items is None:
            items = await run_db(db_load_menu)
            await cache_set(cache_key, items, 60)
        menu[:] = items
        for row in items:
            MENU_PREP_MINUTES[int(row["id"])] = int(row.get("prep_minutes") or 5)
    else:
        items = list(menu)
    filtered = [
        item
        for item in items
        if (not canteen or item["canteen"] == canteen)
        and not (item["canteen"] == "MBA Canteen" and not bool(item.get("vegetarian", True)))
        and (vegetarian is None or bool(item.get("vegetarian", True)) == vegetarian)
        and (not category or category == "All" or item.get("category") == category)
        and (max_price is None or int(item["price"]) <= max_price)
        and (min_rating is None or float(item.get("rating", 4.5)) >= min_rating)
        and (max_prep is None or int(item.get("prep_minutes", 5)) <= max_prep)
    ]
    if sort_by == "price_asc":
        filtered.sort(key=lambda x: int(x["price"]))
    elif sort_by == "price_desc":
        filtered.sort(key=lambda x: int(x["price"]), reverse=True)
    elif sort_by == "rating_desc":
        filtered.sort(key=lambda x: float(x.get("rating", 0)), reverse=True)
    elif sort_by == "prep_asc":
        filtered.sort(key=lambda x: int(x.get("prep_minutes", 5)))
    return filtered


@app.get("/api/search")
async def search_dishes(q: str = Query(min_length=2, max_length=120)) -> dict[str, Any]:
    cleaned = q.strip()
    if len(cleaned) < 2:
        raise HTTPException(400, "Search query must be at least 2 characters")
    q_hash = hashlib.sha256(cleaned.lower().encode("utf-8")).hexdigest()[:24]
    cache_key = f"search:v1:{q_hash}"
    cached = await cache_get(cache_key)
    if cached is not None:
        return cached
    current_menu = await run_db(db_load_menu) if is_db_enabled() else list(menu)
    results = search_menu_items(cleaned, current_menu)
    payload = {"query": cleaned, "mode": "semantic-hybrid-bm25", "items": results}
    await cache_set(cache_key, payload, 60)
    return payload


@app.get("/api/recommendations")
async def get_recommendations(account: Account = Depends(current_account)) -> dict[str, Any]:
    now_ist = datetime.now(ZoneInfo("Asia/Kolkata"))
    cache_key = f"recommendations:{account.credential}:{now_ist.strftime('%a-%H')}"
    cached = await cache_get(cache_key)
    if cached is not None:
        return cached

    current_menu = await run_db(db_load_menu) if is_db_enabled() else list(menu)
    if is_db_enabled():
        history, preferred = await run_db(db_fetch_demand_history, account.credential)
        if not history:
            history = fallback_memory_history(current_menu)
        signals = await run_db(store_student_delivery_signals, account.credential, menu_list=current_menu)
    else:
        history = fallback_memory_history(current_menu)
        preferred = set()
        signals = store_student_delivery_signals(account.credential, mem_orders=orders, menu_list=current_menu)

    picked = personalize_recommendations(
        history,
        current_menu,
        delivered_counts=signals["delivered_counts"],
        item_ratings=signals["item_ratings"],
        category_ratings=signals["category_ratings"],
        canteen_ratings=signals["canteen_ratings"],
        preferred_ids=preferred,
        limit=6,
    )

    payload = {
        "generated_at": now_iso(),
        "model": "personalized deliveries & reviews + 28-day IST seasonal forecast",
        "signals_used": {
            "delivered_orders": signals["delivered_orders_count"],
            "reviews": signals["reviews_count"],
        },
        "items": picked,
    }
    await cache_set(cache_key, payload, 300)
    return payload


_next_order_cache: dict[str, Any] = {}
_next_order_lock = asyncio.Lock()
NEXT_ORDER_RETRAIN_SEC = 600


def _memory_order_sequences(student: str | None = None) -> list[dict[str, Any]]:
    return [
        {
            "student": order["student"],
            "created_at": order["created_at"],
            "item_ids": [int(item["item_id"]) for item in order.get("items", [])],
        }
        for order in orders.values()
        if order["status"] == OrderStatus.DELIVERED.value and student in (None, order["student"])
    ]


async def _next_order_model(current_menu: list[dict[str, Any]]) -> NextOrderModel:
    """Campus-wide model, retrained at most every ten minutes or when the menu changes."""
    menu_key = tuple((int(item["id"]), item["category"], item["canteen"]) for item in current_menu)
    async with _next_order_lock:
        cached = _next_order_cache.get("model")
        if cached and _next_order_cache["menu_key"] == menu_key and time.monotonic() < _next_order_cache["expires"]:
            return cached
        sequences = await run_db(db_fetch_order_sequences) if is_db_enabled() else _memory_order_sequences()
        model = await asyncio.to_thread(NextOrderModel.fit, sequences, current_menu)
        _next_order_cache.update(model=model, menu_key=menu_key, expires=time.monotonic() + NEXT_ORDER_RETRAIN_SEC)
        return model


@app.get("/api/predictions/next-order")
async def predict_next_order(account: Account = Depends(require_role(Role.STUDENT))) -> dict[str, Any]:
    if is_db_enabled():
        history = await run_db(db_fetch_order_sequences, account.credential)
    else:
        history = _memory_order_sequences(account.credential)
    payload: dict[str, Any] = {
        "ready": len(history) >= MIN_ORDERS,
        "orders_seen": len(history),
        "orders_needed": max(0, MIN_ORDERS - len(history)),
        "trained_on": 0,
        "items": [],
    }
    if not payload["ready"]:
        return payload
    if is_db_enabled():
        current_menu = await run_db(db_load_menu)
        signals = await run_db(store_student_delivery_signals, account.credential, menu_list=current_menu)
    else:
        current_menu = list(menu)
        signals = store_student_delivery_signals(account.credential, mem_orders=orders, menu_list=current_menu)
    model = await _next_order_model(current_menu)
    payload["trained_on"] = model.examples
    payload["items"] = model.predict(history, ratings=signals["item_ratings"], menu=current_menu)
    return payload


@app.post("/api/menu")
async def create_menu_item(
    body: CreateMenuItemRequest,
    account: Account = Depends(require_role(Role.CANTEEN, Role.ADMIN)),
) -> dict[str, Any]:
    _assert_canteen_access(account, body.canteen)
    if body.canteen == "MBA Canteen" and not body.vegetarian:
        raise HTTPException(422, "MBA Canteen is a Pure Veg canteen; non-vegetarian items are not permitted.")
    if any(
        item["canteen"] == body.canteen and item["name"].strip().lower() == body.name.lower()
        for item in menu
    ):
        raise HTTPException(409, f"{body.name} is already on the {body.canteen} menu")

    next_id = max((int(item["id"]) for item in menu), default=0) + 1
    new_item: dict[str, Any] = enrich_menu_item({
        "id": next_id,
        "name": body.name,
        "canteen": body.canteen,
        "price": body.price,
        "category": body.category,
        "vegetarian": body.vegetarian,
        "rating": 4.5,
        "available": body.available,
        "prep_minutes": body.prep_minutes,
        "description": body.description,
        "allergens": body.allergens,
    })
    if is_db_enabled():
        new_item = await run_db(db_insert_menu_item, new_item)
    menu.append(new_item)
    MENU_PREP_MINUTES[int(new_item["id"])] = int(new_item.get("prep_minutes") or 5)
    await _invalidate_catalog_caches()
    await broadcast()
    return new_item


@app.patch("/api/menu/{item_id}")
async def update_menu_item(
    item_id: int,
    body: UpdateMenuItemRequest,
    account: Account = Depends(require_role(Role.CANTEEN, Role.ADMIN)),
) -> dict[str, Any]:
    item = next((entry for entry in menu if int(entry["id"]) == item_id), None)
    if not item:
        raise HTTPException(404, "Menu item not found")
    _assert_canteen_access(account, item["canteen"])

    updates = body.model_dump(exclude_none=True)
    if "name" in updates:
        cleaned_name = str(updates["name"]).strip()
        if any(
            entry["id"] != item_id
            and entry["canteen"] == item["canteen"]
            and entry["name"].strip().lower() == cleaned_name.lower()
            for entry in menu
        ):
            raise HTTPException(409, f"{cleaned_name} already exists in {item['canteen']}")
        item["name"] = cleaned_name
    if "price" in updates:
        item["price"] = int(updates["price"])
    if "category" in updates:
        item["category"] = str(updates["category"]).strip()
    if "vegetarian" in updates:
        if item["canteen"] == "MBA Canteen" and updates["vegetarian"] is False:
            raise HTTPException(422, "MBA Canteen is a Pure Veg canteen; non-vegetarian items are not permitted.")
        item["vegetarian"] = bool(updates["vegetarian"])
    if "prep_minutes" in updates:
        item["prep_minutes"] = int(updates["prep_minutes"])
        MENU_PREP_MINUTES[item_id] = item["prep_minutes"]
    if "available" in updates:
        item["available"] = bool(updates["available"])
    if "description" in updates:
        item["description"] = str(updates["description"]).strip()
    if "allergens" in updates:
        item["allergens"] = list(updates["allergens"])

    if is_db_enabled():
        await run_db(db_update_menu_item, item)
    await _invalidate_catalog_caches()
    await broadcast()
    return item


@app.delete("/api/menu/{item_id}")
async def delete_menu_item(
    item_id: int,
    account: Account = Depends(require_role(Role.CANTEEN, Role.ADMIN)),
) -> dict[str, Any]:
    index = next((idx for idx, entry in enumerate(menu) if int(entry["id"]) == item_id), None)
    if index is None:
        raise HTTPException(404, "Menu item not found")
    item = menu[index]
    _assert_canteen_access(account, item["canteen"])
    if is_db_enabled():
        await run_db(db_delete_menu_item, item_id)
    removed = menu.pop(index)
    MENU_PREP_MINUTES.pop(item_id, None)
    await _invalidate_catalog_caches()
    await broadcast()
    return {"deleted": True, "item": removed}


@app.post("/api/menu/bulk-availability")
async def bulk_menu_availability(
    body: BulkMenuAvailabilityRequest,
    account: Account = Depends(require_role(Role.CANTEEN, Role.ADMIN)),
) -> dict[str, Any]:
    _assert_canteen_access(account, body.canteen)
    updated_count = 0
    for entry in menu:
        if entry["canteen"] == body.canteen:
            entry["available"] = body.available
            updated_count += 1
    if is_db_enabled():
        await run_db(db_bulk_menu_availability, body.canteen, body.available)
    await _invalidate_catalog_caches()
    await broadcast()
    return {"canteen": body.canteen, "available": body.available, "updated_count": updated_count}


@app.get("/api/campus/map")
async def get_map(_: Account = Depends(current_account)) -> dict[str, Any]:
    return campus.geojson()


@app.get("/api/campus/locations")
async def get_campus_locations() -> dict[str, Any]:
    return {
        "canteens": list(CANTEENS.keys()),
        "destinations": list(DESTINATIONS.keys()),
        "canteen_coords": {k: list(v) for k, v in CANTEENS.items()},
        "destination_coords": {k: list(v) for k, v in DESTINATIONS.items()},
    }


@app.get("/api/campus/route-eta")
async def get_campus_route_eta(
    origin: str = Query(min_length=2, max_length=80),
    destination: str = Query(min_length=2, max_length=80),
) -> dict[str, Any]:
    if origin not in CANTEENS and origin not in DESTINATIONS:
        raise HTTPException(422, "Unknown campus origin")
    if destination not in CANTEENS and destination not in DESTINATIONS:
        raise HTTPException(422, "Unknown campus destination")
    eta = campus.route_with_eta(origin, destination)
    queue_count = sum(
        1
        for o in orders.values()
        if o.get("canteen") == origin
        and o.get("status") in (OrderStatus.PLACED.value, OrderStatus.PREPARING.value, OrderStatus.PREPARING_AWAITING_RIDER.value)
    )
    return {
        "origin": origin,
        "destination": destination,
        "distance_m": eta["distance_m"],
        "travel_sec": eta["travel_sec"],
        "travel_min": eta["travel_min"],
        "avg_speed_kmh": eta["avg_speed_kmh"],
        "canteen_queue_count": queue_count,
        "canteen_queue_delay_min": min(10, queue_count * 2),
    }


@app.get("/api/offers")
async def get_offers(account: Account = Depends(current_account)) -> dict[str, Any]:
    coupons = await run_db(store_list_coupons) if is_db_enabled() else store_list_coupons()
    return {
        "offers": coupons,
        "delivery_fee": DELIVERY_FEE_INR,
        "preorder_min_subtotal": PREORDER_MIN_SUBTOTAL,
        "preorder_slots": list(PREORDER_SLOTS),
    }


@app.get("/api/coupons")
async def get_coupons(_: Account = Depends(current_account)) -> list[dict[str, Any]]:
    return await run_db(store_list_coupons) if is_db_enabled() else store_list_coupons()


@app.post("/api/coupons/preview")
async def preview_coupon_bill(body: CouponPreviewRequest, account: Account = Depends(require_role(Role.STUDENT))) -> dict[str, Any]:
    catalog = {item["id"]: item for item in menu if item["available"]}
    subtotal = 0
    for requested in body.items:
        item = catalog.get(requested.item_id)
        if not item or item["canteen"] != body.canteen:
            raise HTTPException(422, "Cart items must be available from the selected canteen")
        unit_price, _, _ = normalize_selected_unit_price(
            item,
            requested.variant_label,
            [a.model_dump() for a in requested.addons],
        )
        subtotal += unit_price * requested.quantity

    profile = await run_db(store_get_profile, account.credential) if is_db_enabled() else store_get_profile(account.credential)
    coupon = (await run_db(store_get_coupon, body.coupon_code) if is_db_enabled() else store_get_coupon(body.coupon_code)) if body.coupon_code else None
    bill = calculate_order_bill(
        subtotal,
        canteen=body.canteen,
        coupon=coupon,
        coupon_code=body.coupon_code,
        tip=body.rider_tip,
        campus_one_member=bool(profile["campus_one_member"]),
        wallet_balance=int(profile["wallet_balance"]),
        use_wallet=body.use_wallet,
    )
    return {**bill, "wallet_balance": int(profile["wallet_balance"]), "campus_one_member": bool(profile["campus_one_member"])}


@app.get("/api/profile/summary")
async def get_profile_summary(account: Account = Depends(current_account)) -> dict[str, Any]:
    profile = await run_db(store_get_profile, account.credential) if is_db_enabled() else store_get_profile(account.credential)
    addresses = await run_db(store_list_addresses, account.credential) if is_db_enabled() else store_list_addresses(account.credential)
    extra: dict[str, Any] = {}
    if account.role == Role.STUDENT:
        orders_today = (
            await run_db(store_count_student_orders_today, account.credential)
            if is_db_enabled()
            else store_count_student_orders_today(account.credential, mem_orders=orders)
        )
        extra.update(
            orders_today_count=orders_today,
            daily_order_limit=MAX_STUDENT_ORDERS_PER_DAY,
            orders_remaining_today=max(0, MAX_STUDENT_ORDERS_PER_DAY - orders_today),
        )
    elif account.role == Role.RIDER and account.rider_id:
        extra["rider_stats"] = (
            await run_db(store_get_rider_stats, account.rider_id)
            if is_db_enabled()
            else store_get_rider_stats(account.rider_id, mem_orders=orders)
        )
    return {**profile, "saved_addresses": addresses, **extra}


@app.post("/api/profile/campus-one")
async def toggle_campus_one(body: CampusOneToggleRequest, account: Account = Depends(require_role(Role.STUDENT))) -> dict[str, Any]:
    return await run_db(store_set_campus_one, account.credential, body.active) if is_db_enabled() else store_set_campus_one(account.credential, body.active)


@app.post("/api/profile/wallet/topup")
async def topup_wallet(body: WalletTopupRequest, account: Account = Depends(require_role(Role.STUDENT))) -> dict[str, Any]:
    balance = (
        await run_db(store_adjust_wallet, account.credential, body.amount, "Campus Wallet top-up")
        if is_db_enabled()
        else store_adjust_wallet(account.credential, body.amount, "Campus Wallet top-up")
    )
    return {"wallet_balance": balance}


@app.get("/api/addresses")
async def list_addresses(account: Account = Depends(current_account)) -> list[dict[str, Any]]:
    return await run_db(store_list_addresses, account.credential) if is_db_enabled() else store_list_addresses(account.credential)


@app.post("/api/addresses")
async def save_address(body: SavedAddressRequest, account: Account = Depends(require_role(Role.STUDENT))) -> dict[str, Any]:
    if body.landmark not in DESTINATIONS:
        raise HTTPException(422, "Choose a valid campus landmark for your saved address")
    coords = DESTINATIONS[body.landmark]
    lon = body.lon if body.lon is not None else coords[0]
    lat = body.lat if body.lat is not None else coords[1]
    return (
        await run_db(store_save_address, account.credential, label=body.label, landmark=body.landmark, note=body.note, lat=lat, lon=lon)
        if is_db_enabled()
        else store_save_address(account.credential, label=body.label, landmark=body.landmark, note=body.note, lat=lat, lon=lon)
    )


@app.delete("/api/addresses/{addr_id}")
async def delete_address(addr_id: str, account: Account = Depends(require_role(Role.STUDENT))) -> dict[str, bool]:
    ok = await run_db(store_delete_address, account.credential, addr_id) if is_db_enabled() else store_delete_address(account.credential, addr_id)
    if not ok:
        raise HTTPException(404, "Saved address not found")
    return {"deleted": True}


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


@app.get("/api/orders/calendar")
async def get_order_calendar(
    date: str | None = Query(default=None, max_length=16),
    account: Account = Depends(current_account),
) -> dict[str, Any]:
    return (
        await run_db(store_fetch_calendar_orders, account, target_date=date, mem_orders=orders)
        if is_db_enabled()
        else store_fetch_calendar_orders(account, target_date=date, mem_orders=orders)
    )


@app.post("/api/orders")
async def create_order(body: CreateOrderRequest, account: Account = Depends(require_role(Role.STUDENT))) -> dict[str, Any]:
    orders_today = (
        await run_db(store_count_student_orders_today, account.credential)
        if is_db_enabled()
        else store_count_student_orders_today(account.credential, mem_orders=orders)
    )
    if orders_today >= MAX_STUDENT_ORDERS_PER_DAY:
        raise HTTPException(
            429,
            f"Daily order limit reached: students can place up to {MAX_STUDENT_ORDERS_PER_DAY} orders per day.",
        )
    terminal_statuses = (OrderStatus.DELIVERED.value, OrderStatus.CANCELLED.value)
    active_orders = [
        item for item in orders.values()
        if item["student"] == account.credential and item["status"] not in terminal_statuses
    ]
    if len(active_orders) >= MAX_CONCURRENT_ACTIVE_ORDERS:
        raise HTTPException(
            409,
            f"Maximum {MAX_CONCURRENT_ACTIVE_ORDERS} concurrent active orders reached. Complete or cancel an active order first.",
        )
    if body.canteen not in CANTEENS:
        raise HTTPException(422, "Choose a listed campus canteen")
    if body.destination not in DESTINATIONS:
        raise HTTPException(422, "Choose a listed campus destination")
    catalog = {item["id"]: item for item in menu if item["available"]}
    selected = []
    subtotal = 0
    for requested in body.items:
        item = catalog.get(requested.item_id)
        if not item or item["canteen"] != body.canteen:
            raise HTTPException(422, "Cart items must be available from the selected canteen")
        unit_price, chosen_variant, resolved_addons = normalize_selected_unit_price(
            item,
            requested.variant_label,
            [a.model_dump() for a in requested.addons],
        )
        subtotal += unit_price * requested.quantity
        selected.append(
            {
                "item_id": item["id"],
                "name": item["name"],
                "quantity": requested.quantity,
                "unit_price": unit_price,
                "vegetarian": item["vegetarian"],
                "variant_label": chosen_variant,
                "addons": resolved_addons,
            }
        )
    if body.canteen == "MBA Canteen" and any(not bool(item.get("vegetarian", True)) for item in selected):
        raise HTTPException(422, "MBA Canteen is Pure Veg only; non-vegetarian items are not allowed.")

    profile = await run_db(store_get_profile, account.credential) if is_db_enabled() else store_get_profile(account.credential)
    coupon = (await run_db(store_get_coupon, body.coupon_code) if is_db_enabled() else store_get_coupon(body.coupon_code)) if body.coupon_code else None
    bill = calculate_order_bill(
        subtotal,
        canteen=body.canteen,
        coupon=coupon,
        coupon_code=body.coupon_code,
        tip=body.rider_tip,
        campus_one_member=bool(profile["campus_one_member"]),
        wallet_balance=int(profile["wallet_balance"]),
        use_wallet=body.use_wallet or body.payment_channel == "wallet",
    )
    if body.coupon_code and bill["coupon_error"]:
        raise HTTPException(422, bill["coupon_error"])
    if body.payment_channel == "wallet" and bill["to_pay"] > 0:
        raise HTTPException(409, f"Wallet balance (₹{profile['wallet_balance']}) is less than order total ₹{bill['grand_total']}. Enable partial wallet + UPI instead.")

    oid = str(uuid4())[:8].upper()
    wallet_used = int(bill["wallet_used"])
    if wallet_used > 0 and not is_db_enabled():
        store_adjust_wallet(account.credential, -wallet_used, f"Applied to Order #{oid}", order_id=oid)

    timestamp = now_iso()
    item_prep = max(
        (int(catalog[item["item_id"]].get("prep_minutes") or MENU_PREP_MINUTES.get(item["item_id"], 4)) for item in selected),
        default=4,
    )
    preorder_slot: str | None = None
    if body.is_preorder:
        if subtotal <= PREORDER_MIN_SUBTOTAL:
            raise HTTPException(
                422,
                f"Preorder is available only for orders strictly above ₹{PREORDER_MIN_SUBTOTAL} (current item total ₹{subtotal})",
            )
        chosen_slot = (body.preorder_slot or "").strip() or PREORDER_SLOTS[0]
        if chosen_slot not in PREORDER_SLOTS:
            raise HTTPException(422, "Select a valid campus preorder window")
        preorder_slot = chosen_slot

    today_ist = ist_today_date()
    if body.scheduled_date:
        parsed_sched = parse_iso_to_ist_date(body.scheduled_date)
        if not parsed_sched or parsed_sched < today_ist:
            raise HTTPException(422, "Choose today or an upcoming calendar date")
        scheduled_date_str = parsed_sched.isoformat()
    elif body.scheduled_for:
        parsed_for = parse_iso_to_ist_date(body.scheduled_for)
        if not parsed_for or parsed_for < today_ist:
            raise HTTPException(422, "Choose today or an upcoming scheduled date/time")
        scheduled_date_str = parsed_for.isoformat()
    else:
        scheduled_date_str = today_ist.isoformat()
    scheduled_for_str = (body.scheduled_for or "").strip() or None

    covered_by_wallet = wallet_used > 0 and bill["to_pay"] == 0
    order = {
        "id": oid,
        "student": account.credential,
        "canteen": body.canteen,
        "destination": body.destination,
        "items": selected,
        "subtotal": subtotal,
        "is_preorder": body.is_preorder,
        "preorder_slot": preorder_slot,
        "total": bill["grand_total"] if covered_by_wallet else bill["to_pay"],
        "grand_total": bill["grand_total"],
        "packaging_fee": bill["packaging_fee"],
        "gst_amount": bill["gst_amount"],
        "delivery_fee": bill["delivery_fee"],
        "discount_amount": bill["discount_amount"],
        "rider_tip": bill["rider_tip"],
        "wallet_used": wallet_used,
        "coupon_code": bill["applied_coupon"],
        "cooking_instructions": (body.cooking_instructions or "").strip() or None,
        "delivery_instructions": (body.delivery_instructions or "").strip() or None,
        "no_contact_delivery": bool(body.no_contact_delivery),
        "payment_channel": "wallet" if covered_by_wallet else body.payment_channel,
        "refund_status": "NONE",
        "refund_amount": 0,
        "status": OrderStatus.PLACED.value,
        "cancel_reason": None,
        "payment_status": "PAID" if covered_by_wallet else "UNPAID",
        "paid_to": body.canteen if covered_by_wallet else None,
        "payment_gateway": "campus_wallet" if covered_by_wallet else None,
        "payment_method": "wallet" if covered_by_wallet else None,
        "payment_app": "Campus Wallet" if covered_by_wallet else None,
        "payment_id": f"WLT-{oid}" if covered_by_wallet else None,
        "payment_utr": None,
        "payment_note": None,
        "gateway_order_id": None,
        "upi_id": None,
        "payment_mode": "wallet" if covered_by_wallet else None,
        "otp": None,
        "rider_id": None,
        "rider_name": None,
        "rider_status": None,
        "rider_accepted": False,
        "rider_requested_at": None,
        "canteen_confirmed": False,
        "prep_minutes": item_prep,
        "prep_duration_sec": item_prep * 60,
        "prep_remaining_sec": item_prep * 60,
        "prep_started_at": None,
        "ready_for_pickup": False,
        "batch_id": None,
        "batch_size": 1,
        "batched_with": [],
        "delivery_slot": body.delivery_slot or preorder_slot,
        "jit_state": None,
        "jit_hold_min": 0.0,
        "estimated_delivery_min": 0.0,
        "travel_eta_sec": 0,
        "total_eta_min": 0,
        "remaining_meters": 0,
        "pickup_remaining_meters": 0,
        "road_distance_m": 0,
        "delivered_at": None,
        "scheduled_date": scheduled_date_str,
        "scheduled_for": scheduled_for_str,
        "created_at": timestamp,
        "updated_at": timestamp,
    }
    orders[order["id"]] = order
    if covered_by_wallet:
        _dispatch_paid_order(order, fast_demo=True)
    try:
        if is_db_enabled():
            await run_db(db_insert_order, order)
            if wallet_used > 0:
                await run_db(store_adjust_wallet, account.credential, -wallet_used, f"Applied to Order #{oid}", order_id=oid)
            await run_db(db_record_demand, selected)
            await cache_delete_prefix(f"recommendations:{account.credential}")
    except Exception:
        orders.pop(order["id"], None)
        if wallet_used > 0 and not is_db_enabled():
            store_adjust_wallet(account.credential, wallet_used, f"Rollback failed order #{oid}", order_id=None)
        raise
    dispatcher.emit_event(
        "OrderCreated",
        f"Order #{order['id']} placed by {account.credential} ({body.canteen} -> {body.destination}, prep {item_prep}m)",
        order_id=order["id"],
    )
    await broadcast()
    return order_view(order, account)


@app.post("/api/orders/{order_id}/cancel")
async def cancel_order(order_id: str, body: CancelOrderRequest, account: Account = Depends(require_role(Role.CANTEEN, Role.ADMIN, Role.STUDENT))) -> dict[str, Any]:
    order = await allowed_order(order_id, account, (Role.CANTEEN, Role.ADMIN, Role.STUDENT), canteen_action=True)
    if account.role == Role.STUDENT:
        if order["status"] not in (OrderStatus.PLACED.value, OrderStatus.AVAILABLE_PENDING_PAYMENT.value):
            raise HTTPException(409, "You can only cancel an order before preparation starts")
        if order["payment_status"] == "PENDING_VERIFICATION":
            raise HTTPException(409, "Orders with pending UTR verification can only be cancelled by the canteen or admin")
        if order["payment_status"] != "UNPAID" and order.get("payment_mode") != "wallet":
            raise HTTPException(409, "Orders with submitted or verified payments can only be cancelled by the canteen or admin")
        reason = CancelReason.STUDENT_CANCELLED.value
    else:
        if order["status"] not in (
            OrderStatus.PLACED.value,
            OrderStatus.AVAILABLE_PENDING_PAYMENT.value,
            OrderStatus.PREPARING.value,
            OrderStatus.PREPARING_AWAITING_RIDER.value,
        ):
            raise HTTPException(409, "An order can only be cancelled before handover to the rider")
        reason = body.reason.value

    refund_due = 0
    if order.get("refund_status") != "CREDITED_TO_WALLET":
        if order["payment_status"] == "PAID":
            refund_due = int(order.get("grand_total") or order["total"])
        elif int(order.get("wallet_used") or 0) > 0:
            refund_due = int(order["wallet_used"])

    if refund_due > 0:
        if is_db_enabled():
            await run_db(store_adjust_wallet, order["student"], refund_due, f"Auto-refund for cancelled order #{order['id']}", order_id=order["id"])
        else:
            store_adjust_wallet(order["student"], refund_due, f"Auto-refund for cancelled order #{order['id']}", order_id=order["id"])
        order.update(refund_status="CREDITED_TO_WALLET", refund_amount=refund_due)

    order.update(status=OrderStatus.CANCELLED.value, cancel_reason=reason, updated_at=now_iso())
    if simulator and order.get("rider_id"):
        simulator.release(order["rider_id"], order["id"])
        dispatcher.release_order_from_rider(order["rider_id"], order["id"])
    await persist_order(order)
    await broadcast()
    return order_view(order, account)


def _assign_orders_with_bipartite(target_orders: list[dict[str, Any]], *, allow_batching: bool = True) -> list[dict[str, Any]]:
    if not simulator or not target_orders:
        return []
    dispatcher.sync_from_simulator(simulator)
    cmap = campus if campus.graph.number_of_nodes() else None
    result = solve_min_cost_bipartite_matching(
        target_orders,
        dispatcher.riders,
        dispatcher.weights,
        all_orders=orders,
        allow_batching=allow_batching,
        campus_map=cmap,
    )
    dispatcher.last_cost_matrix = result["cost_matrix"]
    assigned_orders: list[dict[str, Any]] = []
    for match in result["assignments"]:
        rider_id = match["rider_id"]
        batch_id = f"BATCH-{str(uuid4())[:6].upper()}" if match["batched"] else None
        order_ids = match["order_ids"]
        dispatcher.emit_event(
            "BipartiteMatched",
            f"Matched {order_ids} -> {match['rider_name']} ({rider_id}) | cost={match['total_cost']} | batched={match['batched']}",
            order_id=order_ids[0],
            rider_id=rider_id,
            metadata=match,
        )
        for oid in order_ids:
            order = orders.get(oid)
            if not order:
                continue
            if hasattr(simulator, "assign_specific_rider"):
                simulator.assign_specific_rider(rider_id, order)
            else:
                simulator.request_rider(order)
            dispatcher.sync_rider_from_order_assignment(rider_id, oid)
            otp = order.get("otp") or new_delivery_otp()
            distance = simulator.route_distance(order["canteen"], order["destination"])
            initial_eta_sec = _route_travel_eta_sec(order["canteen"], order["destination"], distance)
            now_ts = time.time()
            order.update(
                status=OrderStatus.PREPARING_AWAITING_RIDER.value,
                otp=otp,
                rider_id=rider_id,
                rider_name=dispatcher.riders[rider_id].name,
                rider_status="RIDER_REQUESTED",
                rider_accepted=False,
                rider_requested_at=now_ts,
                batch_id=batch_id,
                batch_size=len(order_ids),
                batched_with=[other for other in order_ids if other != oid],
                road_distance_m=int(round(distance)),
                travel_eta_sec=initial_eta_sec,
                updated_at=now_iso(),
            )
            dispatcher.emit_event(
                "RiderAssigned",
                f"Assigned {dispatcher.riders[rider_id].name} ({rider_id}) to #{oid}"
                + (f" [BATCHED {len(order_ids)} orders]" if len(order_ids) > 1 else ""),
                order_id=oid,
                rider_id=rider_id,
            )
            assigned_orders.append(order)
    return assigned_orders


def _dispatch_paid_order(order: dict[str, Any], *, fast_demo: bool = False) -> None:
    if not simulator:
        raise HTTPException(503, "Rider dispatch is starting; try again shortly")
    dispatcher.sync_from_simulator(simulator)
    now_ts = time.time()
    prep_duration_sec = order["prep_duration_sec"]
    prep_minutes = order["prep_minutes"]
    env_demo = os.environ.get("DEMO_PREP_SECONDS", "").strip()
    if fast_demo and env_demo:
        demo_sec = max(5, int(env_demo))
        prep_duration_sec = demo_sec
        prep_minutes = max(1, math.ceil(demo_sec / 60))
    elif not order.get("canteen_confirmed"):
        active_queue = sum(
            1
            for o in orders.values()
            if o["id"] != order["id"]
            and o["canteen"] == order["canteen"]
            and o["status"] in (OrderStatus.PLACED.value, OrderStatus.PREPARING.value, OrderStatus.PREPARING_AWAITING_RIDER.value)
        )
        prep_minutes = int(order["prep_minutes"]) + min(10, active_queue * 2)
        prep_duration_sec = prep_minutes * 60
    order.update(
        prep_minutes=prep_minutes,
        prep_duration_sec=prep_duration_sec,
        prep_started_at=order.get("prep_started_at") or now_ts,
        prep_remaining_sec=0 if order.get("ready_for_pickup") else prep_duration_sec,
        updated_at=now_iso(),
    )
    jit = compute_jit_status(
        order,
        dispatcher.riders,
        now=now_ts,
        campus_map=campus if campus.graph.number_of_nodes() else None,
    )
    order["jit_state"] = jit["jit_badge"]
    order["jit_hold_min"] = jit["jit_hold_min"]
    order["estimated_delivery_min"] = jit["estimated_delivery_min"]

    sched_held, sched_badge = is_order_scheduled_hold(order, now_ts)
    if sched_held:
        order["jit_state"] = sched_badge
        order.update(status=OrderStatus.PREPARING.value)
        dispatcher.emit_event(
            "JITHold",
            f"Order #{order['id']} held for scheduled slot ({sched_badge}) until window or canteen marks Ready",
            order_id=order["id"],
        )
        return

    if jit["ready_for_dispatch"]:
        assigned = _assign_orders_with_bipartite([order])
        if not assigned:
            raise HTTPException(409, "All campus riders are currently unavailable or at max capacity")
    else:
        order.update(status=OrderStatus.PREPARING.value)
        dispatcher.emit_event(
            "PrepStarted",
            f"Kitchen prep started for #{order['id']} ({prep_minutes}m) at {order['canteen']}",
            order_id=order["id"],
        )
        dispatcher.record_jit_if_held(order["id"], jit)


@app.post("/api/orders/{order_id}/accept")
async def accept_order(order_id: str, body: AcceptOrderRequest = AcceptOrderRequest(), account: Account = Depends(require_role(Role.CANTEEN, Role.ADMIN))) -> dict[str, Any]:
    order = await allowed_order(order_id, account, (Role.CANTEEN, Role.ADMIN), canteen_action=True)
    if order["status"] != OrderStatus.PLACED.value:
        if (order["payment_status"] == "PAID" or order.get("payment_mode") == "cod") and order["status"] in (
            OrderStatus.PREPARING.value,
            OrderStatus.PREPARING_AWAITING_RIDER.value,
            OrderStatus.RIDER_AT_CANTEEN.value,
            OrderStatus.FOOD_RECEIVED.value,
            OrderStatus.OUT_FOR_DELIVERY.value,
            OrderStatus.ARRIVED_AT_HOSTEL.value,
            OrderStatus.DELIVERED.value,
        ):
            if not order.get("canteen_confirmed"):
                order["canteen_confirmed"] = True
                order["updated_at"] = now_iso()
                await persist_order(order)
                await broadcast()
            return order_view(order, account)
        raise HTTPException(409, "Only placed orders can be accepted")
    now_ts = time.time()
    order.update(
        prep_minutes=body.prep_minutes,
        prep_duration_sec=body.prep_minutes * 60,
        prep_remaining_sec=body.prep_minutes * 60,
        prep_started_at=now_ts,
        canteen_confirmed=True,
        updated_at=now_iso(),
    )
    dispatcher.emit_event(
        "PrepStarted",
        f"Canteen accepted #{order['id']} with {body.prep_minutes}m prep",
        order_id=order["id"],
    )
    if order["payment_status"] == "PAID" or order.get("payment_mode") == "cod":
        _dispatch_paid_order(order)
    else:
        order.update(status=OrderStatus.AVAILABLE_PENDING_PAYMENT.value)
    await persist_order(order)
    await broadcast()
    return order_view(order, account)


@app.post("/api/orders/{order_id}/ready")
async def ready_order(order_id: str, account: Account = Depends(require_role(Role.CANTEEN, Role.ADMIN))) -> dict[str, Any]:
    order = await allowed_order(order_id, account, (Role.CANTEEN, Role.ADMIN), canteen_action=True)
    if order["status"] in (
        OrderStatus.FOOD_RECEIVED.value,
        OrderStatus.OUT_FOR_DELIVERY.value,
        OrderStatus.ARRIVED_AT_HOSTEL.value,
        OrderStatus.DELIVERED.value,
    ):
        return order_view(order, account)
    if order["status"] in (OrderStatus.DELIVERED.value, OrderStatus.CANCELLED.value, OrderStatus.OUT_FOR_DELIVERY.value, OrderStatus.ARRIVED_AT_HOSTEL.value):
        raise HTTPException(409, "Order is already beyond kitchen preparation")
    order.update(
        ready_for_pickup=True,
        canteen_confirmed=True,
        prep_remaining_sec=0,
        prep_duration_sec=0,
        updated_at=now_iso(),
    )
    if order["status"] in (OrderStatus.PLACED.value, OrderStatus.AVAILABLE_PENDING_PAYMENT.value):
        is_ready_to_cook = order["payment_status"] == "PAID" or order.get("payment_mode") == "cod"
        order.update(status=OrderStatus.PREPARING.value if is_ready_to_cook else OrderStatus.AVAILABLE_PENDING_PAYMENT.value)
    dispatcher.emit_event(
        "PrepStarted",
        f"Order #{order['id']} marked Ready for Pickup at {order['canteen']} (JIT Hold cleared)",
        order_id=order["id"],
    )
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


@app.post("/api/orders/{order_id}/payment/cod")
async def pay_order_cod(order_id: str, account: Account = Depends(require_role(Role.STUDENT))) -> dict[str, Any]:
    order = await allowed_order(order_id, account, (Role.STUDENT,))
    if order["payment_status"] == "PAID":
        raise HTTPException(409, "This order has already been paid")
    if order["status"] not in (OrderStatus.PLACED.value, OrderStatus.AVAILABLE_PENDING_PAYMENT.value):
        raise HTTPException(409, "COD can only be selected before dispatch starts")
    if not simulator:
        raise HTTPException(503, "Rider dispatch is starting; try again shortly")
    was_placed = order["status"] == OrderStatus.PLACED.value
    order.update(
        payment_mode="cod",
        payment_method="cod",
        payment_channel="cod",
        payment_app="Cash on Delivery",
        payment_gateway="cash_on_delivery",
        payment_note=f"Collect ₹{order['total']} cash/UPI on delivery",
        updated_at=now_iso(),
    )
    _dispatch_paid_order(order, fast_demo=was_placed)
    await persist_order(
        order,
        event={
            "gateway": "cash_on_delivery",
            "event_type": "cod_confirmed",
            "gateway_order_id": None,
            "payment_id": None,
            "utr": None,
            "amount_paise": int(order["total"]) * 100,
            "status": "COD_CONFIRMED",
        },
    )
    await broadcast()
    return order_view(order, account)


@app.post("/api/orders/{order_id}/rider-accept")
async def rider_accept(order_id: str, account: Account = Depends(require_role(Role.RIDER))) -> dict[str, Any]:
    order = await allowed_order(order_id, account, (Role.RIDER,))
    if order.get("rider_accepted") and order["status"] in (
        OrderStatus.PREPARING_AWAITING_RIDER.value,
        OrderStatus.RIDER_AT_CANTEEN.value,
        OrderStatus.FOOD_RECEIVED.value,
        OrderStatus.OUT_FOR_DELIVERY.value,
        OrderStatus.ARRIVED_AT_HOSTEL.value,
    ):
        return order_view(order, account)
    if order["status"] != OrderStatus.PREPARING_AWAITING_RIDER.value:
        raise HTTPException(409, "This delivery request is no longer available")
    if not simulator:
        raise HTTPException(503, "Rider dispatch is starting; try again shortly")
    simulator.accept_request(account.rider_id or "RIDER-01", order)
    order.update(rider_accepted=True, rider_status="HEADING_TO_CANTEEN", updated_at=now_iso())
    await persist_order(order)
    await broadcast()
    return order_view(order, account)


@app.post("/api/orders/{order_id}/rider-arrived-canteen")
async def rider_arrived_canteen(order_id: str, account: Account = Depends(require_role(Role.RIDER, Role.ADMIN))) -> dict[str, Any]:
    order = await allowed_order(order_id, account, (Role.RIDER, Role.ADMIN))
    if order["status"] in (
        OrderStatus.RIDER_AT_CANTEEN.value,
        OrderStatus.FOOD_RECEIVED.value,
        OrderStatus.OUT_FOR_DELIVERY.value,
        OrderStatus.ARRIVED_AT_HOSTEL.value,
        OrderStatus.DELIVERED.value,
    ):
        return order_view(order, account)
    if order["status"] != OrderStatus.PREPARING_AWAITING_RIDER.value:
        raise HTTPException(409, "Order is not awaiting rider pickup at the canteen")
    if not order.get("rider_accepted"):
        raise HTTPException(409, "Accept the delivery request before marking arrival at the canteen")
    if simulator and order.get("rider_id") and hasattr(simulator, "snap_rider_to_canteen"):
        simulator.snap_rider_to_canteen(order["rider_id"], order["canteen"])
    order.update(status=OrderStatus.RIDER_AT_CANTEEN.value, rider_status="AT_CANTEEN", updated_at=now_iso())
    await persist_order(order)
    await broadcast()
    return order_view(order, account)


@app.post("/api/orders/{order_id}/rider-arrived-destination")
async def rider_arrived_destination(order_id: str, account: Account = Depends(require_role(Role.RIDER, Role.ADMIN))) -> dict[str, Any]:
    order = await allowed_order(order_id, account, (Role.RIDER, Role.ADMIN))
    if order["status"] in (OrderStatus.ARRIVED_AT_HOSTEL.value, OrderStatus.DELIVERED.value):
        return order_view(order, account)
    if order["status"] not in (OrderStatus.OUT_FOR_DELIVERY.value, OrderStatus.FOOD_RECEIVED.value):
        raise HTTPException(409, "Food must be picked up before marking arrival at the destination")
    if simulator and order.get("rider_id") and hasattr(simulator, "snap_rider_to_destination"):
        simulator.snap_rider_to_destination(order["rider_id"], order["canteen"], order["destination"])
    order.update(
        status=OrderStatus.ARRIVED_AT_HOSTEL.value,
        rider_status="ARRIVED_AT_HOSTEL",
        remaining_meters=0,
        travel_eta_sec=0,
        updated_at=now_iso(),
    )
    await persist_order(order)
    await broadcast()
    return order_view(order, account)


@app.post("/api/orders/{order_id}/handover")
async def handover_order(order_id: str, account: Account = Depends(require_role(Role.CANTEEN, Role.ADMIN))) -> dict[str, Any]:
    order = await allowed_order(order_id, account, (Role.CANTEEN, Role.ADMIN), canteen_action=True)
    if order["status"] in (
        OrderStatus.FOOD_RECEIVED.value,
        OrderStatus.OUT_FOR_DELIVERY.value,
        OrderStatus.ARRIVED_AT_HOSTEL.value,
        OrderStatus.DELIVERED.value,
    ):
        return order_view(order, account)
    if order["status"] not in (OrderStatus.PREPARING_AWAITING_RIDER.value, OrderStatus.RIDER_AT_CANTEEN.value):
        raise HTTPException(409, "The order is not being prepared")
    refresh_order_metrics()
    if order["prep_remaining_sec"] > 0:
        raise HTTPException(409, "Kitchen preparation is still in progress")
    rider = simulator.riders.get(order["rider_id"]) if simulator and order.get("rider_id") else None
    if not order.get("rider_accepted") or not rider or rider["status"] != "AT_CANTEEN":
        raise HTTPException(409, "Rider must accept the request and reach the canteen before handover")
    simulator.handover(order["rider_id"], order)
    order.update(
        status=OrderStatus.FOOD_RECEIVED.value,
        prep_remaining_sec=0,
        rider_status="FOOD_RECEIVED",
        food_received_at=time.time(),
        updated_at=now_iso(),
    )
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
    if order.get("payment_mode") == "cod" and order["payment_status"] != "PAID":
        order.update(
            payment_status="PAID",
            paid_to=order["canteen"],
            payment_id=f"COD-{order['id']}",
            payment_app="Cash on Delivery",
        )
    delivered_ts = now_iso()
    order.update(status=OrderStatus.DELIVERED.value, delivered_at=delivered_ts, updated_at=delivered_ts)
    rid = order.get("rider_id") or account.rider_id or "RIDER-01"
    if simulator:
        simulator.release(rid, order["id"])
    dispatcher.complete_order_for_rider(rid, order["id"], order["destination"])
    await cache_delete_prefix(f"recommendations:{order['student']}")
    await persist_order(order)
    await broadcast()
    return order_view(order, account)


@app.get("/api/riders/me/stats")
async def my_rider_stats(
    date: str | None = Query(default=None, max_length=16),
    account: Account = Depends(require_role(Role.RIDER)),
) -> dict[str, Any]:
    if not account.rider_id:
        raise HTTPException(400, "Rider ID not linked to this account")
    return (
        await run_db(store_get_rider_stats, account.rider_id, mem_orders=orders, selected_date=date)
        if is_db_enabled()
        else store_get_rider_stats(account.rider_id, mem_orders=orders, selected_date=date)
    )


@app.get("/api/riders/{rider_id}/stats")
async def get_rider_stats_endpoint(
    rider_id: str,
    date: str | None = Query(default=None, max_length=16),
    account: Account = Depends(require_role(Role.ADMIN, Role.RIDER)),
) -> dict[str, Any]:
    if account.role == Role.RIDER and account.rider_id != rider_id:
        raise HTTPException(403, "Riders can only view their own delivery statistics")
    if rider_id not in dispatcher.riders:
        raise HTTPException(404, "Rider not found")
    return (
        await run_db(store_get_rider_stats, rider_id, mem_orders=orders, selected_date=date)
        if is_db_enabled()
        else store_get_rider_stats(rider_id, mem_orders=orders, selected_date=date)
    )


@app.post("/api/orders/{order_id}/review")
async def review_order(
    order_id: str,
    body: CreateReviewRequest,
    account: Account = Depends(require_role(Role.STUDENT)),
) -> dict[str, Any]:
    order = await allowed_order(order_id, account, (Role.STUDENT,))
    if order["status"] != OrderStatus.DELIVERED.value:
        raise HTTPException(409, "You can rate an order after delivery is completed")
    review = (
        await run_db(
            store_save_review,
            order,
            food_rating=body.food_rating,
            rider_rating=body.rider_rating,
            tags=body.tags,
            comment=body.comment,
            menu_list=menu,
        )
        if is_db_enabled()
        else store_save_review(
            order,
            food_rating=body.food_rating,
            rider_rating=body.rider_rating,
            tags=body.tags,
            comment=body.comment,
            menu_list=menu,
        )
    )
    if is_db_enabled():
        menu[:] = await run_db(db_load_menu)
    order["review"] = review
    await _invalidate_catalog_caches()
    await broadcast()
    return review


@app.get("/api/reviews")
async def list_reviews(
    canteen: str | None = None,
    rider_id: str | None = None,
    account: Account = Depends(current_account),
) -> list[dict[str, Any]]:
    student_filter = account.credential if account.role == Role.STUDENT and not canteen and not rider_id else None
    rider_filter = account.rider_id if account.role == Role.RIDER and not rider_id else rider_id
    return (
        await run_db(store_list_reviews, canteen=canteen, rider_id=rider_filter, student=student_filter)
        if is_db_enabled()
        else store_list_reviews(canteen=canteen, rider_id=rider_filter, student=student_filter)
    )


@app.get("/api/orders/{order_id}/messages")
async def list_order_messages(
    order_id: str,
    account: Account = Depends(require_role(Role.STUDENT, Role.RIDER, Role.ADMIN)),
) -> list[dict[str, Any]]:
    await allowed_order(order_id, account, (Role.STUDENT, Role.RIDER, Role.ADMIN))
    return await run_db(store_list_order_messages, order_id) if is_db_enabled() else store_list_order_messages(order_id)


@app.post("/api/orders/{order_id}/messages")
async def post_order_message(
    order_id: str,
    body: SendOrderMessageRequest,
    account: Account = Depends(require_role(Role.STUDENT, Role.RIDER, Role.ADMIN)),
) -> dict[str, Any]:
    await allowed_order(order_id, account, (Role.STUDENT, Role.RIDER, Role.ADMIN))
    msg = (
        await run_db(
            store_add_order_message,
            order_id,
            sender_role=account.role.value,
            sender_name=account.name.split(" (")[0],
            body=body.body,
        )
        if is_db_enabled()
        else store_add_order_message(
            order_id,
            sender_role=account.role.value,
            sender_name=account.name.split(" (")[0],
            body=body.body,
        )
    )
    await broadcast()
    return msg


@app.get("/api/support/tickets")
async def list_support_tickets(account: Account = Depends(require_role(Role.STUDENT, Role.ADMIN, Role.CANTEEN))) -> list[dict[str, Any]]:
    return await run_db(store_list_support_tickets, account) if is_db_enabled() else store_list_support_tickets(account)


@app.post("/api/support/tickets")
async def create_support_ticket(
    body: CreateSupportTicketRequest,
    account: Account = Depends(require_role(Role.STUDENT)),
) -> dict[str, Any]:
    if body.order_id:
        await allowed_order(body.order_id, account, (Role.STUDENT,))
    return (
        await run_db(
            store_create_support_ticket,
            student=account.credential,
            order_id=body.order_id,
            category=body.category,
            message=body.message,
        )
        if is_db_enabled()
        else store_create_support_ticket(
            student=account.credential,
            order_id=body.order_id,
            category=body.category,
            message=body.message,
        )
    )


@app.post("/api/support/tickets/{ticket_id}/resolve")
async def resolve_support_ticket(
    ticket_id: str,
    body: ResolveSupportTicketRequest,
    _: Account = Depends(require_role(Role.ADMIN)),
) -> dict[str, Any]:
    return (
        await run_db(
            store_resolve_support_ticket,
            ticket_id,
            status=body.status,
            resolution_note=body.resolution_note,
            refund_amount=body.refund_amount,
        )
        if is_db_enabled()
        else store_resolve_support_ticket(
            ticket_id,
            status=body.status,
            resolution_note=body.resolution_note,
            refund_amount=body.refund_amount,
        )
    )


@app.get("/api/dispatch/utilization")
async def dispatch_utilization(_: Account = Depends(current_account)) -> dict[str, Any]:
    return compute_fleet_utilization(orders, dispatcher.riders)


@app.get("/api/dispatch/state")
async def dispatch_state(_: Account = Depends(current_account)) -> dict[str, Any]:
    refresh_order_metrics()
    now = time.time()
    cmap = campus if campus.graph.number_of_nodes() else None
    jit_by_order = {
        oid: compute_jit_status(order, dispatcher.riders, now=now, campus_map=cmap)
        for oid, order in orders.items()
        if order["status"] not in (OrderStatus.DELIVERED.value, OrderStatus.CANCELLED.value)
    }
    rider_entries = []
    for r in dispatcher.riders.values():
        stats = await run_db(store_get_rider_stats, r.id, mem_orders=orders) if is_db_enabled() else store_get_rider_stats(r.id, mem_orders=orders)
        rider_entries.append(
            {
                "id": r.id,
                "name": r.name,
                "coord": list(r.coord),
                "active_orders": list(r.active_orders),
                "completed_deliveries_today": r.completed_deliveries_today,
                "daily_cap": MAX_RIDER_ORDERS_PER_DAY,
                "week_count": stats["week_count"],
                "month_count": stats["month_count"],
                "badges": stats["badges"],
                "available": r.available,
                "unavailable_reason": r.unavailable_reason,
            }
        )
    return {
        "riders": rider_entries,
        "daily_cap": MAX_RIDER_ORDERS_PER_DAY,
        "weights": {
            "w1_first_mile": dispatcher.weights.w1_first_mile,
            "w2_active_load": dispatcher.weights.w2_active_load,
            "w3_fatigue": dispatcher.weights.w3_fatigue,
            "w4_wait_time": dispatcher.weights.w4_wait_time,
        },
        "distance_matrix": build_distance_matrix(),
        "orders_jit": jit_by_order,
        "cost_matrix": dispatcher.last_cost_matrix,
        "utilization": compute_fleet_utilization(orders, dispatcher.riders),
        "event_log": dispatcher.event_log,
    }


@app.post("/api/dispatch/auto-assign")
async def dispatch_auto_assign(
    body: AutoAssignRequest = AutoAssignRequest(),
    _: Account = Depends(require_role(Role.ADMIN)),
) -> dict[str, Any]:
    async with distributed_lock("auto-assign", ttl_seconds=10):
        now = time.time()
        candidates: list[dict[str, Any]] = []
        for order in orders.values():
            if order.get("rider_id"):
                continue
            if order.get("payment_status") != "PAID" and order.get("payment_mode") != "cod":
                continue
            if order["status"] not in (OrderStatus.PLACED.value, OrderStatus.PREPARING.value, OrderStatus.PREPARING_AWAITING_RIDER.value):
                continue
            jit = compute_jit_status(order, dispatcher.riders, now=now, campus_map=campus if campus.graph.number_of_nodes() else None)
            if body.force_jit or jit["ready_for_dispatch"]:
                candidates.append(order)

        assigned = _assign_orders_with_bipartite(candidates)
        for item in assigned:
            await persist_order(item)
        if assigned:
            await publish_dispatch_event({"type": "auto_assign", "order_ids": [item["id"] for item in assigned]})
        await broadcast()
        return {
            "assigned_count": len(assigned),
            "assigned_order_ids": [item["id"] for item in assigned],
            "cost_matrix": dispatcher.last_cost_matrix,
            "utilization": compute_fleet_utilization(orders, dispatcher.riders),
        }


@app.post("/api/dispatch/manual-assign")
async def dispatch_manual_assign(
    body: ManualAssignRequest,
    account: Account = Depends(require_role(Role.ADMIN)),
) -> dict[str, Any]:
    order = await allowed_order(body.order_id, account, (Role.ADMIN,))
    if order["status"] in (OrderStatus.DELIVERED.value, OrderStatus.CANCELLED.value) and not body.force:
        raise HTTPException(409, "Terminal orders cannot be assigned without force=true")
    if order["payment_status"] != "PAID" and not body.force:
        raise HTTPException(409, "Only paid orders can be assigned without force=true")
    rider = dispatcher.riders.get(body.rider_id)
    if not rider or not rider.available:
        raise HTTPException(409, f"Rider {body.rider_id} is unavailable")
    if len(rider.active_orders) >= 2:
        raise HTTPException(409, f"{rider.name} is already carrying the max batch of 2 orders")
    if (rider.completed_deliveries_today + len(rider.active_orders)) >= MAX_RIDER_ORDERS_PER_DAY:
        raise HTTPException(409, f"{rider.name} has reached today's maximum limit of {MAX_RIDER_ORDERS_PER_DAY} deliveries")
    if order.get("rider_id") and order["rider_id"] != body.rider_id:
        if simulator:
            simulator.release(order["rider_id"], order["id"])
        dispatcher.release_order_from_rider(order["rider_id"], order["id"])

    if simulator:
        if hasattr(simulator, "assign_specific_rider"):
            simulator.assign_specific_rider(body.rider_id, order)
        else:
            simulator.request_rider(order)
    dispatcher.sync_rider_from_order_assignment(body.rider_id, order["id"])
    otp = order.get("otp") or new_delivery_otp()
    distance = simulator.route_distance(order["canteen"], order["destination"]) if simulator else 350.0
    order.update(
        status=OrderStatus.PREPARING_AWAITING_RIDER.value,
        otp=otp,
        rider_id=body.rider_id,
        rider_name=rider.name,
        rider_status="RIDER_REQUESTED",
        rider_accepted=False,
        rider_requested_at=time.time(),
        road_distance_m=int(round(distance)),
        updated_at=now_iso(),
    )
    dispatcher.emit_event(
        "RiderAssigned",
        f"Admin manually assigned {rider.name} ({rider.id}) to #{order['id']}",
        order_id=order["id"],
        rider_id=rider.id,
    )
    await persist_order(order)
    await broadcast()
    return order_view(order, account)


@app.post("/api/dispatch/riders/{rider_id}/restore")
async def dispatch_restore_rider(rider_id: str, _: Account = Depends(require_role(Role.ADMIN))) -> dict[str, str]:
    if rider_id not in dispatcher.riders:
        raise HTTPException(404, "Rider not found")
    dispatcher.restore_rider(rider_id)
    dispatcher.emit_event("RiderAssigned", f"{dispatcher.riders[rider_id].name} ({rider_id}) restored to active fleet", rider_id=rider_id)
    await broadcast()
    return {"status": "restored", "rider_id": rider_id}


@app.post("/api/orders/{order_id}/simulate-drop")
async def simulate_rider_drop(
    order_id: str,
    body: SimulateDropRequest = SimulateDropRequest(),
    account: Account = Depends(require_role(Role.ADMIN, Role.RIDER)),
) -> dict[str, Any]:
    order = await allowed_order(order_id, account, (Role.ADMIN, Role.RIDER))
    dropped_rider_id = order.get("rider_id")
    if not dropped_rider_id:
        raise HTTPException(409, "Order does not currently have an assigned rider")
    if order["status"] in (OrderStatus.DELIVERED.value, OrderStatus.CANCELLED.value):
        raise HTTPException(409, "Completed or cancelled orders cannot be reassigned")

    async with distributed_lock(f"saga-drop:{dropped_rider_id}", ttl_seconds=10):
        affected_ids = dispatcher.drop_rider(dropped_rider_id, reason=body.reason)
        if order_id not in affected_ids:
            affected_ids.append(order_id)
        if simulator:
            simulator.release(dropped_rider_id)

        released_orders: list[dict[str, Any]] = []
        for oid in affected_ids:
            target = orders.get(oid)
            if not target or target["status"] in (OrderStatus.DELIVERED.value, OrderStatus.CANCELLED.value):
                continue
            target.update(
                status=OrderStatus.PREPARING.value,
                rider_id=None,
                rider_name=None,
                rider_status=None,
                rider_accepted=False,
                rider_requested_at=None,
                batch_id=None,
                batch_size=1,
                batched_with=[],
                ready_for_pickup=True,
                prep_remaining_sec=0,
                updated_at=now_iso(),
            )
            released_orders.append(target)

        reassigned = _assign_orders_with_bipartite(released_orders)
        remaining_unassigned = [o for o in released_orders if o["id"] not in {r["id"] for r in reassigned}]
        if remaining_unassigned:
            reassigned.extend(_assign_orders_with_bipartite(remaining_unassigned, allow_batching=False))
        for item in released_orders:
            if item["id"] in {r["id"] for r in reassigned}:
                dispatcher.emit_event(
                    "CompensatingReassign",
                    f"SAGA compensated #{item['id']}: dropped {dropped_rider_id} -> reassigned to {item['rider_name']} ({item['rider_id']})",
                    order_id=item["id"],
                    rider_id=item["rider_id"],
                )
            await persist_order(item)
        await publish_dispatch_event({"type": "saga_drop", "dropped_rider_id": dropped_rider_id, "reassigned": [o["id"] for o in reassigned]})
        await broadcast()
        return {
            "dropped_rider_id": dropped_rider_id,
            "released_order_ids": [o["id"] for o in released_orders],
            "reassigned_order_ids": [o["id"] for o in reassigned],
            "cost_matrix": dispatcher.last_cost_matrix,
            "order": order_view(order, account),
        }


@app.post("/api/dispatch/simulate-burst")
async def dispatch_simulate_burst(_: Account = Depends(require_role(Role.ADMIN))) -> dict[str, Any]:
    """Spawn 3 simultaneous paid+ready orders (including 2 batch-compatible orders) across real seeded students."""
    burst_specs = [
        ("CB.SC.U4AIE2410001", "MBA Canteen", "Ganga Gate", 3),
        ("CB.SC.U4CSE2410002", "MBA Canteen", "Yagnavalkya Gate", 9),
        ("CB.SC.U4ECE2410003", "IT Canteen", "Amritam Gate", 5),
    ]
    catalog = {item["id"]: item for item in menu}
    created_ids: list[str] = []
    now_ts = time.time()
    today_str = ist_today_date().isoformat()
    if is_db_enabled():
        def _db_students() -> list[str]:
            with get_conn() as conn:
                rows = conn.execute(
                    "SELECT credential FROM users WHERE role = 'STUDENT' AND credential != 'CB.SC.U4AIE24220' ORDER BY credential LIMIT 80"
                ).fetchall()
                return [str(r["credential"]) for r in rows]
        candidate_students = await run_db(_db_students)
    else:
        candidate_students = [
            row["credential"]
            for row in _MEM_USERS.values()
            if row["role"] == "STUDENT" and row["credential"] != "CB.SC.U4AIE24220"
        ]
    candidate_set = set(candidate_students)
    used_in_burst: set[str] = set()
    for idx, (preferred_cred, canteen_name, dest, item_id) in enumerate(burst_specs):
        student_cred = preferred_cred
        busy = any(o["student"] == student_cred and o["status"] not in (OrderStatus.DELIVERED.value, OrderStatus.CANCELLED.value) for o in orders.values())
        if student_cred not in candidate_set or busy or student_cred in used_in_burst:
            fallback = next(
                (
                    cred for cred in candidate_students
                    if cred not in used_in_burst
                    and not any(o["student"] == cred and o["status"] not in (OrderStatus.DELIVERED.value, OrderStatus.CANCELLED.value) for o in orders.values())
                ),
                None,
            )
            if not fallback:
                raise HTTPException(409, "No idle seeded student accounts available for peak burst simulation.")
            student_cred = fallback
        used_in_burst.add(student_cred)
        item = catalog[item_id]
        subtotal = int(item["price"])
        bill = calculate_order_bill(subtotal, canteen=canteen_name)
        oid = str(uuid4())[:8].upper()
        ts = now_iso()
        order = {
            "id": oid,
            "student": student_cred,
            "canteen": canteen_name,
            "destination": dest,
            "items": [{"item_id": item["id"], "name": item["name"], "quantity": 1, "unit_price": subtotal, "vegetarian": item["vegetarian"], "variant_label": None, "addons": []}],
            "subtotal": subtotal,
            "is_preorder": False,
            "preorder_slot": None,
            "total": bill["grand_total"],
            "grand_total": bill["grand_total"],
            "packaging_fee": bill["packaging_fee"],
            "gst_amount": bill["gst_amount"],
            "delivery_fee": bill["delivery_fee"],
            "discount_amount": bill["discount_amount"],
            "rider_tip": bill["rider_tip"],
            "wallet_used": 0,
            "coupon_code": None,
            "cooking_instructions": None,
            "delivery_instructions": None,
            "no_contact_delivery": False,
            "payment_channel": "upi",
            "refund_status": "NONE",
            "refund_amount": 0,
            "status": OrderStatus.PREPARING.value,
            "cancel_reason": None,
            "payment_status": "PAID",
            "paid_to": canteen_name,
            "payment_gateway": "razorpay_sandbox",
            "payment_method": "upi",
            "payment_app": "Google Pay",
            "payment_id": f"pay_sbx_{secrets.token_hex(5)}",
            "payment_utr": None,
            "payment_note": None,
            "gateway_order_id": f"order_sbx_{oid}",
            "upi_id": None,
            "payment_mode": "sandbox",
            "otp": None,
            "rider_id": None,
            "rider_name": None,
            "rider_status": None,
            "rider_accepted": False,
            "rider_requested_at": None,
            "canteen_confirmed": False,
            "prep_minutes": MENU_PREP_MINUTES.get(item_id, 4),
            "prep_duration_sec": 0,
            "prep_remaining_sec": 0,
            "prep_started_at": now_ts - (60 * (idx + 1)),
            "ready_for_pickup": True,
            "auto_dispatch_eligible": False,
            "batch_id": None,
            "batch_size": 1,
            "batched_with": [],
            "delivery_slot": None,
            "jit_state": "Ready for Dispatch",
            "jit_hold_min": 0.0,
            "estimated_delivery_min": 0.0,
            "travel_eta_sec": 0,
            "total_eta_min": 0,
            "remaining_meters": 0,
            "pickup_remaining_meters": 0,
            "road_distance_m": 0,
            "delivered_at": None,
            "scheduled_date": today_str,
            "scheduled_for": None,
            "created_at": ts,
            "updated_at": ts,
        }
        orders[oid] = order
        if is_db_enabled():
            await run_db(db_insert_order, order)
        created_ids.append(oid)
        dispatcher.emit_event("OrderCreated", f"Peak burst order #{oid} ready ({canteen_name} -> {dest})", order_id=oid)
    await broadcast()
    return {"created_order_ids": created_ids, "utilization": compute_fleet_utilization(orders, dispatcher.riders)}


CALL_ACTIONS = {"invite", "accept", "reject", "busy", "end", "offer", "answer", "ice"}
CALL_PAYLOAD_LIMIT = 32_000


async def _send_call_signal(socket: WebSocket, message: dict[str, Any]) -> bool:
    try:
        await socket.send_json(message)
        return True
    except Exception:
        connections.pop(socket, None)
        return False


async def _deliver_remote_call_signal(envelope: dict[str, Any]) -> None:
    target_role = envelope.get("target_role")
    target_key = envelope.get("target_key")
    signal = envelope.get("signal")
    if not isinstance(signal, dict):
        return
    for socket, other in tuple(connections.items()):
        if target_role == "RIDER" and other.role == Role.RIDER and other.rider_id == target_key:
            await _send_call_signal(socket, signal)
        elif target_role == "STUDENT" and other.role == Role.STUDENT and other.credential == target_key:
            await _send_call_signal(socket, signal)
        elif target_role == "HANDLED" and other.credential == target_key:
            await _send_call_signal(socket, signal)


async def relay_call_signal(websocket: WebSocket, account: Account, message: dict[str, Any]) -> None:
    """Relay WebRTC signalling between the student and the rider of one active order. Audio never touches the server."""
    order_id, call_id, action = message.get("order_id"), message.get("call_id"), message.get("action")
    if (
        not isinstance(order_id, str)
        or not isinstance(call_id, str)
        or not 8 <= len(call_id) <= 64
        or not isinstance(action, str)
        or action not in CALL_ACTIONS
    ):
        return
    payload = message.get("payload")
    if payload is not None and len(json.dumps(payload)) > CALL_PAYLOAD_LIMIT:
        return
    reply = {"type": "call_signal", "order_id": order_id, "call_id": call_id}

    async def refuse(detail: str) -> None:
        await _send_call_signal(websocket, {**reply, "action": "unavailable", "detail": detail})

    try:
        order = await allowed_order(order_id, account, (Role.STUDENT, Role.RIDER))
    except HTTPException as exc:
        await refuse(str(exc.detail))
        return
    closed = order["status"] in (OrderStatus.DELIVERED.value, OrderStatus.CANCELLED.value)
    if not order.get("rider_id") or (closed and action in ("invite", "accept")):
        await refuse("Calls are only available while a rider is on this order.")
        return
    if action == "invite" and not await enforce_rate_limit(f"call:{account.credential}:{order_id}", 8, 60):
        await refuse("Too many call attempts. Wait a minute and try again.")
        return

    def is_peer(other: Account) -> bool:
        if account.role == Role.STUDENT:
            return other.role == Role.RIDER and other.rider_id == order["rider_id"]
        return other.role == Role.STUDENT and other.credential == order["student"]

    signal = {
        **reply,
        "action": action,
        "from_name": account.name.split(" (")[0],
        "payload": payload,
    }
    target_role = "RIDER" if account.role == Role.STUDENT else "STUDENT"
    target_key = order["rider_id"] if account.role == Role.STUDENT else order["student"]
    peers = [socket for socket, other in tuple(connections.items()) if is_peer(other)]
    delivered = [await _send_call_signal(socket, signal) for socket in peers]
    if not any(delivered):
        # Also publish over Redis pub/sub so peers connected to another Uvicorn worker receive the call.
        await publish_call_signal({"target_role": target_role, "target_key": target_key, "signal": signal})
        if action == "invite" and not redis_status()["connected"]:
            who = "Your rider" if account.role == Role.STUDENT else "The student"
            await refuse(f"{who} is not online right now. Send a chat message instead.")
    if action in ("accept", "reject"):
        # Stop the ringing in this person's other open tabs (local + other workers via Redis).
        handled_sig = {**reply, "action": "handled"}
        for socket, other in tuple(connections.items()):
            if socket is not websocket and other.credential == account.credential:
                await _send_call_signal(socket, handled_sig)
        await publish_call_signal({"target_role": "HANDLED", "target_key": account.credential, "signal": handled_sig})


@app.get("/api/calls/ice-servers")
async def call_ice_servers(_: Account = Depends(require_role(Role.STUDENT, Role.RIDER))) -> dict[str, Any]:
    local_env = load_local_env()

    def env(name: str, default: str = "") -> str:
        return (os.environ.get(name) or local_env.get(name) or default).strip()

    servers: list[dict[str, Any]] = [{"urls": env("STUN_URL", "stun:stun.l.google.com:19302")}]
    if env("TURN_URL"):
        servers.append({
            "urls": [url.strip() for url in env("TURN_URL").split(",") if url.strip()],
            "username": env("TURN_USERNAME"),
            "credential": env("TURN_CREDENTIAL"),
        })
    return {"ice_servers": servers}


@app.websocket("/ws/live")
async def live(websocket: WebSocket) -> None:
    token = websocket.query_params.get("token", "") or websocket.cookies.get("cc_session", "")
    account = await resolve_session(token)
    if not account:
        await websocket.close(code=4401, reason="Sign in required")
        return
    await websocket.accept()
    connections[websocket] = account
    try:
        initial_snapshot = simulator.snapshot() if simulator else {"type": "live", "riders": [], "routes": []}
        await websocket.send_json(_scoped_live_payload(initial_snapshot, account, visible_orders(account)))
        while True:
            raw_message = await websocket.receive_text()
            try:
                message = json.loads(raw_message)
            except json.JSONDecodeError:
                log.warning("Ignoring malformed live websocket message from %s", account.credential)
                continue
            if isinstance(message, dict) and message.get("type") == "call_signal":
                await relay_call_signal(websocket, account, message)
                continue
            if not isinstance(message, dict) or message.get("type") != "rider_location":
                continue
            if account.role != Role.RIDER or not account.rider_id:
                log.warning("Ignoring rider location message from non-rider account %s", account.credential)
                continue
            order_id = message.get("order_id")
            coordinates = message.get("coordinates")
            latitude = message.get("lat")
            longitude = message.get("lon")
            if (
                isinstance(coordinates, list)
                and len(coordinates) == 2
                and all(isinstance(value, (int, float)) and math.isfinite(value) for value in coordinates)
            ):
                latitude, longitude = coordinates
            supplied_rider_id = message.get("rider_id", account.rider_id)
            if supplied_rider_id != account.rider_id:
                log.warning("Ignoring rider location with mismatched rider id for %s", account.credential)
                continue
            if (
                not isinstance(order_id, str)
                or not isinstance(latitude, (int, float))
                or not isinstance(longitude, (int, float))
                or not math.isfinite(latitude)
                or not math.isfinite(longitude)
                or not -90 <= latitude <= 90
                or not -180 <= longitude <= 180
            ):
                log.warning("Ignoring invalid rider coordinates from %s", account.credential)
                continue
            order = orders.get(order_id)
            if not order or order.get("rider_id") != account.rider_id:
                log.warning("Ignoring rider location for an unassigned order from %s", account.credential)
                continue
            if order["status"] != OrderStatus.OUT_FOR_DELIVERY.value and not (order["status"] == OrderStatus.PREPARING_AWAITING_RIDER.value and order.get("rider_accepted")):
                log.info("Ignoring rider location outside an active delivery for order %s", order_id)
                continue
            if not isinstance(simulator, GpsSimulator):
                continue
            source = message.get("source", "gps")
            if source not in ("gps", "simulation"):
                log.warning("Ignoring unsupported rider location source from %s", account.credential)
                continue
            try:
                simulator.update_external_location(
                    account.rider_id,
                    order_id,
                    [float(longitude), float(latitude)],
                    source,
                )
            except ValueError as exc:
                log.warning("Ignoring rider location for order %s: %s", order_id, exc)
                await websocket.send_json({"type": "location_error", "order_id": order_id, "detail": str(exc)})
                continue
            refresh_order_metrics()
            await broadcast()
    except WebSocketDisconnect:
        pass
    finally:
        connections.pop(websocket, None)
