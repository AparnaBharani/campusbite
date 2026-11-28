from __future__ import annotations

from enum import Enum
from typing import Literal

from pydantic import BaseModel, Field, field_validator


class Role(str, Enum):
    STUDENT = "STUDENT"
    CANTEEN = "CANTEEN"
    RIDER = "RIDER"
    ADMIN = "ADMIN"


class OrderStatus(str, Enum):
    PLACED = "PLACED"
    CANCELLED = "CANCELLED"
    AVAILABLE_PENDING_PAYMENT = "AVAILABLE_PENDING_PAYMENT"
    PREPARING_AWAITING_RIDER = "PREPARING_AWAITING_RIDER"
    # Retained for older clients; new orders use PREPARING_AWAITING_RIDER.
    PREPARING = "PREPARING"
    RIDER_AT_CANTEEN = "RIDER_AT_CANTEEN"
    FOOD_RECEIVED = "FOOD_RECEIVED"
    OUT_FOR_DELIVERY = "OUT_FOR_DELIVERY"
    ARRIVED_AT_HOSTEL = "ARRIVED_AT_HOSTEL"
    DELIVERED = "DELIVERED"


class CancelReason(str, Enum):
    FOOD_OVER = "Food Over"
    BAD_WEATHER = "Bad Weather - Cannot Deliver"
    NO_RIDER = "Delivery Partner Unavailable"


class LoginRequest(BaseModel):
    credential: str = Field(min_length=1, max_length=80)


class LoginResponse(BaseModel):
    token: str
    role: Role
    name: str
    credential: str
    canteens: list[str] = []
    rider_id: str | None = None


class OrderItemInput(BaseModel):
    item_id: int
    quantity: int = Field(ge=1, le=20)


class CreateOrderRequest(BaseModel):
    canteen: str
    items: list[OrderItemInput] = Field(min_length=1, max_length=20)
    destination: str

    @field_validator("canteen", "destination")
    @classmethod
    def strip_text(cls, value: str) -> str:
        return value.strip()


class CancelOrderRequest(BaseModel):
    reason: CancelReason


class AcceptOrderRequest(BaseModel):
    prep_minutes: int = Field(default=6, ge=1, le=30)

    @field_validator("prep_minutes")
    @classmethod
    def supported_prep_time(cls, value: int) -> int:
        if value not in (5, 6, 8, 12):
            raise ValueError("Prep time must be 5, 6, 8, or 12 minutes")
        return value


class VerifyOtpRequest(BaseModel):
    otp: str = Field(pattern=r"^\d{4}$")


class OrderItem(BaseModel):
    item_id: int
    name: str
    quantity: int
    unit_price: int
    vegetarian: bool


class Order(BaseModel):
    id: str
    student: str
    canteen: str
    destination: str
    items: list[OrderItem]
    total: int
    status: OrderStatus
    cancel_reason: str | None = None
    payment_status: Literal["UNPAID", "PAID"] = "UNPAID"
    paid_to: str | None = None
    otp: str | None = None
    rider_id: str | None = None
    rider_name: str | None = None
    rider_status: str | None = None
    rider_accepted: bool = False
    rider_requested_at: float | None = None
    prep_minutes: int = 6
    prep_duration_sec: int = 360
    prep_remaining_sec: int = 0
    prep_started_at: float | None = None
    travel_eta_sec: int = 0
    total_eta_min: int = 0
    remaining_meters: int = 0
    pickup_remaining_meters: int = 0
    road_distance_m: int = 0
    created_at: str
    updated_at: str


class RiderState(BaseModel):
    id: str
    name: str
    status: str
    position: list[float]
    bearing: float
    speed_kmh: float
    order_id: str | None = None
    route: list[list[float]] = []
