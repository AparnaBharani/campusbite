# Swiggy Campus Connect — Amrita Ettimadai

**Swiggy Campus Connect** is a full-stack campus food ordering, dispatch optimization, and live 3D delivery tracking platform tailored for **Amrita Vishwa Vidyapeetham (Ettimadai Campus)**.

**Live Production Deployment:** <https://campus-connect-silk-alpha.vercel.app>  
**Complete System & Algorithm Reference:** [PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md)  
**Load-Balancing Deep Dive & Math Proofs:** [LOAD_BALANCING_ARCHITECTURE.md](LOAD_BALANCING_ARCHITECTURE.md)

---

## Key Capabilities

- **Multi-Role Platform:** Server-enforced workspaces for **Students**, **Canteen Partners** (`Main Canteen / MC`, `IT Canteen / IT`, **`MBA Canteen / MBA` — 100% Pure Veg**), **Campus Riders** (`RIDER-01` .. `RIDER-05`, daily cap **15 orders/day**, weekly **100+** & monthly **300+** badges), and **Admin Operations**, all with an integrated **order calendar** across all 4 portals.
- **Swiggy Marketplace Parity:**
  - **Veg & Non-Veg Slidebars + Full Swiggy Filters:** Toggle `Veg` and `Non-Veg` slidebars independently, sort by relevance/rating/speed/cost, and filter by `Ratings 4.0+/4.5+`, `Fast Prep (≤3m / ≤5m)`, price brackets, and bestsellers (`GET /api/menu` + `SwiggyFiltersModal`).
  - **Offers, Coupons & Scheduled Preorders (`> ₹200`):** Interactive campus deals (`WELCOME50`, `CAMPUSFREE`, `AMRITA20`, `LATEEXAM15`, and **`FEAST50` Flat ₹50 OFF**), Campus One free-delivery pass, itemized Swiggy GST/packaging billing, and **Preorder Scheduling strictly for baskets above ₹200** with automatic `Preorder Hold · <slot>` dispatch staging.
  - **Customizations, Multi-Order & Campus Wallet:** Portion variants, paid add-ons, concurrent active orders (up to 3), Wallet top-ups, automatic cancellation refunds (`CREDITED_TO_WALLET`), PDF-ready Tax Invoices, masked Student–Rider live chat, and Help/Support tickets.
  - **Post-Delivery Ratings & Personalized Recommendations:** Rate food and delivery partners (`1★–5★` + tags/comments) directly from the storefront or Order Tracker; past deliveries and reviews immediately re-rank **"Recommended for you"** alongside a **28-day IST weekday-hour demand forecast**.
- **Hybrid Semantic Dish Search:** CPU-based character/word hash embeddings combined with Okapi BM25, exact dish matching, and mealtime-intent detection (`GET /api/search`).
- **Swiggy-Inspired Dispatch Engine:** Spatial metric grid, Just-in-Time (JIT) hold calculation, VRP-lite 2-order batching, exact Branch-and-Bound Minimum-Cost Bipartite Matching, `≥ 75%` fleet utilization load shedding, and SAGA-style rider breakdown recovery.
- **Student Accounts:** B.Tech, M.Tech and research scholars register with campus mail (`@cb.students.amrita.edu`, `@cb.amrita.edu`, `@am.students.amrita.edu`, `@bl.students.amrita.edu`, `@ch.students.amrita.edu`, `@kh.students.amrita.edu`, `@students.amrita.edu`), a password, and an emailed 6-digit code (**2 orders/day limit per student**). Forgot password sends a reset code to the same mailbox and signs out older sessions. Staff/riders can sign in by code (`MC`/`IT`/`MBA`, `RIDER-01`..`RIDER-05`, or rider first name) and set a password from the dashboard banner.
- **In-App Voice Calls:** Student and rider call each other in the browser over WebRTC (with Redis pub/sub signaling across workers and listen-only fallback when no mic is attached); no phone numbers are shared. Both must be signed in, and the site must run on HTTPS or localhost. Set `TURN_*` if campus Wi-Fi blocks direct connections.
- **Next-Order Prediction:** From the second delivered order, a lightweight model trained on campus order history predicts the student's next dish (`backend/next_order.py`).
- **3D Campus Map & Multi-Mode Checkout:** Road-snapped scooty routing across `513` OpenStreetMap nodes with MapLibre 3D buildings, single-rider focused live tracking, plus Razorpay, Direct UPI (12-digit UTR verification), Campus Wallet, Sandbox UPI, and Cash on Delivery (COD) confirmed via 4-digit OTP.
- **Scalable Persistence & Caching:** Connection-pooled PostgreSQL (`psycopg_pool`, advisory-locked SQL migrations `001`–`010`), Redis (`redis.asyncio`) caching, rate limiting & WebRTC call pub/sub, and dynamic student scaling (`1,200` to `9,000+` users), with zero-config in-memory fallback for local testing.

---

## Tech Stack

| Layer | Technology |
| :--- | :--- |
| **Frontend** | React 19, TypeScript, Vite, Tailwind CSS, MapLibre GL, Turf.js |
| **Backend API** | FastAPI, Python 3.10+, WebSockets (`/ws/live`), NetworkX, Shapely |
| **Database & Cache** | PostgreSQL (`psycopg` + `psycopg_pool`, migrations `001`–`010`), Redis (`redis.asyncio`) |
| **Deployment** | Vercel Services (`vercel.json` routing `/api/*` & `/ws/*` to FastAPI, `/` to Vite) |

---

## Quick Start (Local Development)

### Prerequisites
- Python 3.10+ (`pip install -r backend/requirements.txt`)
- Node.js 20+ (`npm --prefix frontend install`)
- Optional: PostgreSQL (`DATABASE_URL` in `backend/.env`) and Redis (`REDIS_URL`). Without them, the backend automatically starts with its complete in-memory store.

### First-Time Setup
```powershell
python backend/setup_local.py db      # private PostgreSQL database for this project (port 15433)
python backend/setup_local.py staff   # generate staff passwords, saved to backend/.env.staff-passwords
python backend/setup_local.py email   # Brevo SMTP key (send-only) for sign-up and reset codes, with a test email
```
`start.bat` starts this database again after a reboot. If you start the servers by hand, run `python backend/setup_local.py db` first.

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
> Staff accounts have no password until you run `setup_local.py staff`. Configure `DATABASE_URL` / `REDIS_URL` / `SESSION_SECRET` / `RAZORPAY_*` before production use.

| Role | Credential | Notes |
| :--- | :--- | :--- |
| **Student** | Sign up with campus mail (`@cb.students.amrita.edu`, `@cb.amrita.edu`, etc.) | Needs SMTP (Gmail/Outlook/Brevo) or local Mailpit (`:8025`). Local demo without email: set `DEMO_STUDENT_PASSWORD` and use `CB.SC.U4AIE24220` (**max 2 orders/day**) |
| **Main Canteen (`MC`)** | `MC` | Manages Main Canteen orders, UTRs & menu |
| **IT Canteen (`IT`)** | `IT` | Manages IT Canteen orders, UTRs & menu |
| **MBA Canteen (`MBA`)** | `MBA` | Manages MBA Canteen (**100% Pure Veg**) orders, UTRs & menu |
| **Campus Riders** | `RIDER-01` .. `RIDER-05` (or rider first name) | Active 5-rider fleet; **15 orders/day cap**, weekly **100+** & monthly **300+** badges |
| **Admin Ops** | `Admin1` | Fleet dispatch, Cost Matrix, user scaling & support tickets |

---

## Running Tests & Builds

```powershell
# Backend unit test suite (covering maps, dispatch, billing, offers/preorder, reviews, search & security)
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
