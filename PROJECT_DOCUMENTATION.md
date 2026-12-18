# Swiggy Campus Connect (Amrita Ettimadai) — Complete Architecture & Algorithm Documentation

**Live Production URL:** <https://campus-connect-silk-alpha.vercel.app>  
**Stack:** React 18 + TypeScript + Vite + Tailwind CSS + MapLibre GL / Turf.js (`frontend/`) · FastAPI + PostgreSQL (`psycopg` / `psycopg_pool`) + Redis (`redis.asyncio`) + NetworkX/OSM (`backend/`) · Deployed as dual Vercel Services (`vercel.json`)

This document serves as the master technical reference for every component, database table, API workflow, UI view, security control, and algorithm implemented across the Campus Connect platform—including load-balancing dispatch, hybrid semantic search, personalized review-driven recommendations, multi-mode payments, and full Swiggy marketplace parity features.

> For deep-dive worked numerical proofs of the 6 dispatch optimization modules alone, see [LOAD_BALANCING_ARCHITECTURE.md](LOAD_BALANCING_ARCHITECTURE.md).

---

## 1. System Topology & Multi-Role Architecture

Campus Connect models a hyperlocal food ordering and delivery network inside Amrita Vishwa Vidyapeetham (Ettimadai Campus):

- **3 Independent Campus Canteens (`CANTEENS`):**
  1. `Main Canteen` (`MC`)
  2. `IT Canteen` (`IT`)
  3. `MBA Canteen` (`MBA`)
- **5 Campus Riders (`RIDER-01` .. `RIDER-05`):** Tracked on a real OpenStreetMap campus road graph (`513` connected nodes from `backend/data/amrita_campus.geojson`).
- **40+ Campus Drop-Off Destinations (`DESTINATIONS`):** Hostel gates (`Amritam Gate`, `Vasishta Gate`, `Ganga Gate`, `Yagnavalkya Gate`), Academic Blocks (`AB1`–`AB4`), Bhavanams, and campus facilities.
- **4 Server-Enforced Roles (`Role`):**
  - `STUDENT` — Browse/filter menus, hybrid intent search, personalized recommendations, customize items (variants/add-ons), apply coupons & Wallet/UPI/COD, schedule preorders (`> ₹200`), track live 3D scooty location, chat with riders, view GST invoices, file support tickets, and submit post-delivery ratings/reviews.
  - `CANTEEN` — Outlet-scoped partner desk (`MC`, `IT`, or `MBA`). Manage live menu CRUD (add/edit/delete dishes, toggle availability, bulk mark in/out of stock, set veg/non-veg, edit prep times), accept incoming paid/COD orders, verify 12-digit direct UPI UTRs, and mark orders Ready for Pickup / Handover.
  - `RIDER` — Delivery queue for assigned/batched orders (`BATCHED (2 orders)`), accept pickup requests, trigger arrival at hostel gate, verify 4-digit student OTP, message students, stream simulated/GPS coordinates, or simulate rider breakdown (`RiderCancelled`).
  - `ADMIN` — Campus Operations & Dispatch Control Center: view fleet utilization %, run exact Minimum-Cost Bipartite auto-assignment, inspect the `(Rider, Order)` Cost Matrix, override manual assignment, trigger peak burst simulations, inspect SAGA event logs, scale student pools (`1,200` to `9,000+` users), and resolve support tickets with Wallet refunds.

---

## 2. Repository Map & Migrations

### Backend Modules (`backend/`)
| File | Responsibility |
| :--- | :--- |
| `main.py` | FastAPI lifespan, WebSocket `/ws/live` broadcaster, demo auto-progression loop, and all REST endpoints |
| `auth.py` | Scrypt password hashing (`scrypt$salt$digest`), HMAC-SHA256 HTTP-only session cookies, required student passwords, emailed codes for sign-up / sign-in / forgot password (campus domains only), role enforcement, dynamic student scaling (`1,200`–`9,000+` users) |
| `db.py` | `psycopg_pool.ConnectionPool` management, advisory-locked SQL migrations (`001`–`008`), default menu (`24` Veg + Non-Veg items `id 3..24`), core demo accounts & 5 riders |
| `store.py` | Relational CRUD & in-memory parity fallbacks (`_serialize_order_row`, orders, menu, profiles, Campus Wallet ledger, saved addresses, coupons, order reviews, masked chat messages, support tickets) |
| `parity.py` | Swiggy-parity billing (`calculate_order_bill`: item subtotal + ₹5 packaging + ₹25/Campus One free delivery + 5% GST − coupon discount + rider tip − wallet), portion/add-on price normalization, `MAX_CONCURRENT_ACTIVE_ORDERS = 3`, coupon rules |
| `offers.py` | Preorder rules (`PREORDER_MIN_SUBTOTAL = 200`, `PREORDER_SLOTS`), offer catalog metadata |
| `payments.py` | Multi-mode checkout (`razorpay` / `direct_upi` / `sandbox`), HMAC-SHA256 Razorpay & webhook verification, 12-digit UTR plausibility check, `upi://pay` URI builder |
| `load_balancer.py` | Spatial coordinate model, JIT dispatch engine, weighted bipartite branch-and-bound solver, VRP-lite batching, utilization surge detector, SAGA recovery & event log |
| `campus_map.py` | Parses `backend/data/amrita_campus.geojson` into an undirected weighted `NetworkX` road graph (`shortest_path` via Dijkstra), caches `.graphml` & GeoJSON shapes |
| `gps_simulator.py` | Multi-rider road-following state machine (`1.5x` simulation speed, multi-order batch queue, heading interpolation, live browser GPS override support) |
| `search_engine.py` | Hybrid semantic character/token hashing + BM25 + exact-name + mealtime-intent ranker (`search_menu_items`) |
| `recommendations.py` | 28-day IST weekday-hour demand forecaster (`predict_demand`) + delivery & review personalization (`personalize_recommendations`) |
| `next_order.py` | Next-order prediction: conditional-logit (softmax) model over the menu, trained on every student's past order sequences |
| `redis_cache.py` | Async Redis client (`redis.asyncio`) with in-memory TTL/rate-limit fallback when Redis is unset |

### SQL Schema Migrations (`backend/migrations/`)
1. `001_campus_connect.sql` — Core tables (`users`, `auth_challenges`, `sessions`, `menu_items`, `riders`, `orders`, `order_items`, `payment_events`) and B-tree indexes.
2. `002_menu_prep_minutes.sql` — Dish-level `prep_minutes` column.
3. `003_canteen_confirmation.sql` — `canteen_confirmed` workflow synchronization flag.
4. `004_rider_food_received_status.sql` — `FOOD_RECEIVED` order milestone enum extension.
5. `005_dispatch_and_otp.sql` — Batching (`batch_id`, `batch_size`, `batched_with`), `ready_for_pickup`, `delivery_slot`.
6. `006_demand_history.sql` — `demand_history` table & composite time index for 28-day IST lookback.
7. `007_swiggy_parity.sql` — Menu enrichments (`description`, `allergens`, `variants_json`, `addons_json`, `rating_count`), itemized bill/tip/wallet columns on `orders`, `wallet_ledger`, `saved_addresses`, `coupons`, `order_reviews`, `order_messages`, `support_tickets`; lifts 1-active-order unique index to support up to 3 concurrent active orders.
8. `008_preorder_and_feast50.sql` — Adds `subtotal`, `is_preorder`, `preorder_slot` to `orders`, and seeds `FEAST50` (`FLAT ₹50 OFF`, `min_order = 201`) into `coupons`.

### Frontend Modules (`frontend/src/components/`)
- **`LoginGate.tsx`**: Student/Staff password sign-in, email OTP flow, email-verified registration, forgot password, and sandbox quick-fill demo accounts.
- **`StudentDashboard.tsx`**: Full Swiggy storefront — hero semantic search bar, personalized **"Recommended for you"** / **"Picked for this hour"** strip, inline **"Rate Your Recent Delivery"** quick-review widget, **"What's on your mind?"** category carousel, **"Offers for you"** coupon cards, canteen cards with ETA & ratings, Veg & Non-Veg dual slidebars (`role="switch"`), complete filter bar + **`SwiggyFiltersModal.tsx`**, expandable menu accordion with **`DishCustomizeModal.tsx`**, floating Menu jump popover, concurrent Active Orders switcher (`1..3`), desktop/mobile **`CartDrawer.tsx`** (`CartPanel` with `> ₹200` Preorder Schedule widget, coupons, tips, Wallet & payment channel selector), and Past Orders with **Invoice** (`InvoiceModal.tsx`), **Reorder**, and **★ Rate Delivery**.
- **`OrderTrackerModal.tsx`**: 9-step order progress pipeline, live OTP display, Razorpay/Direct UPI/Sandbox checkout trigger, switch-to-COD button, Student-Rider live chat and in-app voice call, post-delivery rating & review submission (food stars, rider stars, experience tags, comment), invoice/support/reorder actions, and live **`Campus3DMap.tsx`** (`LazyCampus3DMap.tsx`).
- **`CanteenDashboard.tsx`**: Partner portal scoped strictly to the signed-in canteen (`MC`, `IT`, or `MBA`) — KPI revenue cards, live order kitchen queue, UTR verification modal/buttons, `Preorder` & `JIT Hold` badges, Mark Ready & Handover buttons, and a complete editable menu manager (create, edit price/category/veg/prep/description, toggle stock, bulk toggle, delete).
- **`RiderDashboard.tsx`**: Campus rider console showing assigned/batched orders (`BATCHED (2 orders)` pills), Accept Pickup, Arrived at Hostel, 4-digit OTP delivery verification, masked student chat, browser GPS toggle, and **Simulate Rider Drop / Breakdown**.
- **`AdminDashboard.tsx`**: Fleet Utilization gauge + Peak Surge toggle/simulator, Bipartite Matching controls (**Auto-Assign Optimal Riders** + Manual Override), **Dispatch Cost Matrix & Decision Inspector**, collapsible **Live Dispatch Event Log**, Campus `3D Map`, Dynamic User Scaling (`1,200`–`9,000+`), Support Ticket resolution + auto wallet refund, and Revenue analytics.

---

## 3. Core Algorithms & Engineering Systems

### A. Swiggy-Inspired Load Balancing & Dispatch (`backend/load_balancer.py`)
1. **2D Campus Spatial Model (`CAMPUS_COORDS_XY`)**: Maps the 3 canteens (`Main Canteen (65, -22)`, `IT Canteen (-87, 100)`, `MBA Canteen (175, -100)`), drop-off gates, and 5 riders (`RIDER-01`..`RIDER-05`) into a Euclidean campus meter plane calibrated to `180 m/min` ($\approx 10.8\text{ km/h}$), dynamically relocating riders to the drop-off coordinate on delivery completion.
2. **Delivery Time Equation & JIT Hold (`compute_jit_status`)**:
   $$T_{\text{delivery}} = \max(T_{\text{assign\_delay}} + T_{\text{first\_mile}},\; T_{\text{prep}}) + T_{\text{last\_mile}}$$
   $$T_{\text{jit\_hold}} = \max(0,\; T_{\text{remaining\_prep}} - \min_{r} T_{\text{first\_mile}}(r, c))$$
   Prevents locking riders to counters while food still has long prep remaining. **Scheduled Preorders (`is_preorder = True`)** enter a specialized `Preorder Hold · <slot>` state until the canteen explicitly clicks **Mark Ready** or the scheduled slot opens.
3. **VRP-Lite Peak-Hour Batching (`can_batch_orders`, `group_compatible_batches`)**: Pairs up to `MAX_BATCH_CAPACITY = 2` orders onto one rider when they share the **same canteen**, drop-off distance $\le 220\text{ m}$, and ready-time delta $\le 180\text{ s}$.
4. **Weighted Cost & Exact Min-Cost Bipartite Matching (`solve_min_cost_bipartite_matching`)**:
   $$\text{Cost}(r, u) = 1.5 \cdot T_{\text{first\_mile}} + 4.0 \cdot \text{ActiveLoad}(r) + 2.0 \cdot \text{CompletedToday}(r) - 0.8 \cdot \text{OrderWait}(u) - B_{\text{batch}}(u)$$
   Solved globally via branch-and-bound DFS maximizing dispatched units and minimizing total fleet cost + fatigue imbalance, surfacing the full Cost Matrix in Admin Ops.
5. **Utilization-Based Load Shedding (`compute_fleet_utilization`)**: Computes `activeOrders / (5 * 2)`. At $\ge 75\%$, activates Peak-Hour Surge banners and guides checkout into time-boxed delivery slots (`SLOT_NOW`, `SLOT_20_30`, `SLOT_30_40`).
6. **Event Stream & SAGA Fault Recovery (`DispatchTracker`, `simulate_rider_drop`)**: Records an in-memory event ring buffer (`OrderCreated`, `PrepStarted`, `JITHold`, `BipartiteMatched`, `RiderAssigned`, `RiderCancelled`, `CompensatingReassign`, `Delivered`). Dropping a rider marks them offline, resets affected orders cleanly to `PREPARING` (`ready_for_pickup=True`, preserving `PAID` status and OTP), and re-runs bipartite matching automatically across healthy riders.

---

### B. Hybrid Semantic + BM25 Dish Search (`backend/search_engine.py`)
Queries on `GET /api/search?q=<query>` combine four complementary ranking signals:
- **Dish Document Enrichment (`menu_search_document`, `DISH_PROFILES`, `SYNONYM_EXPANSIONS`)**: Augments each menu item with culinary descriptions, spice/temperature traits, dietary tags (`vegetarian` vs `non vegetarian`), and synonym clusters (e.g., *thirsty -> cold juice beverage*, *breakfast -> dosa tiffin south*, *protein -> paneer egg chicken*).
- **Vector Cosine Similarity (`55%` weight)**: Deterministic 256-dimensional L2-normalized embedding built from Blake2b-hashed word tokens (weight `2.0`) and character trigrams (weight `1.0`). Zero external LLM calls required; executes purely on CPU in sub-millisecond time.
- **Okapi BM25 Lexical Relevance (`25%` weight)**: Normalized IDF-weighted term frequency over tokenized documents ($k_1 = 1.5, b = 0.75$).
- **Exact Name Match (`10%` weight)** + **Mealtime / Dietary Intent Bonus (`10%` weight)** via `infer_meal_category` (`breakfast`/`lunch`/`dinner` $\to$ `Meals`; `thirsty`/`juice`/`drink` $\to$ `Drinks`; `snack`/`teatime` $\to$ `Snacks`; `wrap`/`roll` $\to$ `Rolls`).
- Results are cached in Redis (`search:v1:<sha256>`, TTL `60s`) and further filtered client-side by the active Veg/Non-Veg slidebar & Swiggy filter state.

---

### C. Personalized Review-Driven Recommendations + 28-Day IST Demand Forecast (`backend/recommendations.py`, `backend/store.py`)
Powering the main-page **"Recommended for you"** / **"Picked for this hour"** strip (`GET /api/recommendations`):

1. **28-Day IST Weekday-Hour Seasonal Forecast (`predict_demand`)**:
   Buckets campus order history (or deterministic synthetic history when DB is empty) in `Asia/Kolkata` (`IST`) across the trailing `28` days:
   $$\text{Score}_{\text{forecast}}(i) = \frac{1}{28} \sum_{h \in \text{History}(i)} q_h \cdot w_{\text{recency}}(h) \cdot w_{\text{slot}}(h)$$
   where:
   - $w_{\text{recency}} = 1.5$ if age $\le 7$ days else $1.0$.
   - $w_{\text{slot}} = 2.5$ (exact weekday + IST hour), $1.4$ (same weekday), $1.2$ (same hour), else $1.0$.
   - Assigns confidence tiers: `high` ($\ge 3$ matching slots and $\ge 8$ samples), `medium` ($\ge 4$ samples), or `early`.

2. **Past Delivery & Review Personalization (`store_student_delivery_signals`, `personalize_recommendations`)**:
   Combines the student's `DELIVERED` order history and `order_reviews` (`food_rating` `1..5`):
   - **High-Rated Past Dish (`food_rating >= 4`):** Boosts forecast score by `1.45 + 0.15 * (rating - 4.0)` and attaches a green reason badge (`"Because you rated it ★5"`).
   - **Disliked Past Dish (`food_rating <= 2.5`):** Applies a `0.25x` suppression penalty so poorly rated dishes drop out of top recommendations.
   - **Repeated Delivered Dish (no negative rating):** Boosts by `1.25 + min(0.25, 0.08 * count)` (`"Ordered in 1 past delivery"` / `"Favorite · N past deliveries"`).
   - **Category / Canteen Affinity Match:** Items in a category or canteen where the student's average past review is $\ge 4.0$ receive a `1.18x` discovery boost (`"Matches your ★4+ Meals picks"`).
   - **Real-Time Cache Invalidation:** Delivery completion (`verify_otp`) and review submission (`POST /api/orders/{order_id}/review`) immediately flush `recommendations:<student>` from Redis so the main storefront updates right away.

---

### C2. Next-Order Prediction (`backend/next_order.py`, `GET /api/predictions/next-order`)
Powers **"Your likely next order"**, which appears once a student has `2` delivered orders.
- **Model:** softmax over the menu on eight features per dish: the student's repeat rate, last order, own "after X comes Y" habit, time-of-day habit, category and canteen taste, plus campus-wide popularity at this hour and campus-wide order sequences.
- **Training:** one shared weight vector is fitted on all delivered orders of the last 180 days (newest 3,000), walking them in time order so no example sees the future. A Gaussian prior supplies sensible weights while data is scarce. Retrained at most every 10 minutes.
- **Why not an LSTM:** two or three orders per student are far too few to train one. This model is personal from the second order and needs only NumPy.
- **Output:** up to three dishes currently on sale with a probability and reason; dishes the student rated `<= 2.5` are suppressed. The result is blended with campus demand by `n / (n + 2)`, so confidence grows with the student's order count `n`.

### C3. In-App Voice Calls (`VoiceCall.tsx`, `relay_call_signal`)
Audio flows browser to browser over WebRTC. `/ws/live` only relays call set-up messages, and only between the student and the assigned rider of an active order. Live sockets are held in process memory, so both people must be connected to the same backend instance.

---

### D. Veg / Non-Veg Slidebars & Full Swiggy Filters (`StudentDashboard.tsx`, `SwiggyFiltersModal.tsx`, `GET /api/menu`)
- **Dual Diet Slidebars (`role="switch"`):** Independent toggle switches for **Veg** (emerald `#1ba672` switch + green dot badge) and **Non-Veg** (crimson `#e43b4f` switch + red triangle badge), mutually resetting when switched or returning to `all` when toggled off. Applied consistently across canteen dishes, cross-canteen semantic search results, and personalized recommendations.
- **Complete Swiggy Filter Suite:**
  - Server-side query filters on `GET /api/menu`: `canteen`, `vegetarian`, `category`, `max_price`, `min_rating`, `max_prep`, `sort_by` (`price_asc`, `price_desc`, `rating_desc`, `prep_asc`).
  - Client-side quick filter bar + Swiggy two-column **`SwiggyFiltersModal`**: Sort By (`Relevance`, `Rating High→Low`, `Delivery Speed`, `Cost Low→High`, `Cost High→Low`), Diet (`All`, `Pure Veg`, `Non-Veg`), Ratings (`4.0+`, `4.5+`), Prep Speed (`<= 3m`, `<= 5m`), Price Brackets (`< ₹60`, `₹60–₹100`, `> ₹90`), and **Bestsellers Only** (`rating >= 4.6`).

---

### E. Swiggy Parity Billing, Offers (`FEAST50`) & Scheduled Preorder (`> ₹200`) (`parity.py`, `offers.py`, `CartDrawer.tsx`)
1. **Itemized Swiggy Billing (`calculate_order_bill`):**
   - `packaging_fee`: ₹5 per order.
   - `delivery_fee`: ₹25 standard; ₹0 when **Campus One** membership is active with `subtotal >= ₹99` OR when `CAMPUSFREE` is applied.
   - `gst_amount`: `round(subtotal * 0.05)` (5% restaurant GST).
   - `discount_amount`: Evaluates active coupons (`WELCOME50` 50% up to ₹40 min ₹60; `CAMPUSFREE` free delivery min ₹45; `AMRITA20` ₹20 off min ₹80; `LATEEXAM15` 15% off up to ₹35 min ₹50; **`FEAST50` Flat ₹50 OFF strictly above ₹200 / `min_order = 201`**).
   - `wallet_used` & `to_pay`: Atomic debit from Campus Wallet (`wallet_ledger`), supporting full Wallet checkout or split Wallet + UPI/Card/NetBanking/COD checkout.
2. **Preorder Schedule (`is_preorder`, `preorder_slot`):**
   - Strictly gated by `subtotal > 200` (`PREORDER_MIN_SUBTOTAL = 200`, HTTP `422` server enforcement if `<= 200`).
   - UI renders a progress meter in `CartDrawer` showing exact rupees left to unlock preorder; once `> ₹200`, unlocks checkbox + 4 campus break windows (`12:30 PM – 1:00 PM`, `4:15 PM – 4:45 PM`, `7:30 PM – 8:00 PM`, `9:00 PM – 9:30 PM`).
   - On payment/COD confirmation, `_dispatch_paid_order` keeps preorders in `Preorder Hold · <slot>` until the canteen marks **Ready for Pickup**.
3. **Auto-Refund & Multi-Order Caps:** Up to `3` concurrent active orders per student; cancelling an order before handover automatically credits paid grand totals / used wallet amounts back into `wallet_ledger` (`CREDITED_TO_WALLET`).

---

### F. Live 3D Campus Map, Payments, Post-Delivery Reviews & Partner Hub
- **OpenStreetMap Road Routing & 3D Visualization (`campus_map.py`, `gps_simulator.py`, `Campus3DMap.tsx`):** Computes Dijkstra shortest paths along real Ettimadai campus roads, renders extruded 3D campus buildings via MapLibre GL, snaps live rider markers to road segments (`@turf/turf`), and projects real-time pickup/drop-off ETAs over `/ws/live`.
- **Multi-Mode Payment Safety (`payments.py`):** Supports Razorpay Checkout (HMAC-SHA256 verified), Direct UPI Deep Link + QR with 12-digit UTR duplicate prevention (`db_utr_exists`) and canteen verification (`PENDING_VERIFICATION` $\to$ `PAID`), Sandbox simulation, Campus Wallet, and Cash on Delivery (marked `PAID` upon 4-digit OTP delivery confirmation).
- **Post-Delivery Rating & Review Loop (`OrderTrackerModal.tsx`, `StudentDashboard.tsx`, `order_reviews`):** Students rate both `food_rating` (`1..5`) and `rider_rating` (`1..5`), add experience tags (`Hot & Fresh`, `Fast Delivery`, `Value for Money`, `Well Packed`) and comments—directly updating canteen item weighted ratings (`menu_items.rating` + `rating_count`) AND future **Recommended for you** rankings.
- **Editable Canteen Partner Hub (`CanteenDashboard.tsx`):** Each canteen (`MC`, `IT`, `MBA`) manages its own catalog, stock toggles, pricing, dietary type, and prep estimates with full DB + WebSocket broadcast synchronization and Redis cache invalidation.

---

## 4. Verification & Test Suites

All core algorithms and workflows are covered by automated Python unit tests in `backend/` (`test_*.py`):

| Test Suite | Coverage |
| :--- | :--- |
| `test_campus_map.py` | 513-node connected OSM road graph routing, variable simulation speed, live GPS snapping |
| `test_canteen_menu.py` | Outlet-scoped permissions (`MC`/`IT`/`MBA`), menu CRUD, bulk toggles, Veg/Non-Veg & Swiggy filter queries |
| `test_load_balancer.py` | Spatial matrix, JIT hold prevention, bipartite batching & fatigue fairness, peak-hour load shedding, SAGA drop recovery |
| `test_payments.py` | UPI URI generation, Razorpay HMAC signatures, 12-digit UTR safety & rejection, idempotent confirmation, student auth/registration, multi-order cap |
| `test_swiggy_parity.py` | Variants/add-ons pricing, coupon previews, Campus One, Wallet top-ups & cancellation auto-refunds, COD lifecycle, masked chat, reviews, support tickets |
| `test_offers_and_preorder.py` | Offers catalog, `FEAST50` (`> ₹200`) validation, strict `subtotal <= 200` preorder rejection (`422`), `Preorder Hold` dispatch |
| `test_reviews_and_recommendations.py` | Post-delivery star reviews updating `order["review"]` and personalized **Recommended for you** rankings (`★5` boost vs `★1` suppression) |
| `test_student_auth.py` | Required student passwords, campus-only sign-up (M.Tech and research scholars), forgot password, code limits, email headers |
| `test_calls_and_next_order.py` | Call signalling permissions and offline handling, next-order prediction quality and endpoint |
| `test_unified_features.py` | Hybrid BM25 + semantic intent search, 28-day IST demand weighting, session logout revocation, rate limiting |

Run the entire backend test suite and frontend production type-check + build:

```powershell
python -m unittest discover -s backend -p "test_*.py" -v
npm --prefix frontend run build
```
