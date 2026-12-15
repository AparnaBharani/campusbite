from __future__ import annotations

from typing import Any

DELIVERY_FEE_INR = 25
PREORDER_MIN_SUBTOTAL = 200

PREORDER_SLOTS: tuple[str, ...] = (
    "12:30 PM – 1:00 PM (Lunch Break)",
    "4:15 PM – 4:45 PM (Evening Tea)",
    "7:30 PM – 8:00 PM (Hostel Dinner)",
    "9:00 PM – 9:30 PM (Night Canteen)",
)

OFFERS_CATALOG: tuple[dict[str, Any], ...] = (
    {
        "code": "CAMPUSFIRST",
        "title": "First Order Free Delivery",
        "subtitle": "₹25 off delivery fee on your very first campus order",
        "badge": "NEW STUDENT",
        "min_subtotal": 40,
        "discount_type": "flat_delivery",
        "discount_value": 25,
        "max_discount": 25,
        "first_order_only": True,
    },
    {
        "code": "TEA10",
        "title": "Flat ₹10 Off Snacks & Break Orders",
        "subtitle": "Save ₹10 on orders ₹60 & above",
        "badge": "BREAK DEAL",
        "min_subtotal": 60,
        "discount_type": "flat",
        "discount_value": 10,
        "max_discount": 10,
        "first_order_only": False,
    },
    {
        "code": "AMRITA20",
        "title": "20% Off Up to ₹40",
        "subtitle": "Valid on campus meals & combos ₹150+",
        "badge": "20% OFF",
        "min_subtotal": 150,
        "discount_type": "percent",
        "discount_value": 20,
        "max_discount": 40,
        "first_order_only": False,
    },
    {
        "code": "FEAST50",
        "title": "Preorder Feast · Flat ₹50 Off",
        "subtitle": "Unlocked for bulk / preorder baskets strictly above ₹200",
        "badge": "PREORDER >₹200",
        "min_subtotal": 201,
        "discount_type": "flat",
        "discount_value": 50,
        "max_discount": 50,
        "first_order_only": False,
    },
)

_OFFER_BY_CODE = {offer["code"]: offer for offer in OFFERS_CATALOG}


def evaluate_offer(
    coupon_code: str | None,
    subtotal: int,
    delivery_fee: int = DELIVERY_FEE_INR,
    *,
    prior_orders_count: int = 0,
) -> dict[str, Any]:
    if not coupon_code or not coupon_code.strip():
        return {"valid": True, "code": None, "discount_amount": 0, "message": "No coupon applied"}

    code = coupon_code.strip().upper()
    offer = _OFFER_BY_CODE.get(code)
    if not offer:
        return {"valid": False, "code": code, "discount_amount": 0, "message": f"Coupon {code} is invalid or expired"}

    if offer["first_order_only"] and prior_orders_count > 0:
        return {
            "valid": False,
            "code": code,
            "discount_amount": 0,
            "message": "CAMPUSFIRST is valid only on your first campus order",
        }

    if subtotal < int(offer["min_subtotal"]):
        needed = int(offer["min_subtotal"]) - subtotal
        return {
            "valid": False,
            "code": code,
            "discount_amount": 0,
            "message": f"Add ₹{needed} more to unlock {code} (min item total ₹{offer['min_subtotal']})",
        }

    dtype = offer["discount_type"]
    if dtype == "flat_delivery":
        discount = min(delivery_fee, int(offer["discount_value"]))
    elif dtype == "percent":
        discount = min(int(offer["max_discount"]), round(subtotal * int(offer["discount_value"]) / 100.0))
    else:
        discount = min(subtotal, int(offer["discount_value"]))

    discount = max(0, min(discount, subtotal + delivery_fee - 1))
    return {
        "valid": True,
        "code": code,
        "title": offer["title"],
        "discount_amount": int(discount),
        "message": f"Applied {code}: saved ₹{int(discount)}",
    }
