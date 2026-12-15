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
    STUDENT_CANCELLED = "Cancelled by student"


class LoginRequest(BaseModel):
    credential: str = Field(min_length=1, max_length=120)
    password: str | None = Field(default=None, max_length=128)


class RequestOtpRequest(BaseModel):
    email: str = Field(min_length=5, max_length=120)


class VerifyEmailOtpRequest(BaseModel):
    email: str = Field(min_length=5, max_length=120)
    code: str = Field(pattern=r"^\d{6}$")


class SetPasswordRequest(BaseModel):
    password: str = Field(min_length=6, max_length=128)


class RegisterRequest(BaseModel):
    credential: str = Field(min_length=3, max_length=40, pattern=r"^[A-Za-z0-9._-]+$")
    name: str = Field(min_length=2, max_length=80)
    email: str = Field(min_length=6, max_length=120)
    password: str = Field(min_length=6, max_length=128)

    @field_validator("email")
    @classmethod
    def valid_campus_email(cls, value: str) -> str:
        cleaned = value.strip().lower()
        if "@" not in cleaned or "." not in cleaned.split("@", 1)[1]:
            raise ValueError("Enter a valid campus email address")
        return cleaned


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
    delivery_slot: str | None = Field(default=None, max_length=64)
    coupon_code: str | None = Field(default=None, max_length=32)
    is_preorder: bool = False
    preorder_slot: str | None = Field(default=None, max_length=64)

    @field_validator("canteen", "destination")
    @classmethod
    def strip_text(cls, value: str) -> str:
        return value.strip()


class SubmitReviewRequest(BaseModel):
    food_rating: int = Field(ge=1, le=5)
    delivery_rating: int = Field(ge=1, le=5)
    tags: list[str] = Field(default_factory=list, max_length=8)
    comment: str | None = Field(default=None, max_length=300)


class AutoAssignRequest(BaseModel):
    force_jit: bool = False


class ManualAssignRequest(BaseModel):
    order_id: str = Field(min_length=2, max_length=40)
    rider_id: str = Field(min_length=2, max_length=40)
    force: bool = False


class SimulateDropRequest(BaseModel):
    reason: str = Field(default="Rider breakdown / cancellation", min_length=2, max_length=120)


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


class VerifyPaymentRequest(BaseModel):
    gateway_order_id: str = Field(min_length=4, max_length=120)
    payment_id: str = Field(min_length=4, max_length=120)
    signature: str = Field(min_length=16, max_length=256)
    payment_app: str | None = Field(default=None, max_length=40)
    upi_id: str | None = Field(default=None, max_length=100)

    @field_validator("upi_id")
    @classmethod
    def validate_upi_id(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            return None
        if "@" not in cleaned or " " in cleaned or len(cleaned) < 5:
            raise ValueError("Enter a valid UPI ID (for example: name@okaxis)")
        return cleaned


class SubmitUtrRequest(BaseModel):
    gateway_order_id: str = Field(min_length=4, max_length=120)
    session_token: str = Field(min_length=16, max_length=256)
    utr: str = Field(pattern=r"^\d{12}$")
    payment_app: str = Field(default="Google Pay", min_length=2, max_length=40)
    upi_id: str | None = Field(default=None, max_length=100)

    @field_validator("upi_id")
    @classmethod
    def validate_upi_id(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            return None
        if "@" not in cleaned or " " in cleaned or len(cleaned) < 5:
            raise ValueError("Enter a valid UPI ID (for example: name@okaxis)")
        return cleaned


class ConfirmUtrRequest(BaseModel):
    approved: bool
    prep_minutes: int = Field(default=6, ge=1, le=30)
    rejection_reason: str | None = Field(default=None, max_length=200)

    @field_validator("prep_minutes")
    @classmethod
    def supported_prep_time(cls, value: int) -> int:
        if value not in (5, 6, 8, 12):
            raise ValueError("Prep time must be 5, 6, 8, or 12 minutes")
        return value


class ScaleUsersRequest(BaseModel):
    target_count: int = Field(ge=100, le=25000)


class CreatePaymentResponse(BaseModel):
    mode: Literal["razorpay", "direct_upi", "sandbox"]
    order_id: str
    gateway_order_id: str
    amount: int
    amount_inr: int
    currency: str = "INR"
    key_id: str | None = None
    merchant_name: str
    description: str
    upi_uri: str
    merchant_vpa: str
    sandbox_payment_id: str | None = None
    sandbox_signature: str | None = None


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
    subtotal: int = 0
    discount_amount: int = 0
    coupon_code: str | None = None
    is_preorder: bool = False
    preorder_slot: str | None = None
    total: int
    status: OrderStatus
    cancel_reason: str | None = None
    payment_status: Literal["UNPAID", "PENDING_VERIFICATION", "PAID"] = "UNPAID"
    paid_to: str | None = None
    payment_gateway: str | None = None
    payment_method: str | None = None
    payment_app: str | None = None
    payment_id: str | None = None
    payment_utr: str | None = None
    payment_note: str | None = None
    gateway_order_id: str | None = None
    upi_id: str | None = None
    payment_mode: Literal["razorpay", "direct_upi", "sandbox"] | None = None
    otp: str | None = None
    rider_id: str | None = None
    rider_name: str | None = None
    rider_status: str | None = None
    rider_accepted: bool = False
    rider_requested_at: float | None = None
    canteen_confirmed: bool = False
    prep_minutes: int = 6
    prep_duration_sec: int = 360
    prep_remaining_sec: int = 0
    prep_started_at: float | None = None
    ready_for_pickup: bool = False
    batch_id: str | None = None
    batch_size: int = 1
    batched_with: list[str] = []
    delivery_slot: str | None = None
    jit_state: str | None = None
    jit_hold_min: float = 0.0
    estimated_delivery_min: float = 0.0
    travel_eta_sec: int = 0
    total_eta_min: int = 0
    remaining_meters: int = 0
    pickup_remaining_meters: int = 0
    road_distance_m: int = 0
    review: dict | None = None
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


class CreateMenuItemRequest(BaseModel):
    canteen: str = Field(min_length=2, max_length=60)
    name: str = Field(min_length=2, max_length=80)
    price: int = Field(ge=1, le=5000)
    category: str = Field(default="Snacks", min_length=2, max_length=40)
    vegetarian: bool = True
    prep_minutes: int = Field(default=5, ge=1, le=30)
    available: bool = True

    @field_validator("canteen", "name", "category")
    @classmethod
    def clean_text(cls, value: str) -> str:
        return value.strip()


class UpdateMenuItemRequest(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=80)
    price: int | None = Field(default=None, ge=1, le=5000)
    category: str | None = Field(default=None, min_length=2, max_length=40)
    vegetarian: bool | None = None
    prep_minutes: int | None = Field(default=None, ge=1, le=30)
    available: bool | None = None


class BulkMenuAvailabilityRequest(BaseModel):
    canteen: str = Field(min_length=2, max_length=60)
    available: bool
