# TerraTrack

TerraTrack is a cloud-first road anomaly detection platform for Arduino UNO R4 devices using an MPU6050 and a SIM7600G-H cellular modem. The repository includes a FastAPI backend with PostgreSQL/PostGIS, a versioned WebSocket real-time pipeline, a React/TypeScript control-room dashboard, a multi-device simulator, and Arduino firmware.

## Architecture

- **Backend (`backend/terratrack/`)**: FastAPI + async SQLAlchemy/GeoAlchemy2 (PostgreSQL/PostGIS only), Argon2id device keys, admin JWT auth, spatial clustering, ReportLab PDF / CSV export with local (`var/reports`) or S3-compatible storage, APScheduler, and a non-blocking bounded-queue WebSocket fanout manager.
- **Real-time protocol (`docs/REALTIME.md`)**: Single shared authenticated WebSocket (`/api/v1/live/ws`) using versioned `v1` envelopes (`system.hello` snapshot, `event.processed`, `cluster.created`/`cluster.updated`, `device.updated`/`device.heartbeat`, `report.status`, `analytics.updated`, `settings.updated`), exponential backoff with jitter, 25s ping/pong heartbeat, 12s offline REST polling fallback, and `GET /api/v1/live/sync` reconnect catch-up.
- **Dashboard (`frontend/`)**: React 18 + TypeScript + TanStack Query + Leaflet + Recharts with a dark control-room default theme and persisted light theme toggle, collapsible sidebar / mobile bottom navigation (down to 360 px), virtualized live events table, clustered & heatmap map with live event pulses, and real-time sync across every page and browser tab.
- **Simulator (`simulator/run.py`)**: Multi-device traffic generator marking simulated records with `is_simulated=true`.

## Running Locally (Windows PowerShell)

### Prerequisites

- **Python 3.12+**
- **Node.js 22+ & npm** (if PowerShell blocks `npm.ps1`, use `npm.cmd` or run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`)
- **PostgreSQL 16 + PostGIS** (either via Docker Desktop `docker compose up db`, or a dedicated dev PostgreSQL/PostGIS database via `DATABASE_URL`)

### 1. Environment Configuration

Copy `.env.example` to `.env` (never commit `.env`):

```powershell
Copy-Item .env.example .env
```

Key environment variables:

| Variable | Default / Example | Purpose |
|---|---|---|
| `DATABASE_URL` | `postgresql+asyncpg://user:pass@host:5432/terratrack` | Async PostgreSQL/PostGIS connection string |
| `DATABASE_SYNC_URL` | `postgresql+psycopg://user:pass@host:5432/terratrack` | Sync URL for Alembic migrations |
| `JWT_SECRET` | Random 32+ char string | HS256 signing key for admin JWTs |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | — | Initial administrator login seeded at startup |
| `DEVICE_REGISTRATION_TOKEN` | Random token | Protects `POST /api/v1/devices/register` |
| `CORS_ORIGINS` | `http://localhost:5173` | Allowed dashboard origins |
| `REPORT_STORAGE_BACKEND` | `local` | Use `local` for local dev without S3 |
| `REPORT_STORAGE_PATH` | `var/reports` | Local report directory when backend is `local` |
| `SIMULATION_MODE_ENABLED` | `false` (`true` for dev) | Allows `is_simulated=true` registration and queries |
| `VITE_API_BASE_URL` | `""` (proxied in Vite dev) | Optional frontend API origin override at build time |

### 2. Backend Setup & Migrations

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e ".[test]"

# Confirm DATABASE_URL points to a dedicated dev database first:
.\.venv\Scripts\alembic.exe upgrade head

# Start FastAPI backend
$env:PYTHONPATH = "backend"
.\.venv\Scripts\uvicorn.exe terratrack.main:app --reload --port 8000
```

### 3. Frontend Setup

```powershell
cd frontend
npm.cmd install
npm.cmd run dev
```

Open `http://localhost:5173` (Vite proxies `/api`, `/health`, and `/ready` to `http://localhost:8000`).

### 4. Multi-Device Simulator

With `SIMULATION_MODE_ENABLED=true`:

```powershell
.\.venv\Scripts\python.exe simulator/run.py --api http://localhost:8000 --registration-token <your-token> --devices 4 --events 40
```

## Testing & Verification

```powershell
# Backend lint + tests
.\.venv\Scripts\python.exe -m ruff check backend tests simulator
.\.venv\Scripts\python.exe -m pytest -v

# Frontend tests + typecheck + production build
npm.cmd --prefix frontend run test
npm.cmd --prefix frontend run build
```

## Documentation

- [`docs/API.md`](docs/API.md) — Device and dashboard HTTP routes
- [`docs/REALTIME.md`](docs/REALTIME.md) — WebSocket `v1` message schema, sync architecture, and multi-instance scaling notes
- [`docs/OPERATIONS.md`](docs/OPERATIONS.md) — Enrollment and verification checklist
- [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) — Render deployment guide
- [`docs/HARDWARE.md`](docs/HARDWARE.md) — Arduino UNO R4 + MPU6050 + SIM7600G-H wiring & setup
