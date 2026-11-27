# CareGuard AI

Readmission-prevention prototype: calibrated 30-day risk score, explained drivers, and a
consent-based WhatsApp care companion with deterministic triage and SLA escalation.

> Decision support prototype. Not a medical device. Clinicians decide. All patient data is synthetic.

- Plan: [docs/PLAN.md](docs/PLAN.md) · Status: [docs/feature_status.md](docs/feature_status.md)
- Leakage control: [docs/feature_timing.md](docs/feature_timing.md)

## Local development (Windows PowerShell)

```powershell
# Backend
cd backend
python -m venv .venv
.\.venv\Scripts\pip install -r requirements.txt
.\.venv\Scripts\python -m app.ml.train      # downloads UCI data, trains, writes app/ml/artifacts
.\.venv\Scripts\alembic upgrade head        # local SQLite by default; set DATABASE_URL for Neon
.\.venv\Scripts\uvicorn app.main:app --reload --port 8000
.\.venv\Scripts\pytest -q

# Frontend (proxies /api to :8000)
cd ..\frontend
npm install
npm run dev
```

## Layout

```
backend/app      FastAPI app (clock.py is the only source of "now")
backend/app/ml   features, training, calibration, scoring; artifacts/
backend/migrations  Alembic
frontend/        React + Vite + TypeScript
docs/            plan, status, feature timing
.github/workflows  CI and backup cron tick
```
