# Campus Connect (Amrita Ettimadai) — Product Strategy, Prototype Deep-Dive & Execution Plan

**Project:** Swiggy Campus Connect — Amrita Vishwa Vidyapeetham (Ettimadai Campus)  
**Prototype Deployment:** `https://campus-connect-silk-alpha.vercel.app`  
**Stack:** React + TypeScript + Tailwind + MapLibre GL (`frontend/`) · FastAPI + PostgreSQL/Neon + WebSockets (`backend/`)

---

## 1. Campus Insight

### The Campus Environment & Student Behaviour
Residential university campuses such as **Amrita Vishwa Vidyapeetham, Ettimadai** (~9,000+ total student/campus population potential, modeled in our prototype from 1,200 seeded users dynamically scalable up to 9,000+) operate very differently from dense urban neighborhoods:

1. **Restricted External Access ("Last-Mile Hostel Wall"):** External city delivery riders are routinely stopped at outer perimeter gates (`Amritam Gate`, `Vasishta Gate`, `Ganga Gate`, `Yagnavalkya Gate`), forcing students in interior hostels (`Agasthya`, `Vasishta`, `Yagnavalkya`, `Mythreyi`, `Gargi Bhavanams`) and academic blocks (`AB1`, `AB3`) to walk 400–800 m in hot sun or rain just to collect parcels—creating high drop-off friction on external delivery orders.
2. **Sharp, Synchronized Break-Time Demand Spikes:** Unlike residential suburbs where lunch demand spreads across 11:30 AM – 2:30 PM, college demand surges simultaneously during 10–15 minute inter-lecture gaps, 12:30 PM lunch bells, and late-evening study windows.
3. **Micro-Ticket Sizes (~₹15 – ₹95 per item):** Campus favorites like `Tea (₹15)`, `Samosa (₹20)`, `Masala Dosa (₹40–₹45)`, `Veg Sandwich (₹45)`, `Paneer Roll (₹70–₹75)`, and `Veg Biryani (₹95)` cannot absorb standard ₹40–₹60 commercial city delivery fees—meaning unit economics only close through **short hyperlocal trips (~180 m/min pace)**, **high rider utilization**, and **same-canteen order batching**.

### Operational Challenges & Unmet Needs Identified
- **Unmet Student Need:** Instant digital menu visibility across campus canteens (`Main Canteen`, `IT Canteen`, `MBA Canteen`) with zero-friction UPI checkout (`Google Pay`, `PhonePe`, `Paytm`, custom `UPI ID`), live map tracking, and reliable doorstep/hostel-gate delivery for a flat micro-fee (`₹25` in the prototype).
- **Canteen Partner Pain Points:** During rush hours, campus counters suffer overcrowded physical queues, manual cash reconciliation, out-of-stock confusion (students walking up only to discover an item ran out), and no control over live prep estimates.
- **Fleet Inefficiency with Naive Dispatch:** With 3 dispersed canteens (`MC` at `(65, -22)`, `IT` at `(-87, 100)`, `MBA` at `(175, -100)`) and a tight micro-fleet of **5 active campus riders** (`RIDER-01` to `RIDER-05`), naive Round Robin or Greedy Nearest-Rider dispatch locks riders prematurely at slow kitchens, burns out central riders while leaving outer riders idle, and collapses when a single rider drops out or peak load hits >75%.

### The Business Opportunity for Swiggy
1. **Low-CAC Habit Formation ("Capture Them at 18"):** Becoming the daily food & snack habit for 1,200–9,000+ engineering/management students builds multi-year brand loyalty and natural conversion into **Swiggy Main**, **Instamart**, and **Swiggy One** upon graduation or off-campus outings.
2. **Untapped High-Frequency Intra-Campus GMV:** Monetizing daily intra-campus snacks, breakfast, and late-evening tea/coffee transactions that traditional Swiggy city logistics currently ignore.
3. **Structured Hostel-Gate Consolidation Model:** Establishing a verified campus rider shuttle framework (`RIDER-01`–`RIDER-05`) creates the exact last-mile infrastructure needed to extend into **Phase 2 Outside Restaurant Relay** (aggregating city-to-main-gate drops inside campus).

---

## 2. Proposed Solution

**Campus Connect** is a full-stack, multi-role **hyperlocal campus delivery marketplace and intelligent dispatch simulator** purpose-built around Swiggy’s real-world logistics architecture. Rather than a static mockup, the prototype runs four synchronized role consoles backed by a FastAPI optimization engine, real-time WebSockets (`/ws/live` with HTTP polling fallback), MapLibre 3D campus mapping, Redis pub/sub & caching, and PostgreSQL (migrations `001`–`010`).

### Key Implemented Innovations

#### A. Six-Layer Swiggy-Inspired Dispatch & Load-Balancing Engine (`backend/load_balancer.py`)
1. **2D Campus Spatial Model & Dynamic Rider Tracking (`CAMPUS_COORDS_XY`, `RIDER_FLEET`):** Maps all 3 canteens, 11 hostel gates/academic landmarks, and riders onto a metric coordinate grid (`180 m/min` campus pace). Completing a delivery automatically moves a rider's coordinates to the drop-off gate (`complete_order_for_rider`).
2. **Just-in-Time (JIT) Kitchen-Arrival Synchronization (`compute_jit_status`):** Implements Swiggy’s delivery time equation:
   $$T_{\text{delivery}} = \max(T_{\text{assign\_delay}} + T_{\text{first\_mile}},\; T_{\text{prep}}) + T_{\text{last\_mile}}$$
   Orders with remaining cook time exceeding the nearest rider’s arrival ETA (`jitHoldTime = max(0, remainingPrepTime - minFirstMileETA) > 0`) remain in `JIT Hold (Wait Xm)` so riders are never stranded waiting at the counter while food is still cooking.
3. **Weighted Cost Matrix & Exact Min-Cost Bipartite Matching (`compute_edge_cost`, `solve_min_cost_bipartite_matching`):** Replaces greedy assignment with an exact Branch-and-Bound solver minimizing global cost across all dispatchable orders and eligible riders simultaneously:
   $$\text{Cost}(r, u) = 1.5 \cdot T_{\text{first\_mile}} + 4.0 \cdot \text{ActiveLoad} + 2.0 \cdot \text{CompletedToday} - 0.8 \cdot \text{OrderWait} - B_{\text{batch}}$$
   Explicitly pricing `completed_deliveries_today` prevents rider fatigue/starvation across `RIDER-01`..`RIDER-05`.
4. **Peak-Hour Order Batching / VRP-Lite (`can_batch_orders`, `group_compatible_batches`):** Clubs up to `2` orders per rider when they share the same canteen, have drop-off gates within `<= 220 m` (e.g., `Ganga Gate` & `Yagnavalkya Gate` at `94.9 m`), and finish prep within `180 s` (`BATCHED (2 orders)` badge).
5. **Utilization-Based Load Shedding (`compute_fleet_utilization`):** Tracks `activeOrders / (totalRiders * 2)`. At `>= 75%` fleet utilization, triggers a live **Peak-Hour Surge** banner guiding students toward scheduled delivery windows (`Immediate`, `20–30 min`, `30–40 min`).
6. **Event-Driven Dispatch Log & SAGA Fault Recovery (`DispatchTracker`, `simulate_rider_drop`):** Streams structured lifecycle events (`OrderCreated`, `PrepStarted`, `JITHold`, `BipartiteMatched`, `RiderAssigned`, `RiderCancelled`, `CompensatingReassign`, `Delivered`). If a rider breaks down or drops an order mid-trip, clicking **Simulate Rider Drop / Breakdown** emits `RiderCancelled` and executes an automatic compensating bipartite re-match without losing payment or order state.

#### B. Full Editable Canteen Partner Hub (`CanteenDashboard.tsx`, `POST/PATCH/DELETE /api/menu`)
- Dedicated accounts for **Main Canteen (`MC`)**, **IT Canteen (`IT`)**, and **MBA Canteen (`MBA`)** with one-click switching/login in `LoginGate.tsx`.
- Live Menu Management: partners add dishes, update `₹` prices, adjust realistic `prep_minutes` (immediately reflected in JIT Hold & student ETAs), toggle Veg/Non-Veg, toggle **In Stock / Sold Out** individually or pause/resume an entire canteen kitchen (`POST /api/menu/bulk-availability`), and view live revenue, ticket size, prep-tier distribution, and popular hostel gates.

#### C. Multi-Mode UPI Checkout & Safety Guards (`backend/payments.py`, `UpiPaymentModal.tsx`)
- Supports **Razorpay UPI** (signature + payment amount/order verification), **Direct UPI QR + 12-Digit UTR Canteen Verification** (with duplicate UTR replay block via unique index `orders_unique_utr_idx`), and **Sandbox UPI** for rapid testing across `Google Pay`, `PhonePe`, `Paytm`, and custom VPAs.
- Enforces **daily order caps & safety guards**: students are capped at **2 orders/day**, riders are capped at **15 orders/day** (with weekly **100+** and monthly **300+** milestone badges), **MBA Canteen is strictly Pure Veg**, an integrated order calendar runs across all 4 portals, and every handover uses a spoken **4-digit Delivery OTP**.

#### D. 3D Campus Map, Client-Side Road Routing & Live Rider GPS (`Campus3DMap.tsx`, `campusRouting.ts`, `RiderDashboard.tsx`)
- Renders OpenStreetMap road networks and 3D campus buildings (`frontend/public/amrita_campus.geojson` + MapLibre GL) with road-snapped routes and real-time rider telemetry—supporting both live browser GPS (`navigator.geolocation.watchPosition`) and `@turf/turf` route simulation.

---

## 3. User Journey & Experience

### 1. Student Journey (`StudentDashboard.tsx`, `OrderTrackerModal.tsx`)
1. **Onboard / Sign In:** Signs in with verified campus email (`@cb.students.amrita.edu`, `@cb.amrita.edu`, etc.) or demo roll number (`CB.SC.U4AIE24220` when `DEMO_STUDENT_PASSWORD` is configured), with password + emailed 6-digit OTP verification and Forgot Password reset.
2. **Browse & Build Single-Canteen Cart:** Selects `Main Canteen`, `IT Canteen`, or `MBA Canteen`. Only live *In Stock* items appear, with price and `~Xm prep` tags reflecting the canteen partner’s latest edits.
3. **Peak-Hour Slot Awareness:** If campus fleet utilization crosses `75%`, a **Peak-Hour Surge** banner appears, offering recommended delivery slots (`Next Window 20–30 min` or `Off-Peak 30–40 min`) alongside `Immediate (10–20 min)`.
4. **Swiggy-Style UPI Payment:** Chooses `Google Pay`, `PhonePe`, `Paytm`, or `UPI ID` in the cart and pays `Item Total + ₹25 Campus Delivery`. Once paid (`PAID`), the order enters prep immediately—eliminating unpaid queue hoarding.
5. **Live Tracking & Secure Handover:** Tracks progression (`Order placed` -> `Food confirmed` -> `Payment` -> `Preparing` -> `Rider pickup` -> `Food received` -> `On the way` -> `Delivered`) on the 3D Ettimadai campus map (`Campus3DMap`) and shares their **4-digit OTP** when the rider arrives at their hostel gate.

### 2. Canteen Partner Journey (`CanteenDashboard.tsx` — MC, IT, MBA)
1. **Monitor KPIs at a Glance:** Sees *Needs Action* orders, *In Kitchen* queue, *Paid Revenue (₹)*, and *Live Menu Stock (`X/Y in stock`)*.
2. **Manage Kitchen Availability & Menu Live:** Before or during a rush, taps **Quick Stock Control** chips to mark sold-out items unavailable with one click, edits dish prices or `prep_minutes` inline (`Editable Menu` tab), adds new specials, or pauses the entire kitchen temporarily.
3. **Verify UPI & Manage Prep Flow:** For Direct UPI orders, verifies the 12-digit UTR and clicks **✓ Confirm UPI Received & Dispatch Rider**; clicks **Confirm Food Available** or **Mark Ready for Pickup** (`POST /api/orders/{id}/ready`) to clear `JIT Hold` early when food finishes ahead of schedule, then hands over (`Handover Food to Rider`) once the rider reaches the counter (`AT_CANTEEN`).
4. **Review Sales & Demand Insights:** Inspects ticket averages, prep-time tiers (`<=3m`, `4–6m`, `7+ min`), top-selling dishes, and top hostel gates (`Sales & Prep Insights` tab) to pre-cook high-demand items before break bells.

### 3. Campus Delivery Partner Journey (`RiderDashboard.tsx` — Riders 01–05)
1. **Receive Optimally Matched (or Batched) Requests:** Instead of blindly chasing distant counters, receives `RIDER_REQUESTED` assignments chosen by minimum weighted cost—showing `BATCHED (2 orders)` pills when carrying two compatible orders on the same route.
2. **Arrive, Pick Up & Broadcast Telemetry:** Accepts (`rider-accept`), rides to the canteen counter (`AT_CANTEEN`), receives food, and broadcasts live route progress via browser GPS sharing (`gps`) or route simulation (`@turf/turf`) on the MapLibre campus map.
3. **Fault Resilience:** If a flat tire, rain delay, or breakdown occurs mid-trip, clicking **Simulate Rider Drop / Breakdown** safely releases the order(s) back to the SAGA engine for instant reassignment without penalty limbo.
4. **Verify Delivery via OTP:** Prompts the student at the hostel gate for their 4-digit OTP (`POST /api/orders/{id}/verify-otp`), completing delivery and updating the rider's spatial coordinates to that gate for the next optimal match.

### 4. Admin Ops / Swiggy Operations Team (`AdminDashboard.tsx`)
1. **Fleet & Load Oversight:** Monitors live utilization (`0%–100%` bar + `>= 75%` Peak Surge alert), per-rider status cards (`batch load 0/2`, `delivered today`, live `(x, y)` coordinates), and PostgreSQL pool scaling (`Scale 1,200 / 5,000 / 9,000`).
2. **Transparent Auto-Dispatch Inspection:** Toggles **Auto-Assign Optimal Riders (Bipartite Match)** and inspects every `(Rider, Order)` edge in the **Dispatch Cost Matrix & Decision Inspector**—seeing exact First Mile, Load, Fatigue, Wait Time, Batch Bonus, and Total Cost values alongside manual override controls.
3. **Resilience Testing & SAGA Audit:** Spawns peak test bursts (`Spawn Peak Test Orders (+3)`), triggers **Simulate Rider Drop / Breakdown**, restores riders (`Restore Rider`), and audits the collapsible **Live Dispatch Event Log** (`OrderCreated`, `JITHold`, `BipartiteMatched`, `CompensatingReassign`, `Delivered`).

---

## 4. Business Impact

*(Note: Quantitative revenue/order projections below are modeled assumptions for a pilot at Amrita Ettimadai built atop the operational mechanics verified in the prototype.)*

| Impact Pillar | Operational Mechanism in Prototype | Projected Impact on Swiggy Ecosystem |
| :--- | :--- | :--- |
| **Student Adoption & Daily Frequency** | Frictionless roll-number onboarding (1.2K–9K directory), ₹25 delivery fee, GPay/PhonePe/Paytm checkout, and live 3D hostel-gate tracking. | Converts occasional off-campus weekend ordering into **3–5+ weekly micro-transactions** per active hostel student across tea breaks, snacks, and meals. |
| **Customer Experience & Retention** | JIT Hold avoids cold/early-picked food; OTP security + single-active-order validation prevent queue clutter; SAGA recovery prevents silent cancellations when a rider drops. | Eliminates gate-pickup abandonment and reduces "waiting at gate / cancelled due to rider unavailable" churn among first-year to final-year students. |
| **Rider Productivity & Cost Savings** | Exact Bipartite Matching (`w1=1.5` first mile) + VRP-Lite Batching (`<= 220m` adjacent gates, `batch_bonus = 1.0`) doubles deliveries per rider during rush windows (`5 riders × 2 batch = 10 active capacity`). | Enables sustainable unit economics even on ₹45–₹95 campus baskets by cutting deadhead meters per order and raising orders-per-rider-hour by **~35–60% (projected)** during break peaks. |
| **Fleet Fairness & Partner Retention** | Fatigue term (`w3 = 2.0 * completedDeliveriesToday`) spreads earnings evenly across Riders 01–05; JIT Hold eliminates unpaid counter wait time. | Prevents top-rider burnout and idle-time attrition, improving rider shift retention without inflating base pay guarantees. |
| **Canteen Revenue & Zero Stockouts** | Self-serve Menu Editor (`CanteenDashboard.tsx`), Direct UPI UTR verification, prep-time control, and Top Dishes/Gate Insights. | Increases canteen throughput during 15-minute breaks without counter crowding and eliminates manual cancellation penalties from sold-out items. |
| **Ecosystem Funnel into Swiggy Main** | Verified campus user base (`@cb.students.amrita.edu`, `@cb.amrita.edu`, etc.) + Phase 2 gate-relay readiness. | Builds early **Swiggy / Swiggy One** lifetime value (LTV) and unlocks Phase 2 **Outside Restaurant Last-Mile Relay** into restricted campuses. |

---

## 5. Execution Plan (Pilot to Multi-Campus Scale)

### Phase-Wise Implementation Approach

| Phase | Timeline *(Est.)* | Scope & Key Milestones |
| :--- | :--- | :--- |
| **Phase 0: Staging & DB Hardening** *(Current State + Neon Setup)* | Weeks 1–2 | - Connect cloud **Neon Postgres** `DATABASE_URL` (migrations `001`–`010`) across local + Vercel (`https://campus-connect-silk-alpha.vercel.app`).<br>- Configure production Razorpay merchant keys (`RAZORPAY_KEY_ID`, `RAZORPAY_WEBHOOK_SECRET`) or approved canteen VPAs (`MERCHANT_UPI_VPA`).<br>- Configure real SMTP (`Gmail` / `Outlook` / `Brevo`) and enforce password hashes/OTP auth for all production accounts. |
| **Phase 1: Single-Canteen & Peak-Window Pilot** *(Amrita Ettimadai)* | Weeks 3–6 | - Onboard **Main Canteen (`MC`)**, **IT Canteen (`IT`)**, and **MBA Canteen (`MBA`)** counters with tablet/browser Partner Hub.<br>- Pilot with **5 campus riders** (`RIDER-01`–`RIDER-05`, part-time student/campus-cleared runners) serving 4 primary hostel gates during lunch (12:00–2:30 PM) and evening snacks (4:00–6:30 PM).<br>- Run live JIT Hold calibration and collect actual kitchen prep durations to tune `prep_minutes`. |
| **Phase 2: Campus-Wide Expansion & Outside Restaurant Relay** | Weeks 7–12 | - Scale student onboarding from **1,200 -> 9,000+ users** across all 11 Bhavanam gates and Academic Blocks.<br>- Activate **Phase 2 Outside Relay**: Swiggy city riders drop external restaurant parcels at `Amritam Gate`, triggering an internal Campus Connect bipartite dispatch hop into hostels.<br>- Add automated Peak Surge delivery slot throttling at `>= 75%` utilization. |
| **Phase 3: Multi-Campus Playbook & Production Infra** | Months 4–6 | - Migrate `DispatchTracker` spatial lookups to **Redis GeoHash** (`GEOADD`/`GEOSEARCH`), stream SAGA events via **Apache Kafka** partitioned by `order_id` (see [LOAD_BALANCING_ARCHITECTURE.md](./LOAD_BALANCING_ARCHITECTURE.md)), replace fixed `MENU_PREP_MINUTES` with ML prep-time prediction, and scale bipartite matching to Hungarian $\mathcal{O}(N^3)$ for large campuses (VIT, SRM, IITs, NITs). |

### Estimated Pilot Cost Breakdown *(Indicative Projection for 8-Week Ettimadai Pilot)*
- **Cloud & Software Infrastructure:** **₹0 – ₹6,000 / month** (prototype runs on Vercel/Neon free tiers at **₹0/mo**; optional Vercel Pro + Neon scale tier at ₹2,500–₹6,000/mo).
- **Rider Payouts (5 Campus Riders · ~100 orders/rider · ₹12/order fee):** **₹6,000 / month** direct per-order delivery pool (`5 riders × ~100 orders × ₹12/order = 500 orders/mo`; optional ₹15,000–₹25,000/mo total if adding a small peak-hour attendance buffer, with the ₹12/order delivery fee covering variable per-drop costs — note prototype currently defaults to `₹25` and can be switched to `₹12`).
- **Campus Activation & Student Promos ("First Order Free"):** **₹6,000 – ₹15,000** (covers waiving the `₹12` delivery fee on each new student’s **First Order Free** — e.g., 500–1,200 first orders — plus hostel noticeboard/QR campaigns).
- **Total Indicative 8-Week Pilot Budget:** **~₹18,000 – ₹35,000** lean per-order model (or **~₹45,000 – ₹75,000** if including optional cloud upgrades and rider shift buffers, largely offset by `₹12/order` fee recovery on repeat orders).

### Key Dependencies
1. **University & Hostel Administration Approval:** Gate-level clearance for the 5 fixed riders and designated hostel drop-off bays (`Amritam`, `Ganga`, `Vasishta`, `Yagnavalkya`, Bhavanams).
2. **Canteen Partner Adoption:** Consistent usage of **Editable Menu / In-Stock Toggles** and **Mark Ready for Pickup** buttons so JIT Hold predictions stay accurate.
3. **Managed PostgreSQL + Real Payment Keys:** Provisioning shared cloud Postgres (`DATABASE_URL`) and Merchant Razorpay / Direct UPI settlement verification.
4. **Reliable Campus Connectivity:** Fallback HTTP polling (implemented in `App.tsx`) ensures resilience on patchy hostel Wi-Fi/4G.

### Risks & Mitigations
| Risk | Impact | Implemented / Planned Mitigation |
| :--- | :--- | :--- |
| **Cold/Soggy Food from Early Rider Lock** | Low CSAT | **JIT Dispatch Hold (`jitHoldTime`)** keeps riders free until `remainingPrepTime <= minFirstMileETA`; canteen can trigger `/ready` anytime. |
| **Rider Drop / Breakdown Mid-Rush** | Stuck orders & refunds | **SAGA Fault Recovery (`simulate_rider_drop`)** emits `RiderCancelled`, releases locked capacity, splits batches if needed (`allow_batching=False`), and auto-reassigns within milliseconds. |
| **Peak-Bell Queue Collapse** | Extreme ETAs | **VRP-Lite Batching (`MAX_BATCH_CAPACITY=2`)** + **75% Utilization Load Shedding** steers excess orders into scheduled `20–30m` / `30–40m` windows; 1-active-order-per-student limit blocks duplicate order floods. |
| **Stale Menu Availability / Cash Fraud** | Cancellations / UTR disputes | **Live Editable Menu CRUD & Bulk Pause**, strict `12-digit UTR` format & duplicate-UTR database constraint (`orders_unique_utr_idx`), and **4-digit Delivery OTP** handover verification. |
| **Serverless Cold-Start or Session Drops** | Login failures | **Stateless HMAC-SHA256 `cc1.` tokens** (`backend/auth.py`) and instant offline campus graph loading (`backend/campus_map.py`) eliminate multi-container 401s and Overpass timeouts. |

### Measurable Success Metrics (Pilot KPIs)
- **Dispatch & Fulfillment Efficiency:**
  - *Average Time-to-Assign & Counter Wait Time:* `< 2 min` idle rider wait at canteen via JIT Hold.
  - *Fleet Batch Rate during Peak Hours:* `>= 25%` of rush-hour orders successfully paired via `can_batch_orders`.
  - *SAGA Reassignment Recovery Time:* `< 5s` automated reassignment on simulated/actual rider drop with `0%` lost orders.
  - *Rider Workload Fairness (Gini / Variance):* `< 15%` variance in `completed_deliveries_today` across `RIDER-01`..`RIDER-05`.
- **Product & Marketplace Traction:**
  - *Student Activation & Retention:* `>= 25%` of seeded/target campus base placing >= 1 order in Month 1; `>= 40%` weekly repeat rate.
  - *Canteen Menu Accuracy & Fulfillment:* `< 2%` food-over cancellations after enabling live self-serve Stock Toggles (`PATCH /api/menu/{id}`).
  - *OTP & Payment Integrity:* `100%` paid-before-dispatch enforcement with `0` duplicate UTR incidents.
