# Feature status

Statuses: **Implemented** (code + test + wired UI + audit), **Partial**, **Mocked**, **Not implemented**.
Updated: 27 Nov 2026 — end of Phase 1.

## Platform and phases

| Item | Status | Evidence |
|---|---|---|
| Phase 0 walking skeleton (local) | Implemented | `pytest` green; `/api/health` reports RSS, DB, clock offset; frontend builds |
| Phase 0 deployment (Render / Vercel / Neon) | Not implemented | Needs accounts; Git not installed on dev machine |
| WhatsApp `hello_world` to own phone | Not implemented | Needs Meta developer account (user action) |
| Phase 1 schema + Alembic migration | Implemented | 24 tables; `alembic upgrade head` on fresh SQLite |
| Phase 1 training pipeline | Implemented | `python -m app.ml.train`; `tests/test_ml.py` |

## Model results (held-out test split, 14,948 encounters, patient-grouped)

Offline test metrics on UCI historical data, not live performance.

| Metric | Logistic regression | Random Forest (150 trees, calibrated) |
|---|---|---|
| ROC-AUC | 0.644 | 0.647 |
| PR-AUC (base rate 0.120) | 0.217 | 0.220 |
| Brier (sigmoid-calibrated) | — | 0.102 |
| Top-10% recall / precision | — | 0.213 / 0.256 |
| Flagged per readmission found (top 10%) | — | 3.9 |
| Max calibrated probability | — | 0.474 |
| Share ≥ 0.40 / ≥ 0.70 | — | 0.18% / 0.00% |

Confirms spec §7.4: PRD fixed cutoffs would flag almost nobody, so percentile bands are the default
(High ≥ 0.181, Medium ≥ 0.120). Cohort: 101,766 raw → 2,423 death/hospice and 3 unknown-gender removed
→ 99,340 encounters / 69,987 patients. Memory: 187 MB RSS after model load (budget 400 MB).

## Features

| ID | Feature | Status |
|---|---|---|
| F01 | Login, roles, RBAC | Not implemented (Phase 3) |
| F02 | Patients, encounters, CSV import | Partial — tables only |
| F03 | Score, explain, bands, KPIs | Partial — scoring + bands in `ml/predict.py`, no API yet |
| F04 | Clinician review queue | Partial — tables only |
| U07 | Threshold tuner | Partial — threshold table artifact saved |
| U08 | Clinical Brief | Not implemented |
| U09 | Discharge Passport | Partial — tables only |
| U13 | Consent and STOP | Partial — tables only |
| U14 | Outbox reminder engine | Partial — tables only |
| U15 | Traffic-light check-in | Partial — tables only |
| U25 | Daily Plan | Not implemented |
| U29 | SLA and escalation ladder | Partial — tables only |
| U35 | Time Machine and simulator | Partial — `clock.py` + guard test |
| U01–U06, U10–U12, U16–U24, U26–U28, U30–U34, U36 | Tier 2 / 3 | Not implemented (U04 neighbour index and U32 reference stats artifacts exist) |
