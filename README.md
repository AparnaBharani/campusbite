# Swiggy Campus Connect — Amrita Ettimadai

**Swiggy Campus Connect** is a full-stack campus food ordering, dispatch optimization, and live 3D delivery tracking platform tailored for **Amrita Vishwa Vidyapeetham (Ettimadai Campus)**.

**Live Production Deployment:** <https://campus-connect-silk-alpha.vercel.app>  
**Complete System & Algorithm Reference:** [PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md)  
**Load-Balancing Deep Dive & Math Proofs:** [LOAD_BALANCING_ARCHITECTURE.md](LOAD_BALANCING_ARCHITECTURE.md)

---

## Key Capabilities

- **Multi-Role Platform:** Server-enforced workspaces for **Students**, **Canteen Partners** (`Main Canteen / MC`, `IT Canteen / IT`, `MBA Canteen / MBA`), **Campus Riders** (`RIDER-01` .. `RIDER-05`), and **Admin Operations**.
- **Swiggy Marketplace Parity:**
  - **Veg & Non-Veg Slidebars + Full Swiggy Filters:** Toggle `Veg` and `Non-Veg` slidebars independently, sort by relevance/rating/speed/cost, and filter by `Ratings 4.0+/4.5+`, `Fast Prep (≤3m / ≤5m)`, price brackets, and bestsellers (`GET /api/menu` + `SwiggyFiltersModal`).
  - **Offers, Coupons & Scheduled Preorders (`> ₹200`):** Interactive campus deals (`WELCOME50`, `CAMPUSFREE`, `AMRITA20`, `LATEEXAM15`, and **`FEAST50` Flat ₹50 OFF**), Campus One free-delivery pass, itemized Swiggy GST/packaging billing, and **Preorder Scheduling strictly for baskets above ₹200** with automatic `Preorder Hold · <slot>` dispatch staging.
  - **Customizations, Multi-Order & Campus Wallet:** Portion variants, paid add-ons, concurrent active orders (up to 3), Wallet top-ups, automatic cancellation refunds (`CREDITED_TO_WALLET`), PDF-ready Tax Invoices, masked Student–Rider live chat, and Help/Support tickets.
  - **Post-Delivery Ratings & Personalized Recommendations:** Rate food and delivery partners (`1★–5★` + tags/comments) directly from the storefront or Order Tracker; past deliveries and reviews immediately re-rank **"Recommended for you"** alongside a **28-day IST weekday-hour demand forecast**.
- **Hybrid Semantic Dish Search:** CPU-based character/word hash embeddings combined with Okapi BM25, exact dish matching, and mealtime-intent detection (`GET /api/search`).
- **Swiggy-Inspired Dispatch Engine:** Spatial metric grid, Just-in-Time (JIT) hold calculation, VRP-lite 2-order batching, exact Branch-and-Bound Minimum-Cost Bipartite Matching, `≥ 75%` fleet utilization load shedding, and SAGA-style rider breakdown recovery.
- **3D Campus Map & Multi-Mode Checkout:** Road-snapped scooty routing across `513` OpenStreetMap nodes with MapLibre 3D buildings, plus Razorpay, Direct UPI (12-digit UTR verification), Campus Wallet, Sandbox UPI, and Cash on Delivery (COD) confirmed via 4-digit OTP.
- **Scalable Persistence & Caching:** Connection-pooled PostgreSQL (`psycopg_pool`, advisory-locked SQL migrations `001`–`008`), Redis (`redis.asyncio`) caching & rate limiting, and dynamic student scaling (`1,200` to `9,000+` users), with zero-config in-memory fallback for local testing.

---

## Tech Stack

| Layer | Technology |
| :--- | :--- |
| **Frontend** | React 18, TypeScript, Vite, Tailwind CSS, MapLibre GL, Turf.js |
| **Backend API** | FastAPI, Python 3.10+, WebSockets (`/ws/live`), NetworkX, Shapely |
| **Database & Cache** | PostgreSQL (`psycopg` + `psycopg_pool`, migrations `001`–`008`), Redis (`redis.asyncio`) |
| **Deployment** | Vercel Services (`vercel.json` routing `/api/*` & `/ws/*` to FastAPI, `/` to Vite) |

---

## Quick Start (Local Development)

### Prerequisites
- Python 3.10+ (`pip install -r backend/requirements.txt`)
- Node.js 20+ (`npm --prefix frontend install`)
- Optional: PostgreSQL (`DATABASE_URL` in `backend/.env`) and Redis (`REDIS_URL`). Without them, the backend automatically starts with its complete in-memory store.

### Run Locally
You can launch both servers with `start.bat` on Windows, or in two terminals:

```powershell
# Terminal 1 — FastAPI backend (port 8000)
python -m uvicorn main:app --app-dir backend --host 0.0.0.0 --port 8000 --reload

# Terminal 2 — React + Vite frontend (port 5173)
npm --prefix frontend run dev -- --host 0.0.0.0
```

Open **<http://localhost:5173>** in your browser.

### Demo Credentials (Development / Sandbox)
> Change default staff credentials and configure `DATABASE_URL` / `REDIS_URL` / `SESSION_SECRET` / `RAZORPAY_*` before production use.

| Role | Credential | Notes |
| :--- | :--- | :--- |
| **Student** | `CB.SC.U4AIE24220` | Or sign up / sign in via `@cb.students.amrita.edu` OTP |
| **Main Canteen (`MC`)** | `MC` (`PASS: MC@amrita2026` in dev) | Manages Main Canteen orders, UTRs & menu |
| **IT Canteen (`IT`)** | `IT` (`PASS: IT@amrita2026` in dev) | Manages IT Canteen orders, UTRs & menu |
| **MBA Canteen (`MBA`)** | `MBA` (`PASS: MBA@amrita2026` in dev) | Manages MBA Canteen orders, UTRs & menu |
| **Campus Riders** | `RIDER-01` .. `RIDER-05` | Assigned across Ettimadai campus zones |
| **Admin Ops** | `Admin1` | Fleet dispatch, Cost Matrix, user scaling & support tickets |

---

## Running Tests & Builds

```powershell
# Backend unit test suite (28 tests covering maps, dispatch, billing, offers/preorder, reviews, search & security)
python -m unittest discover -s backend -p "test_*.py" -v

# Frontend TypeScript check & production Vite build
npm --prefix frontend run build
```

---

## Vercel Deployment Topology

[vercel.json](vercel.json) configures Vercel Services under one origin:
- `/` $\to$ `frontend/` Vite static build (`dist/`)
- `/api/(.*)` and `/ws/(.*)` $\to$ `backend/` FastAPI ASGI entrypoint (`main:app`)

---

## Further Documentation

- [PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md) — Complete module map, database migrations (`001`–`008`), algorithms (Hybrid Search, Personalized Review Recommendations, Load Balancing, Billing/Preorder, Payments), UI architecture, and API surface.
- [LOAD_BALANCING_ARCHITECTURE.md](LOAD_BALANCING_ARCHITECTURE.md) — Formal mathematical specification, complexity analysis, and worked numerical dry run for the 6 dispatch optimization modules.
