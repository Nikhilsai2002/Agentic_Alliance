# CareGuard AI — Phased Development Plan

Source of truth: *CareGuard AI — Prototype Build Documentation* (27 Nov 2026).
This file turns that spec into ordered, testable phases. Feature status lives in
[feature_status.md](feature_status.md).

## Review notes (decisions taken while reading the spec)

| # | Observation in the spec | Decision for the build |
|---|---|---|
| 1 | Arrays such as `purposes[]`, `symptoms[]` are Postgres-only types | Store as JSON columns so the same models run on SQLite (local/tests) and Neon Postgres (prod) |
| 2 | `FOR UPDATE SKIP LOCKED` is Postgres-only | Outbox uses it on Postgres; on SQLite (single writer) it falls back to a plain select. Idempotency key still guarantees one send |
| 3 | "No `now()` outside `clock.py`" | Enforced by `tests/test_clock_guard.py` scanning `backend/app` source |
| 4 | Fixed 0.70 / 0.40 bands won't work (base rate ≈ 11%) | Percentile bands from the U07 threshold table are default; PRD cutoffs kept as `BAND_MODE=fixed` |
| 5 | 512 MB RAM on Render free | Default `EXPLAINER=path`; `/api/health` reports RSS from day one; RF ≈150 trees, depth 12, leaf 30 |
| 6 | `git` is not installed on this machine | Repo layout is git-ready (`.gitignore`, CI). Install Git before pushing to GitHub |
| 7 | Seed accounts need passwords | Read from env (`SEED_*_PASSWORD`); fall back to a documented demo password only when `DEMO_MODE=true` |
| 8 | Schema changes on Neon | Alembic migrations from Phase 1; `create_all` used only in tests |

## Phases

Each phase ends with an exit check. A phase is only "done" when its tests pass
and `feature_status.md` is updated (Definition of Done, spec §12.3).

### Phase 0 — Walking skeleton  *(spec hours 0–1)*
- Repo structure (backend / frontend / docs / .github), `.gitignore`, `.env.example`
- FastAPI app: settings, `clock.py`, DB session, JSON error model, CORS, `/api/health`
  (version, DB status, RSS memory, clock offset, last tick)
- React + Vite + TypeScript shell with design tokens and a "waking the server" panel
- CI (`ci.yml`) and backup cron (`tick.yml`)
- **Exit:** `pytest` green; `/api/health` responds locally and reports memory; frontend builds

### Phase 1 — Data model and ML training  *(hours 1–3)*
- SQLAlchemy models for PRD tables + §9.3 tables; Alembic initial migration
- `ml/train.py`: download UCI, cohort rules (§7.1), patient-grouped 70/15/15 split,
  LR baseline, RF, calibrator, metrics (ROC-AUC, PR-AUC, Brier, top-10% recall/precision),
  threshold table, reference stats, neighbour index, `metadata.json`
- **Exit:** metrics saved and reported honestly; one encounter scored from a script

### Phase 2 — Scoring, explanation, bands, U07  *(hours 3–4.5)*
- `POST /api/predictions/score/{id}`, path explainer (+ optional SHAP), driver labels,
  × baseline, percentile bands, U03 confidence badge
- `GET /api/model/threshold-table`, `PUT /api/settings/bands`, Threshold Tuner page
- **Exit:** tuner counts equal an independent recomputation (test)

### Phase 3 — Clinical workflow  *(hours 4.5–6)*
- F01 JWT cookie auth + `require_role()` + department scoping, four seeded roles
- F02 patient/encounter directory, CSV import with row-level rejects, synthetic badge
- F04 review queue (approve / reject-with-reason / modify / readiness), audit rows
- U09 Discharge Passport, U08 Clinical Brief, `seed_demo_data.py` (P1024, P1025)
- **Exit:** coordinator gets 403 on approve; P1025 NOT_FIT creates no tasks; Brief = DB

### Phase 4 — Companion core  *(hours 6–8)*
- Channel adapter protocol + `SimulatorAdapter`, outbox worker, `/api/cron/tick`
- Triage rules as data (U15), escalations + SLA ladder (U29), Time Machine (U35)
- Phone simulator UI, SLA ring, simulated-time banner
- **Exit:** simulated Worse → Chest pain ⇒ RED check-in, auto-reply, escalation, notification

### Phase 5 — Real WhatsApp + consent  *(hours 8–9)*
- `WhatsAppCloudAdapter`, signed webhook (HMAC), templates EN/HI, U13 consent & STOP,
  `wa.me` fallback adapter
- **Exit:** real round trip on Meta test number — otherwise marked *Mocked*

### Phase 6 — Operations  *(hours 9–10)*
- U25 Daily Plan with chips and capacity fill; KPI overview from live SQL
- **Exit:** chips sum to score; RED outranks no-flag (property test); NOT_FIT excluded

### Phase 7 — Integration, deploy, demo readiness  *(hours 10–12)*
- Deploy: Neon + Render + Vercel + external cron; smoke tests §13.2; release report
- README, demo script, screenshots, backup recording

### Phase 8 — Tier 2
U01, U02, U03 (full), U04, U05, U10, U11, U16, U22, U24, U26, U28, U34

### Phase 9 — Tier 3
U06, U12, U17, U18, U19, U20, U21, U23, U27, U30, U31, U32, U33, U36

## Protection order if time slips (spec §12.1)
skeleton → model & scoring → explanation → review & readiness → companion loop (U15, U29)
→ Daily Plan → everything else.
