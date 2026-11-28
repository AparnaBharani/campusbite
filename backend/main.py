from __future__ import annotations

import asyncio
import logging
import math
import secrets
import time
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Any
from uuid import uuid4

from fastapi import Depends, FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware

from auth import Account, SESSIONS, current_account, login, require_role
from campus_map import CANTEENS, DESTINATIONS, CampusMap
from gps_simulator import GpsSimulator
from models import AcceptOrderRequest, CancelOrderRequest, CreateOrderRequest, LoginRequest, LoginResponse, OrderStatus, Role, VerifyOtpRequest

logging.basicConfig(level=logging.INFO)
log = logging.getLogger("campusbite")
campus = CampusMap()
simulator: GpsSimulator | None = None
orders: dict[str, dict[str, Any]] = {}
connections: set[WebSocket] = set()
menu = [
    {"id": 3, "name": "Paneer Roll", "canteen": "MBA Canteen", "price": 70, "category": "Rolls", "vegetarian": True, "rating": 4.6, "available": True},
    {"id": 4, "name": "Veg Sandwich", "canteen": "Main Canteen", "price": 45, "category": "Snacks", "vegetarian": True, "rating": 4.4, "available": True},
    {"id": 5, "name": "Masala Dosa", "canteen": "IT Canteen", "price": 45, "category": "Meals", "vegetarian": True, "rating": 4.5, "available": True},
    {"id": 6, "name": "Masala Dosa", "canteen": "MBA Canteen", "price": 40, "category": "Meals", "vegetarian": True, "rating": 4.7, "available": True},
    {"id": 7, "name": "Fried Rice", "canteen": "Main Canteen", "price": 85, "category": "Meals", "vegetarian": True, "rating": 4.3, "available": True},
    {"id": 8, "name": "Veg Fried Rice", "canteen": "IT Canteen", "price": 90, "category": "Meals", "vegetarian": True, "rating": 4.5, "available": True},
    {"id": 9, "name": "Samosa", "canteen": "MBA Canteen", "price": 20, "category": "Snacks", "vegetarian": True, "rating": 4.8, "available": True},
    {"id": 10, "name": "Lime Juice", "canteen": "Main Canteen", "price": 30, "category": "Drinks", "vegetarian": True, "rating": 4.6, "available": True},
    {"id": 11, "name": "Paneer Roll", "canteen": "Main Canteen", "price": 75, "category": "Rolls", "vegetarian": True, "rating": 4.4, "available": True},
    {"id": 12, "name": "Tea", "canteen": "IT Canteen", "price": 15, "category": "Drinks", "vegetarian": True, "rating": 4.7, "available": True},
]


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


def refresh_order_metrics() -> None:
    now = time.time()
    for order in orders.values():
        status = order["status"]
        if status == OrderStatus.PREPARING_AWAITING_RIDER.value:
            deadline = order.get("prep_started_at")
            order["prep_remaining_sec"] = max(0, math.ceil(order["prep_duration_sec"] - (now - deadline))) if deadline else order["prep_duration_sec"]
            if simulator and order.get("rider_id"):
                rider = simulator.riders.get(order["rider_id"])
                order["rider_status"] = rider["status"] if rider else "RIDER_REQUESTED"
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


def visible_orders(account: Account) -> list[dict[str, Any]]:
    values = list(orders.values())
    if account.role == Role.STUDENT:
        values = [item for item in values if item["student"] == account.credential]
    elif account.role == Role.CANTEEN:
        values = [item for item in values if item["canteen"] in account.canteens]
    elif account.role == Role.RIDER:
        values = [item for item in values if item.get("rider_id") == account.rider_id]
    return [order_view(item, account) for item in sorted(values, key=lambda item: item["created_at"], reverse=True)]


async def broadcast() -> None:
    refresh_order_metrics()
    if not connections:
        return
    stale = []
    base = simulator.snapshot() if simulator else {"type": "live", "riders": [], "routes": []}
    for socket in tuple(connections):
        token = socket.query_params.get("token", "")
        account = SESSIONS.get(token)
        if not account:
            stale.append(socket)
            continue
        payload = dict(base)
        payload["orders"] = visible_orders(account)
        try:
            await socket.send_json(payload)
        except Exception:
            stale.append(socket)
    for socket in stale:
        connections.discard(socket)


@asynccontextmanager
async def lifespan(app: FastAPI):
    global simulator
    await asyncio.to_thread(campus.load)
    simulator = GpsSimulator(campus, broadcast)
    simulator.start()
    yield
    if simulator:
        await simulator.stop()


app = FastAPI(title="Campus Connect API", version="1.0.0", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"], allow_credentials=True, allow_methods=["*"], allow_headers=["*"])


def allowed_order(order_id: str, account: Account, roles: tuple[Role, ...], canteen_action: bool = False) -> dict[str, Any]:
    order = orders.get(order_id)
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
async def health() -> dict[str, str]:
    return {"status": "ok", "map": "ready" if campus.graph.number_of_nodes() else "loading"}


@app.post("/api/auth/login", response_model=LoginResponse)
async def auth_login(body: LoginRequest) -> LoginResponse:
    token, account = login(body.credential)
    return LoginResponse(token=token, role=account.role, name=account.name, credential=account.credential, canteens=list(account.canteens), rider_id=account.rider_id)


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
    return visible_orders(account)


@app.post("/api/orders")
async def create_order(body: CreateOrderRequest, account: Account = Depends(require_role(Role.STUDENT))) -> dict[str, Any]:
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
             "paid_to": None, "otp": None, "rider_id": None, "rider_name": None,
             "rider_status": None, "rider_accepted": False, "rider_requested_at": None,
             "prep_minutes": 6, "prep_duration_sec": 360, "prep_remaining_sec": 0, "prep_started_at": None,
             "travel_eta_sec": 0, "total_eta_min": 0, "remaining_meters": 0, "pickup_remaining_meters": 0, "road_distance_m": 0,
             "created_at": timestamp, "updated_at": timestamp}
    orders[order["id"]] = order
    await broadcast()
    return order_view(order, account)


@app.post("/api/orders/{order_id}/cancel")
async def cancel_order(order_id: str, body: CancelOrderRequest, account: Account = Depends(require_role(Role.CANTEEN, Role.ADMIN))) -> dict[str, Any]:
    order = allowed_order(order_id, account, (Role.CANTEEN, Role.ADMIN), canteen_action=True)
    if order["status"] not in (OrderStatus.PLACED.value, OrderStatus.AVAILABLE_PENDING_PAYMENT.value, OrderStatus.PREPARING_AWAITING_RIDER.value):
        raise HTTPException(409, "An order can only be cancelled before handover to the rider")
    order.update(status=OrderStatus.CANCELLED.value, cancel_reason=body.reason.value, updated_at=now_iso())
    if simulator and order.get("rider_id"):
        simulator.release(order["rider_id"])
    await broadcast()
    return order_view(order, account)


@app.post("/api/orders/{order_id}/accept")
async def accept_order(order_id: str, body: AcceptOrderRequest = AcceptOrderRequest(), account: Account = Depends(require_role(Role.CANTEEN, Role.ADMIN))) -> dict[str, Any]:
    order = allowed_order(order_id, account, (Role.CANTEEN, Role.ADMIN), canteen_action=True)
    if order["status"] != OrderStatus.PLACED.value:
        raise HTTPException(409, "Only placed orders can be accepted")
    order.update(status=OrderStatus.AVAILABLE_PENDING_PAYMENT.value, prep_minutes=body.prep_minutes,
                 prep_duration_sec=body.prep_minutes * 60, prep_remaining_sec=body.prep_minutes * 60, updated_at=now_iso())
    await broadcast()
    return order_view(order, account)


@app.post("/api/orders/{order_id}/pay")
async def pay_order(order_id: str, account: Account = Depends(require_role(Role.STUDENT))) -> dict[str, Any]:
    order = allowed_order(order_id, account, (Role.STUDENT,))
    if order["status"] != OrderStatus.AVAILABLE_PENDING_PAYMENT.value:
        raise HTTPException(409, "The canteen must confirm food availability before payment")
    if not simulator:
        raise HTTPException(503, "Rider dispatch is starting; try again shortly")
    otp = new_delivery_otp()
    try:
        rider_id = simulator.request_rider(order)
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    distance = simulator.route_distance(order["canteen"], order["destination"])
    requested_at = time.time()
    order.update(status=OrderStatus.PREPARING_AWAITING_RIDER.value, payment_status="PAID", paid_to=order["canteen"],
                 otp=otp, rider_id=rider_id,
                 rider_name=simulator.riders[rider_id]["name"], rider_status="RIDER_REQUESTED",
                 rider_accepted=False, rider_requested_at=requested_at, prep_started_at=requested_at,
                 prep_remaining_sec=order["prep_duration_sec"], road_distance_m=int(round(distance)),
                 travel_eta_sec=300, total_eta_min=math.ceil((order["prep_duration_sec"] + 300) / 60), updated_at=now_iso())
    await broadcast()
    return order_view(order, account)


@app.post("/api/orders/{order_id}/rider-accept")
async def rider_accept(order_id: str, account: Account = Depends(require_role(Role.RIDER))) -> dict[str, Any]:
    order = allowed_order(order_id, account, (Role.RIDER,))
    if order["status"] != OrderStatus.PREPARING_AWAITING_RIDER.value or order.get("rider_accepted"):
        raise HTTPException(409, "This delivery request is no longer available")
    if not simulator:
        raise HTTPException(503, "Rider dispatch is starting; try again shortly")
    simulator.accept_request(account.rider_id or "RIDER-01", order)
    order.update(rider_accepted=True, rider_status="HEADING_TO_CANTEEN", updated_at=now_iso())
    await broadcast()
    return order_view(order, account)


@app.post("/api/orders/{order_id}/handover")
async def handover_order(order_id: str, account: Account = Depends(require_role(Role.CANTEEN, Role.ADMIN))) -> dict[str, Any]:
    order = allowed_order(order_id, account, (Role.CANTEEN, Role.ADMIN), canteen_action=True)
    if order["status"] != OrderStatus.PREPARING_AWAITING_RIDER.value:
        raise HTTPException(409, "The order is not being prepared")
    refresh_order_metrics()
    if order["prep_remaining_sec"] > 0:
        raise HTTPException(409, "Kitchen preparation is still in progress")
    rider = simulator.riders.get(order["rider_id"]) if simulator and order.get("rider_id") else None
    if not order.get("rider_accepted") or not rider or rider["status"] != "AT_CANTEEN":
        raise HTTPException(409, "Ravi must accept the request and reach the canteen before handover")
    simulator.handover(order["rider_id"], order)
    order.update(status=OrderStatus.OUT_FOR_DELIVERY.value, prep_remaining_sec=0, rider_status="OUT_FOR_DELIVERY", updated_at=now_iso())
    await broadcast()
    return order_view(order, account)


@app.post("/api/orders/{order_id}/verify-otp")
async def verify_otp(order_id: str, body: VerifyOtpRequest, account: Account = Depends(require_role(Role.RIDER))) -> dict[str, Any]:
    order = allowed_order(order_id, account, (Role.RIDER,))
    if order["status"] != OrderStatus.ARRIVED_AT_HOSTEL.value:
        raise HTTPException(409, "Mark arrival at the hostel before verifying delivery")
    if not secrets.compare_digest(order["otp"] or "", body.otp):
        raise HTTPException(400, "Invalid OTP. Ask the student for their 4-digit delivery code.")
    order.update(status=OrderStatus.DELIVERED.value, updated_at=now_iso())
    if simulator:
        simulator.release(account.rider_id or "RIDER-01")
    await broadcast()
    return order_view(order, account)


@app.websocket("/ws/live")
async def live(websocket: WebSocket) -> None:
    token = websocket.query_params.get("token", "")
    if token not in SESSIONS:
        await websocket.close(code=4401, reason="Sign in required")
        return
    await websocket.accept()
    connections.add(websocket)
    try:
        await websocket.send_json({**(simulator.snapshot() if simulator else {"type": "live", "riders": [], "routes": []}), "orders": visible_orders(SESSIONS[token])})
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        pass
    finally:
        connections.discard(websocket)
