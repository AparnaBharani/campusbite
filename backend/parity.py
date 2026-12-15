from __future__ import annotations

from typing import Any

MAX_CONCURRENT_ACTIVE_ORDERS = 3
DEFAULT_DELIVERY_FEE = 25
DEFAULT_PACKAGING_FEE = 5
GST_RATE = 0.05
CAMPUS_ONE_MIN_SUBTOTAL = 99
DEFAULT_WALLET_BALANCE = 150

DEFAULT_COUPONS: list[dict[str, Any]] = [
    {
        "code": "WELCOME50",
        "title": "50% OFF up to ₹40",
        "description": "Save 50% (max ₹40) on orders above ₹60 across all campus canteens",
        "canteen": None,
        "discount_type": "PERCENT",
        "value": 50,
        "min_order": 60,
        "max_discount": 40,
        "free_delivery": False,
        "active": True,
    },
    {
        "code": "CAMPUSFREE",
        "title": "Free Campus Delivery",
        "description": "Zero ₹25 delivery fee on orders above ₹45",
        "canteen": None,
        "discount_type": "FREE_DELIVERY",
        "value": 0,
        "min_order": 45,
        "max_discount": 25,
        "free_delivery": True,
        "active": True,
    },
    {
        "code": "AMRITA20",
        "title": "Flat ₹20 OFF",
        "description": "Instant ₹20 off on orders ₹80 and above",
        "canteen": None,
        "discount_type": "FLAT",
        "value": 20,
        "min_order": 80,
        "max_discount": 20,
        "free_delivery": False,
        "active": True,
    },
    {
        "code": "LATEEXAM15",
        "title": "15% OFF Evening Study",
        "description": "Save 15% up to ₹35 on orders above ₹50",
        "canteen": None,
        "discount_type": "PERCENT",
        "value": 15,
        "min_order": 50,
        "max_discount": 35,
        "free_delivery": False,
        "active": True,
    },
    {
        "code": "FEAST50",
        "title": "Preorder Feast · Flat ₹50 OFF",
        "description": "Unlocked on bulk & scheduled preorder baskets strictly above ₹200",
        "canteen": None,
        "discount_type": "FLAT",
        "value": 50,
        "min_order": 201,
        "max_discount": 50,
        "free_delivery": False,
        "active": True,
    },
]

MENU_ENRICHMENTS: dict[int, dict[str, Any]] = {
    3: {
        "description": "Char-grilled paneer cubes tossed with crisp onions and mint chutney wrapped in flaky paratha.",
        "allergens": ["Dairy", "Gluten"],
        "variants": [{"label": "Regular Wrap", "price_delta": 0}, {"label": "Jumbo Double Paneer", "price_delta": 30}],
        "addons": [{"name": "Extra Mint Mayo", "price": 10}, {"name": "Cheese Slice", "price": 15}],
    },
    4: {
        "description": "Triple-layer grilled garden veggie sandwich with cucumber, tomato, potato masala, and green chutney.",
        "allergens": ["Gluten", "Dairy"],
        "variants": [{"label": "Classic Grilled", "price_delta": 0}, {"label": "Club 3-Layer", "price_delta": 20}],
        "addons": [{"name": "Melted Cheese", "price": 15}, {"name": "Garlic Dip", "price": 10}],
    },
    5: {
        "description": "Golden crispy dosa stuffed with spiced potato masala, served hot with sambar and coconut chutney.",
        "allergens": ["Mustard"],
        "variants": [{"label": "Classic Crispy", "price_delta": 0}, {"label": "Ghee Roast", "price_delta": 15}, {"label": "Cheese Masala", "price_delta": 25}],
        "addons": [{"name": "Extra Sambar Cup", "price": 10}, {"name": "Gunpowder Podi", "price": 10}],
    },
    6: {
        "description": "MBA signature crisp masala dosa with roasted curry-leaf potato filling and twin chutneys.",
        "allergens": ["Mustard"],
        "variants": [{"label": "Classic Crispy", "price_delta": 0}, {"label": "Ghee Roast", "price_delta": 15}, {"label": "Paper Roast", "price_delta": 20}],
        "addons": [{"name": "Extra Chutney", "price": 8}, {"name": "Butter Cube", "price": 12}],
    },
    7: {
        "description": "Wok-tossed basmati rice with crunchy carrots, beans, spring onion, and mild soy seasoning.",
        "allergens": ["Soy"],
        "variants": [{"label": "Regular Bowl", "price_delta": 0}, {"label": "Schezwan Spicy", "price_delta": 15}, {"label": "Large Share Pack", "price_delta": 45}],
        "addons": [{"name": "Crispy Paneer Toss", "price": 25}, {"name": "Chilli Vinegar", "price": 5}],
    },
    8: {
        "description": "Smoky street-style vegetable fried rice finished with toasted garlic and cracked black pepper.",
        "allergens": ["Soy"],
        "variants": [{"label": "Regular Bowl", "price_delta": 0}, {"label": "Schezwan Tossed", "price_delta": 15}, {"label": "Jumbo Box", "price_delta": 45}],
        "addons": [{"name": "Manchurian Gravy", "price": 25}, {"name": "Roasted Cashews", "price": 15}],
    },
    9: {
        "description": "Flaky golden pastry triangles stuffed with spiced potatoes and green peas, served with tamarind dip.",
        "allergens": ["Gluten"],
        "variants": [{"label": "2 Pieces", "price_delta": 0}, {"label": "Chole Samosa Chaat", "price_delta": 25}],
        "addons": [{"name": "Sweet Tamarind Dip", "price": 5}, {"name": "Mint Chutney", "price": 5}],
    },
    10: {
        "description": "Freshly squeezed Kagzi lime juice chilled with rock salt, palm sugar, and crushed ice.",
        "allergens": [],
        "variants": [{"label": "Sweet & Salted", "price_delta": 0}, {"label": "No Sugar Soda", "price_delta": 5}, {"label": "Large 500ml", "price_delta": 15}],
        "addons": [{"name": "Fresh Mint Crushed", "price": 5}, {"name": "Sabja Seeds", "price": 8}],
    },
    11: {
        "description": "Main Canteen favorite marinated paneer tikka wrap with crunchy slaw and spiced mayo.",
        "allergens": ["Dairy", "Gluten"],
        "variants": [{"label": "Classic Roll", "price_delta": 0}, {"label": "Extra Cheesy Roll", "price_delta": 20}],
        "addons": [{"name": "Jalapeno Cheese Dip", "price": 12}, {"name": "Extra Paneer", "price": 25}],
    },
    12: {
        "description": "Brewed Assam leaf chai simmered with crushed cardamom and farm milk.",
        "allergens": ["Dairy"],
        "variants": [{"label": "Regular Sugar", "price_delta": 0}, {"label": "Less Sugar", "price_delta": 0}, {"label": "Masala Ginger", "price_delta": 5}],
        "addons": [{"name": "Bun Butter Side", "price": 15}],
    },
    13: {
        "description": "Velvety chilled espresso blended with thick cream and cocoa dust.",
        "allergens": ["Dairy"],
        "variants": [{"label": "Classic Blend", "price_delta": 0}, {"label": "Strong Double Shot", "price_delta": 15}, {"label": "Large Shaker", "price_delta": 20}],
        "addons": [{"name": "Chocolate Drizzle", "price": 10}, {"name": "Vanilla Scoop", "price": 20}],
    },
    14: {
        "description": "Oven-baked puff pastry filled with caramelized onion-capsicum masala.",
        "allergens": ["Gluten", "Dairy"],
        "variants": [{"label": "Warm Classic", "price_delta": 0}, {"label": "Cheese Stuffed", "price_delta": 15}],
        "addons": [{"name": "Tomato Ketchup Sachet", "price": 0}, {"name": "Spicy Mayo", "price": 10}],
    },
    15: {
        "description": "Shredded Malabar parotta stir-fried in fiery onion-capsicum-tomato masala sauce.",
        "allergens": ["Gluten", "Soy"],
        "variants": [{"label": "Medium Spice", "price_delta": 0}, {"label": "Extra Spicy", "price_delta": 0}, {"label": "Paneer Chilli Parotta", "price_delta": 25}],
        "addons": [{"name": "Cooling Raita", "price": 10}],
    },
    16: {
        "description": "Traditional Kumbakonam degree filter coffee frothed in brass tumbler & davara.",
        "allergens": ["Dairy"],
        "variants": [{"label": "Classic Brass Cup", "price_delta": 0}, {"label": "Strong No-Sugar", "price_delta": 0}, {"label": "Jaggery Sweet", "price_delta": 5}],
        "addons": [{"name": "Extra Decoction Shot", "price": 10}],
    },
    17: {
        "description": "Aromatic saffron-kissed jeerakasala biryani layered with seasonal vegetables, mint, and fried onions.",
        "allergens": ["Dairy", "Cashews"],
        "variants": [{"label": "Regular Plate", "price_delta": 0}, {"label": "Royal Handi Pack", "price_delta": 35}],
        "addons": [{"name": "Cooling Onion Raita", "price": 10}, {"name": "Rich Brinjal Curry", "price": 10}],
    },
    18: {
        "description": "Fluffy golden bhaturas paired with slow-simmered Amritsari chole and pickled onions.",
        "allergens": ["Gluten", "Dairy"],
        "variants": [{"label": "2 Bhaturas", "price_delta": 0}, {"label": "Extra Bhatura Combo", "price_delta": 20}],
        "addons": [{"name": "Boondi Raita", "price": 15}, {"name": "Mango Pickle", "price": 5}],
    },
}


def enrich_menu_item(item: dict[str, Any]) -> dict[str, Any]:
    extra = MENU_ENRICHMENTS.get(int(item["id"]), {})
    return {
        **item,
        "description": item.get("description") or extra.get("description") or f"Freshly prepared {item['name']} at {item['canteen']}.",
        "allergens": list(item.get("allergens") or extra.get("allergens") or []),
        "variants": list(item.get("variants") or extra.get("variants") or []),
        "addons": list(item.get("addons") or extra.get("addons") or []),
        "rating_count": int(item.get("rating_count") or 24),
    }


def normalize_selected_unit_price(catalog_item: dict[str, Any], variant_label: str | None, addons: list[dict[str, Any]] | None) -> tuple[int, str | None, list[dict[str, Any]]]:
    enriched = enrich_menu_item(catalog_item)
    base_price = int(catalog_item["price"])
    chosen_variant: str | None = None
    if variant_label:
        clean_var = variant_label.strip()
        for v in enriched["variants"]:
            if v["label"].lower() == clean_var.lower():
                chosen_variant = v["label"]
                base_price += int(v.get("price_delta") or 0)
                break
        if chosen_variant is None:
            chosen_variant = clean_var
    addon_map = {a["name"].lower(): a for a in enriched["addons"]}
    resolved_addons: list[dict[str, Any]] = []
    for raw in addons or []:
        name = str(raw.get("name") or "").strip()
        if not name:
            continue
        matched = addon_map.get(name.lower())
        addon_price = int(matched["price"]) if matched else max(0, min(200, int(raw.get("price") or 0)))
        addon_name = matched["name"] if matched else name
        base_price += addon_price
        resolved_addons.append({"name": addon_name, "price": addon_price})
    return max(1, base_price), chosen_variant, resolved_addons


def calculate_order_bill(
    subtotal: int,
    *,
    canteen: str | None = None,
    coupon: dict[str, Any] | None = None,
    coupon_code: str | None = None,
    tip: int = 0,
    campus_one_member: bool = False,
    wallet_balance: int = 0,
    use_wallet: bool = False,
) -> dict[str, Any]:
    clean_subtotal = max(0, int(subtotal))
    clean_tip = max(0, min(200, int(tip)))
    packaging_fee = DEFAULT_PACKAGING_FEE if clean_subtotal > 0 else 0
    gst_amount = round(clean_subtotal * GST_RATE) if clean_subtotal > 0 else 0
    delivery_fee = DEFAULT_DELIVERY_FEE if clean_subtotal > 0 else 0
    free_delivery_applied = False

    if clean_subtotal > 0 and campus_one_member and clean_subtotal >= CAMPUS_ONE_MIN_SUBTOTAL:
        delivery_fee = 0
        free_delivery_applied = True

    discount_amount = 0
    applied_coupon: str | None = None
    coupon_error: str | None = None

    if coupon_code and not coupon:
        coupon_error = f"Coupon '{coupon_code.strip().upper()}' was not found or is expired."
    elif coupon:
        if not coupon.get("active", True):
            coupon_error = f"Coupon {coupon['code']} is no longer active."
        elif coupon.get("canteen") and canteen and coupon["canteen"] != canteen:
            coupon_error = f"Coupon {coupon['code']} is valid only for {coupon['canteen']}."
        elif clean_subtotal < int(coupon.get("min_order") or 0):
            coupon_error = f"Add ₹{int(coupon['min_order']) - clean_subtotal} more to apply {coupon['code']}."
        else:
            applied_coupon = coupon["code"]
            if coupon["discount_type"] == "PERCENT":
                raw_disc = round(clean_subtotal * int(coupon["value"]) / 100)
                cap = int(coupon.get("max_discount") or raw_disc)
                discount_amount = min(clean_subtotal, min(raw_disc, cap))
            elif coupon["discount_type"] == "FLAT":
                discount_amount = min(clean_subtotal, int(coupon["value"]))
            elif coupon["discount_type"] == "FREE_DELIVERY":
                delivery_fee = 0
                free_delivery_applied = True
            if coupon.get("free_delivery"):
                delivery_fee = 0
                free_delivery_applied = True

    grand_total = max(1, clean_subtotal + packaging_fee + delivery_fee + gst_amount + clean_tip - discount_amount) if clean_subtotal > 0 else 0
    wallet_used = min(max(0, int(wallet_balance)), grand_total) if (use_wallet and clean_subtotal > 0) else 0
    to_pay = max(0, grand_total - wallet_used)

    return {
        "subtotal": clean_subtotal,
        "packaging_fee": packaging_fee,
        "delivery_fee": delivery_fee,
        "gst_amount": gst_amount,
        "rider_tip": clean_tip,
        "discount_amount": discount_amount,
        "grand_total": grand_total,
        "wallet_used": wallet_used,
        "to_pay": to_pay,
        "applied_coupon": applied_coupon,
        "free_delivery_applied": free_delivery_applied,
        "coupon_error": coupon_error,
    }
