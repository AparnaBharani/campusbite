# Swiggy-Inspired Campus Load-Balancing & Dispatch Architecture

**System:** Campus Connect — Amrita Vishwa Vidyapeetham (Ettimadai Campus)  
**Topology:** 3 Canteens (`Main Canteen / MC`, `IT Canteen / IT`, `MBA Canteen / MBA`) · 5 Fixed Campus Riders (`RIDER-01` to `RIDER-05`) · 11 Campus Hostel Gates & Academic Landmarks · 1,200–9,000 Scalable Student Pool

---

## 1. Executive Overview: Why Naive Dispatch Fails on a Residential Campus

On a compact university campus like Amrita Ettimadai with 3 dispersed food counters (`Main Canteen`, `IT Canteen`, `MBA Canteen`), 5 active scooty/cycle riders, and sharp mealtime demand spikes between lecture slots, classical single-heuristic dispatch breaks down rapidly:

1. **Why Naive Round Robin Fails:**  
   Round Robin rotates sequentially (`RIDER-01 -> RIDER-02 -> ... -> RIDER-05`) without considering physical coordinates, kitchen state, or active queue depth. A rider standing outside `MBA Canteen` can be skipped in favor of a rider returning from `Vasishta Gate` (more than 480 m away), inflating deadhead *first-mile* travel time and creating lopsided fleet congestion.

2. **Why Greedy Nearest-Rider Fails:**  
   Assigning every incoming order solely to whichever rider has the smallest Euclidean distance creates three compounding failures:
   - **Rider Starvation vs. Burnout:** Central riders (e.g., `RIDER-01` near `AB1` / `Main Canteen`) repeatedly win greedy tie-breaks while outer-zone riders remain idle, accumulating uneven daily fatigue.
   - **Premature Rider Lock (Kitchen Blocking):** Assigning the nearest rider while kitchen food still needs 6–7 minutes of prep forces the rider to wait idle at the counter for zero productive throughput.
   - **Serial Deadlock During Peak Bursts:** Greedy single-order assignment burns 1 rider per order even when 2 orders originate from the same canteen for adjacent hostel gates, saturating all 5 riders unnecessarily.

### The Campus Connect Multi-Layered Dispatch Philosophy
Following Swiggy’s production logistics principles, the engine in `backend/load_balancer.py` and `backend/main.py` separates dispatch into six cooperating layers:
1. **2D Spatial Grid & Travel Estimator** (`CAMPUS_COORDS_XY`) — grounds every rider, canteen, and hostel gate in meters.
2. **Just-in-Time (JIT) Assignment Filter** (`compute_jit_status`) — holds riders until food is close enough to completion that travel overlaps cooking rather than sitting idle.
3. **VRP-Lite Compatibility Batching** (`can_batch_orders`, `group_compatible_batches`) — pairs up to `2` same-canteen, adjacent-gate orders in the same prep window onto one trip.
4. **Weighted Cost + Exact Min-Cost Bipartite Matching** (`compute_edge_cost`, `solve_min_cost_bipartite_matching`) — globally minimizes total weighted cost across all idle/partially loaded riders simultaneously using branch-and-bound.
5. **Utilization-Based Load Shedding** (`compute_fleet_utilization`) — monitors live fleet capacity (`activeOrders / (totalRiders * maxBatchCapacity)`) and activates peak delivery slot banners at $\ge 75\%$.
6. **Event-Driven SAGA Fault Recovery** (`DispatchTracker`, `simulate_rider_drop`) — emits structured telemetry events and runs instant compensating re-matching if any rider drops out mid-delivery.

---

## 2. Algorithm Deep-Dive (Theory, Math & Complexity)

### Module 1: Campus Spatial Model (Simulated Logistic Zone & Distance Matrix)
- **Swiggy Concept:** Hyperlocal Delivery Zone Modeling & Live Driver GPS Tracking.
- **Model & Coordinates:** Every location uses a metric 2D Cartesian frame `(x, y)` centered on Amrita Ettimadai (`10.9027°N, 76.9006°E`) defined in `CAMPUS_COORDS_XY` (derived consistently from the GeoJSON coordinates in `backend/campus_map.py`):
  - **Canteens:** `Main Canteen` (`MC`: `(65, -22)`), `IT Canteen` (`IT`: `(-87, 100)`), `MBA Canteen` (`MBA`: `(175, -100)`).
  - **Hostel Gates & Landmarks:** `Amritam Gate` `(426, -211)`, `Vasishta Gate` `(-295, -11)`, `Ganga Gate` `(-229, -89)`, `Yagnavalkya Gate` `(-175, -167)`, plus Bhavanams and Academic Blocks (`AB1`, `AB3`).
  - **Initial Fleet Positions (`RIDER_FLEET`):** `RIDER-01` (`(0, 0)`), `RIDER-02` (`(-131, 122)`), `RIDER-03` (`(164, -67)`), `RIDER-04` (`(66, 178)`), `RIDER-05` (`(-60, 55)`).
  - **Dynamic Location Update:** When a rider completes delivery in `verify_otp` -> `DispatchTracker.complete_order_for_rider`, `rider.coord` is updated to `resolve_coord(dropoff_gate)`, reflecting where the rider physically stands for the next dispatch cycle.
- **Distance & Travel Time Formulas:**
  $$d_{\text{euclid}}(A, B) = \sqrt{(x_A - x_B)^2 + (y_A - y_B)^2}, \qquad d_{\text{manh}}(A, B) = |x_A - x_B| + |y_A - y_B|$$
  $$\text{TravelMinutes}(d) = \max\!\left(0.5,\; \frac{d}{v_{\text{campus}}}\right), \quad v_{\text{campus}} = 180.0\text{ m/min } (\approx 10.8\text{ km/h})$$
  `compute_first_mile_time(rider_coord, canteen)` computes $\text{TravelMinutes}(d(\text{rider}, \text{canteen}))$, and `compute_last_mile_time(canteen, destination)` computes $\text{TravelMinutes}(d(\text{canteen}, \text{destination}))$.
- **Complexity:** Computing an individual pair distance is $\mathcal{O}(1)$ time and space. Building the full precomputed `Canteen × Gate` matrix (`build_distance_matrix`) over $C$ canteens and $G$ gates takes $\mathcal{O}(C \cdot G)$ time and space (`3 × 11 = 33` entries).

---

### Module 2: Core Delivery Time Equation & Just-in-Time (JIT) Assignment
- **Swiggy Concept:** Cooking-to-Arrival Overlap & Just-in-Time (JIT) Rider Release.
- **Equations:**
  1. **End-to-End Delivery Time Equation (`compute_delivery_time_estimate`):**
     $$T_{\text{delivery}} = \max\!\left(T_{\text{assign\_delay}} + T_{\text{first\_mile}},\; T_{\text{prep}}\right) + T_{\text{last\_mile}}$$
     Because rider travel to the counter happens *in parallel* with food preparation, faster rider assignment helps only until $T_{\text{assign\_delay}} + T_{\text{first\_mile}} \le T_{\text{prep}}$; any earlier arrival simply turns into unpaid rider wait time at the counter.
  2. **JIT Hold Formula (`compute_jit_status`):**
     $$T_{\text{jit\_hold}} = \max\!\left(0,\; T_{\text{remaining\_prep}} - \min_{r \in R_{\text{avail}}} T_{\text{first\_mile}}(r, c)\right)$$
- **Dispatch Policy:**
  - Every menu item carries a baseline `prep_minutes` (`2` min for Tea / Lime Juice up to `7` min for Fried Rice).
  - When $T_{\text{jit\_hold}} > 0.01$ min, the order stays in `PREPARING` status with a live badge `JIT Hold (Wait Xm)`, emitting a `JITHold` event instead of locking a rider.
  - Once preparation counts down within reach of the closest eligible rider—or the canteen clicks **Mark Ready** (`POST /api/orders/{order_id}/ready`, setting `ready_for_pickup = True`, $T_{\text{remaining\_prep}} = 0$)—the badge flips to `Ready for Dispatch`, and the order enters the next bipartite match batch.
- **Complexity:** $\mathcal{O}(|R|)$ per order (scanning the active riders to find $\min T_{\text{first\_mile}}$), and $\mathcal{O}(|O| \cdot |R|)$ across all active orders in `/api/dispatch/state`.

---

### Module 3: Weighted Cost Function & Exact Minimum-Cost Bipartite Matching
- **Swiggy Concept:** Multi-Objective Assignment Optimization & Minimum-Cost Bipartite Dispatch.
- **Edge Weight Formula (`compute_edge_cost`):**  
  For each candidate `(rider r, dispatch unit u)` edge (where unit `u` contains 1 single order or 2 batched orders from the same canteen):
  $$\text{Cost}(r, u) = \left(w_1 \cdot T_{\text{first\_mile}}(r, c_u)\right) + \left(w_2 \cdot \text{ActiveLoad}(r)\right) + \left(w_3 \cdot \text{CompletedToday}(r)\right) - \left(w_4 \cdot \text{OrderWait}(u)\right) - B_{\text{batch}}(u)$$
  Where default weights in `DEFAULT_WEIGHTS` (`CostWeights`) are:
  - $w_1 = 1.5$ (`w1_first_mile`) — penalizes deadhead distance to the pickup canteen.
  - $w_2 = 4.0$ (`w2_active_load`) — protects partially loaded riders unless batching makes sense.
  - $w_3 = 2.0$ (`w3_fatigue`) — balances daily workload (`completed_deliveries_today`) across all 5 riders so `RIDER-01` is not over-dispatched.
  - $w_4 = 0.8$ (`w4_wait_time`) — prioritizes aging orders to prevent starvation.
  - $B_{\text{batch}}(u) = 1.0$ if $|u| = 2$ else $0.0$ — rewards fulfilling two compatible orders in a single trip.
- **Exact Global Solver (`solve_min_cost_bipartite_matching`):**
  1. Converts dispatchable orders into assignment units (`group_compatible_batches`).
  2. Filters `eligible_riders` where `rider.available == True`, `len(active_orders) + len(unit) <= 2`, and (if already carrying 1 order) the existing order is batch-compatible (`can_batch_orders`).
  3. Runs **exact Branch-and-Bound Depth-First Search (`dfs`)** maximizing assigned dispatch units first and minimizing cumulative $\sum \text{Cost}(r, u)$ second.
  4. Returns both the winning `assignments` and every evaluated row in `cost_matrix` for transparent UI inspection in the Admin **Dispatch Cost Matrix & Decision Inspector**.
- **Time & Space Complexity:**
  - **Implemented exact Branch-and-Bound solver (small fixed fleet):** With $|R| \le 5$ riders and $U$ units, worst-case search over injective matchings is $\mathcal{O}\!\left(\frac{|R|!}{(|R|-k)!}\right)$ where $k = \min(U, |R|) \le 5$ (`5! = 120` leaf states max), executing in microseconds. Branch pruning (`if assigned_count + remaining_units < len(best_pairs): return`) trims dominated subtrees early. Space complexity is $\mathcal{O}(U \cdot |R|)$ for storing `all_matrix_rows` plus $\mathcal{O}(k)$ recursion stack depth.
  - **At scale ($N \gg 5$ riders):** Classic Hungarian / Jonker–Volgenant min-cost bipartite matching runs in $\mathcal{O}(\max(U, |R|)^3)$ time and $\mathcal{O}(\max(U, |R|)^2)$ space, or Min-Cost Max-Flow in $\mathcal{O}(V E \log V)$ for sparse spatial graphs (`< 2 km` pruning).

---

### Module 4: Peak-Hour Order Batching (VRP-Lite)
- **Swiggy Concept:** Multi-Order Clubbing / Capacitated Vehicle Routing Problem (CVRP-Lite).
- **Compatibility Rules (`can_batch_orders`):** Two distinct orders $(o_a, o_b)$ can share a rider trip (`MAX_BATCH_CAPACITY = 2`) if and only if **all 3 constraints** hold:
  1. **Same Canteen:** Canonical canteen matches (`MC`/`Main Canteen`, `IT`/`IT Canteen`, or `MBA`/`MBA Canteen`).
  2. **Adjacent Drop-Off Threshold:** Euclidean distance between their drop-off gates satisfies:
     $$d(\text{dest}_a, \text{dest}_b) \le 220.0\text{ m} \quad (\text{BATCH\_GATE\_DISTANCE\_THRESHOLD\_M})$$
     *(e.g., `Ganga Gate (-229, -89)` and `Yagnavalkya Gate (-175, -167)` are `94.9 m` apart, so they batch naturally; `Vasishta Gate` and `Ganga Gate` are `102.2 m` apart.)*
  3. **Synchronized Ready Window:** Estimated preparation completion timestamps fall within `180 s` (`BATCH_WINDOW_SECONDS = 180.0`):
     $$\left|\left(t_{\text{prep\_start},a} + \text{dur}_a\right) - \left(t_{\text{prep\_start},b} + \text{dur}_b\right)\right| \le 180\text{ s}$$
- **Batch Formation (`group_compatible_batches`):** Orders are sorted chronologically by `created_at` and greedily paired into singletons or size-2 units. Matched pairs receive `batch_id`, `batch_size = 2`, `batched_with`, and display a **`BATCHED (2 orders)`** pill in both Admin Ops and Rider dashboards. `gps_simulator.py` keeps the shared rider active on route until *every* order in `rider["order_ids"]` is released.
- **Complexity:** Sorting takes $\mathcal{O}(U \log U)$ and greedy pairwise grouping scans compatibilities in $\mathcal{O}(U^2)$ time and $\mathcal{O}(U)$ space.

---

### Module 5: Utilization-Based Load Shedding (Dynamic Peak-Hour Slots)
- **Swiggy Concept:** Traffic Shaping, Surge Throttling & Time-Boxed Delivery Windows.
- **Fleet Utilization Metric (`compute_fleet_utilization`):**
  $$\text{Utilization} = \frac{N_{\text{active\_orders}}}{N_{\text{riders}} \times \text{MAX\_BATCH\_CAPACITY}} = \frac{N_{\text{active\_orders}}}{5 \times 2} = \frac{N_{\text{active\_orders}}}{10}$$
  $$\text{Utilization\%} = \min\!\left(100.0,\; \text{round}\!\left(\text{Utilization} \times 100,\; 1\right)\right)$$
- **Threshold & Slot Behavior:**
  - When $\text{Utilization} \ge 0.75$ (`SURGE_UTILIZATION_THRESHOLD`, i.e., $\ge 8$ active orders across the 5 double-capacity riders), `peak_surge_active` switches to `True`.
  - Three delivery windows are returned to clients (`delivery_slots`):
    1. `SLOT_NOW` — *Immediate (10–20 min)* (recommended below 75%; marked *"High demand — may batch"* during surge).
    2. `SLOT_20_30` — *Next Window (20–30 min)* (auto-recommended when `peak_surge_active == True`).
    3. `SLOT_30_40` — *Off-Peak Slot (30–40 min)* (*"Guaranteed smooth prep & delivery"*).
  - Student cart checkout surfaces a live **Peak-Hour Surge Banner** + selectable slot chips (`delivery_slot` stored on `Order`), and Admin Ops displays a color-coded utilization progress bar (`>= 75%` amber/red badge).
- **Complexity:** $\mathcal{O}(|O| + |R|)$ time and $\mathcal{O}(1)$ extra space.

---

### Module 6: Event-Driven Dispatch Log & SAGA-Style Fault Recovery
- **Swiggy Concept:** Event-Sourced Dispatch State Machine & Compensating SAGA Transactions.
- **In-Memory Event Stream (`DispatchTracker.event_log`):** Records up to `200` chronological events (newest first) across the full lifecycle:
  - `OrderCreated` -> `PrepStarted` -> `JITHold` -> `BipartiteMatched` -> `RiderAssigned` -> (`RiderCancelled` -> `CompensatingReassign`) -> `Delivered`.
- **SAGA Compensating Reassignment Flow (`POST /api/orders/{order_id}/simulate-drop`):**  
  Triggered from either the **Admin Ops** panel or the **Campus Rider** panel (**"Simulate Rider Drop / Breakdown"**):
  1. `DispatchTracker.drop_rider(rider_id, reason)` marks the failing rider `available = False`, clears their `active_orders` list, returns all `affected_orders` (1 or 2 if batched!), and emits a `RiderCancelled` event.
  2. `simulator.release(dropped_rider_id)` frees the simulated map entity immediately.
  3. Each affected order is rolled back cleanly into `PREPARING` with `rider_id = None`, `rider_accepted = False`, `batch_id = None`, `ready_for_pickup = True`, keeping payment state (`PAID`) and OTP intact.
  4. `_assign_orders_with_bipartite` re-runs immediately across remaining healthy riders (`R \setminus \{r_{\text{dropped}}\}`), falling back automatically to `allow_batching = False` if remaining riders carry single-slot capacity so split batches still recover onto two separate healthy riders.
  5. Emits `CompensatingReassign` events, persists all updated orders to PostgreSQL/store, and broadcasts live state via WebSocket (`/ws/live`). Admin can later click **Restore Rider** (`POST /api/dispatch/riders/{rider_id}/restore`).
- **Complexity:** Bounded ring buffer of $\mathcal{O}(200) = \mathcal{O}(1)$ memory for logs; SAGA recovery re-runs bipartite matching for the $k \le 2$ affected orders in $\mathcal{O}(|R|! / (|R|-k)!)$ (microseconds for 4 healthy riders).

---

## 3. Codebase Implementation Map

| Module | Backend Functions & Constants (`backend/`) | API Endpoints (`backend/main.py`) | State Variables & Types | Frontend UI Components (`frontend/src/`) |
| :--- | :--- | :--- | :--- | :--- |
| **1. Campus Spatial Model** | `CAMPUS_COORDS_XY`, `CANTEEN_ALIASES`, `RIDER_FLEET`, `resolve_coord`, `calculate_distance`, `estimate_travel_minutes`, `compute_first_mile_time`, `compute_last_mile_time`, `build_distance_matrix` (`load_balancer.py`) | Exposed inside `GET /api/dispatch/state` & order route metrics (`main.py`) | `RiderRuntime.coord`, `gps_simulator.RIDER_SEEDS` (`RIDER-01`..`RIDER-05`), `CAMPUS_SPEED_M_PER_MIN = 180.0` | `AdminDashboard.tsx` (rider grid `(x, y)` coordinates & `Campus3DMap`), `DispatchRiderRuntime` in `types.ts` |
| **2. Delivery Equation & JIT** | `MENU_PREP_MINUTES`, `compute_delivery_time_estimate`, `compute_remaining_prep_minutes`, `compute_jit_status`, `_dispatch_paid_order` (`load_balancer.py`, `main.py`) | `POST /api/orders/{id}/accept`, `POST /api/orders/{id}/ready`, `GET /api/dispatch/state` | `order["prep_minutes"]`, `order["ready_for_pickup"]`, `order["jit_state"]`, `order["jit_hold_min"]`, `order["estimated_delivery_min"]`, `JitInfo` | `AdminDashboard.tsx` (`JIT Hold (Wait Xm)` / `Ready for Dispatch` badge & `Include JIT Hold orders` checkbox), `CanteenDashboard.tsx` (**Mark Ready for Pickup**) |
| **3. Cost Function & Bipartite Matching** | `CostWeights`, `DEFAULT_WEIGHTS` (`1.5, 4.0, 2.0, 0.8`), `compute_edge_cost`, `solve_min_cost_bipartite_matching`, `_assign_orders_with_bipartite`, `gps_simulator.assign_specific_rider` | `POST /api/dispatch/auto-assign`, `POST /api/dispatch/manual-assign`, `GET /api/dispatch/state` | `DispatchTracker.last_cost_matrix`, `DispatchTracker.weights`, `CostMatrixRow`, `DispatchState` | `AdminDashboard.tsx` (**Auto-Assign Optimal Riders (Bipartite Match)** button, Manual Assign dropdown, **Dispatch Cost Matrix & Decision Inspector** table) |
| **4. Peak-Hour Batching (VRP-Lite)** | `MAX_BATCH_CAPACITY = 2`, `BATCH_GATE_DISTANCE_THRESHOLD_M = 220.0`, `BATCH_WINDOW_SECONDS = 180.0`, `can_batch_orders`, `group_compatible_batches`, `gps_simulator.sync_active_orders` | Returned in `/api/dispatch/auto-assign`, `/api/dispatch/simulate-burst`, `/api/orders` | `order["batch_id"]`, `order["batch_size"]`, `order["batched_with"]`, `rider["order_ids"]`, `batch_bonus` | `AdminDashboard.tsx` & `RiderDashboard.tsx` (`BATCHED (2 orders)` purple badge) |
| **5. Load Shedding & Peak Slots** | `SURGE_UTILIZATION_THRESHOLD = 0.75`, `compute_fleet_utilization` (`load_balancer.py`), `dispatch_simulate_burst` (`main.py`) | `GET /api/dispatch/utilization`, `POST /api/dispatch/simulate-burst`, `POST /api/orders` (`delivery_slot`) | `order["delivery_slot"]`, `FleetUtilization` (`utilization_pct`, `peak_surge_active`, `delivery_slots`) | `AdminDashboard.tsx` (Fleet Utilization bar + **Spawn Peak Test Orders (+3)** button), `StudentDashboard.tsx` (Peak-Hour Surge banner + delivery slot selector) |
| **6. Event Stream & SAGA Recovery** | `DispatchTracker.emit_event`, `record_jit_if_held`, `drop_rider`, `restore_rider`, `complete_order_for_rider`, `simulate_rider_drop` (`load_balancer.py`, `main.py`) | `POST /api/orders/{id}/simulate-drop`, `POST /api/dispatch/riders/{rider_id}/restore`, `GET /api/dispatch/state` | `DispatchTracker.event_log` (cap 200), `RiderRuntime.available`, `unavailable_reason`, `DispatchEvent` | `AdminDashboard.tsx` (collapsible **Live Dispatch Event Log**, **Simulate Rider Drop / Breakdown**, **Restore Rider**), `RiderDashboard.tsx` (**Simulate Rider Drop / Breakdown**) |

---

## 4. Worked Numerical Dry Run

Consider a dispatch snapshot at timestamp $t_{\text{now}}$ where **two ready-for-dispatch orders** arrive simultaneously while **3 healthy riders** are active on campus (`CAMPUS_SPEED_M_PER_MIN = 180.0 m/min`, `DEFAULT_WEIGHTS`: $w_1 = 1.5, w_2 = 4.0, w_3 = 2.0, w_4 = 0.8$).

### Step 1: Orders & Last-Mile Geometry
| Order | Origin Canteen `(x, y)` | Drop-Off Gate `(x, y)` | Wait Time ($T_{\text{wait}}$) | Last-Mile Distance ($d_{\text{euclid}}$) | Last-Mile ETA ($\max(0.5, d/180)$) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **ORD-101** | `MBA Canteen` `(175, -100)` | `Amritam Gate` `(426, -211)` | `2.0 min` | $\sqrt{251^2 + (-111)^2} = 274.45\text{ m}$ | `1.52 min` |
| **ORD-102** | `IT Canteen` `(-87, 100)` | `Ganga Gate` `(-229, -89)` | `1.0 min` | $\sqrt{(-142)^2 + (-189)^2} = 236.40\text{ m}$ | `1.31 min` |

*Batching check (`can_batch_orders`):* Originating canteens differ (`MBA Canteen` $\ne$ `IT Canteen`), and gate distance `666.22 m > 220.0 m`. Therefore `group_compatible_batches` forms two singleton units: `[ORD-101]` and `[ORD-102]`, with `batch_bonus = 0.0`.

### Step 2: Rider States
| Rider | Name | Position `(x, y)` | Active Load (`active_orders`) | Fatigue (`completed_deliveries_today`) |
| :--- | :--- | :--- | :--- | :--- |
| **RIDER-01** | Ravi | `(0, 0)` | `0` | `3` (handled 3 earlier trips) |
| **RIDER-02** | Arjun | `(-131, 122)` | `0` | `0` (fresh rider) |
| **RIDER-03** | Karthik | `(164, -67)` | `0` | `1` |

### Step 3: Exact Cost Matrix Calculation
Recall:
$$\text{Cost}(r, u) = 1.5 \cdot T_{\text{first\_mile}} + 4.0 \cdot \text{ActiveLoad} + 2.0 \cdot \text{Fatigue} - 0.8 \cdot T_{\text{wait}} - B_{\text{batch}}$$

| Edge `(Rider, Order)` | First-Mile Distance $d(r, \text{canteen})$ | $T_{\text{first\_mile}} = \max(0.5, d/180)$ | Substitution into $\text{Cost}(r, u)$ | Total Cost |
| :--- | :--- | :--- | :--- | :--- |
| `(RIDER-01, ORD-101)` | $\sqrt{175^2 + (-100)^2} = 201.56\text{ m}$ | `1.12 min` | $1.5(1.12) + 4(0) + 2(3) - 0.8(2.0)$ | `6.08` |
| `(RIDER-02, ORD-101)` | $\sqrt{306^2 + (-222)^2} = 378.05\text{ m}$ | `2.10 min` | $1.5(2.10) + 4(0) + 2(0) - 0.8(2.0)$ | `1.55` |
| `(RIDER-03, ORD-101)` | $\sqrt{11^2 + (-33)^2} = 34.79\text{ m}$ | `0.50 min` *(min floor)* | $1.5(0.50) + 4(0) + 2(1) - 0.8(2.0)$ | **`1.15`** |
| `(RIDER-01, ORD-102)` | $\sqrt{(-87)^2 + 100^2} = 132.55\text{ m}$ | `0.74 min` | $1.5(0.74) + 4(0) + 2(3) - 0.8(1.0)$ | `6.31` |
| `(RIDER-02, ORD-102)` | $\sqrt{44^2 + (-22)^2} = 49.19\text{ m}$ | `0.50 min` *(min floor)* | $1.5(0.50) + 4(0) + 2(0) - 0.8(1.0)$ | **`-0.05`** |
| `(RIDER-03, ORD-102)` | $\sqrt{(-251)^2 + 167^2} = 301.48\text{ m}$ | `1.67 min` | $1.5(1.67) + 4(0) + 2(1) - 0.8(1.0)$ | `3.705` |

### Step 4: Exact Bipartite Matching Output
Enumerating injective `(ORD-101, ORD-102)` assignments across `(RIDER-01, RIDER-02, RIDER-03)`:
- `(RIDER-03 -> ORD-101) + (RIDER-02 -> ORD-102)`: $1.15 + (-0.05) = \mathbf{1.10}$ (**Global Minimum**)
- `(RIDER-02 -> ORD-101) + (RIDER-03 -> ORD-102)`: $1.55 + 3.705 = 5.255$
- `(RIDER-03 -> ORD-101) + (RIDER-01 -> ORD-102)`: $1.15 + 6.31 = 7.46$

**Decision:** **`RIDER-03` (Karthik)** picks up `ORD-101` (`MBA Canteen -> Amritam Gate`), **`RIDER-02` (Arjun)** picks up `ORD-102` (`IT Canteen -> Ganga Gate`), and **`RIDER-01` (Ravi)** stays rested rather than deadheading unnecessarily.

*(Batching & SAGA Extension)*: If a second `MBA Canteen` order (`ORD-103`) to `Yagnavalkya Gate` (`(-175, -167)`) arrives alongside an order to `Ganga Gate` (`(-229, -89)`), their gate distance is `94.9 m <= 220 m`, so `group_compatible_batches` fuses them with `batch_bonus = 1.0`. If the assigned rider later breaks down (`POST /api/orders/{id}/simulate-drop`), `DispatchTracker.drop_rider` emits `RiderCancelled` and `solve_min_cost_bipartite_matching` immediately reassigns both orders—splitting them with `allow_batching=False` if no single remaining rider has 2 free slots.

---

## 5. Production Scaling Path (1K–9K+ Campus Users to City Scale)

While Campus Connect uses an in-memory `DispatchTracker` paired with PostgreSQL persistence (`backend/db.py`, scaling cleanly from 1,200 to 9,000+ users), scaling to tens of thousands of concurrent riders and restaurants maps directly onto the same abstractions:

1. **Spatial Indexing via Redis GeoHash (`GEOADD` / `GEOSEARCH`):**  
   Replace full-fleet coordinate scans with city-wide S2 cells or Redis GeoHashes (precision 6–7) to retrieve only the nearest $k$ riders within a 2–3 km radius around each canteen in $\mathcal{O}(\log N + k)$ before running bipartite matching.
2. **Event Streaming & Partitioning via Apache Kafka:**  
   Promote `DispatchTracker.emit_event` onto Kafka topics (`order.lifecycle`, `dispatch.assignments`, `rider.telemetry`) **partitioned by `order_id`**. Key-based partitioning guarantees strict ordering per SAGA state machine so concurrent drop/cancel/handover events never race.
3. **ML-Driven Prep-Time Prediction (`T_prep`):**  
   Replace static `MENU_PREP_MINUTES` lookup tables with a gradient-boosted regression model (XGBoost/LightGBM) trained on kitchen backlog depth, time-of-day (`12:30 PM` lunch rush vs. `4:00 PM` snacks), item concurrency, and historical prep quantiles (p50/p80) to eliminate JIT early/late jitter.
4. **Windowed Micro-Batch Hungarian Solver ($\mathcal{O}(N^3)$):**  
   Run dispatch ticks every 15–30 seconds per city zone using Jonker–Volgenant / Hungarian min-cost bipartite matching (or OR-Tools VRP solver for multi-stop clubbing) backed by Redis distributed locks (`SET NX PX`) to enforce exactly-once rider offers.
