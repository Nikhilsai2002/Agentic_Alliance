# Feature status

Statuses: **Implemented** (code + test + wired UI + audit), **Partial**, **Mocked**, **Not implemented**.
Updated: 27 Nov 2026 — Phase 3 + role-based UI, verified locally (not yet deployed).

## Verification (local)

| Check | Result |
|---|---|
| Backend tests | 44 passed (`pytest`) |
| Lint / type-check | ruff clean; `tsc` + Vite build clean |
| Browser walkthrough (headless Edge) | Every page for all 4 roles + all 10 patient-record tabs load with no failed API calls |
| UI actions through the browser | P1025 Not fit (reason enforced) → absent from worklist; P1024 plan approved; follow-up call escalated; clinician acknowledged and resolved; admin added department and user; audit chain verified |
| Mobile 360 px | No horizontal overflow on role home pages |
| Deployed (Render / Vercel / Neon) | Phase 2 only; Phase 3 migration + seed not yet applied to Neon |

## Model results (held-out test split, 14,948 encounters, patient-grouped)

Offline test metrics on UCI historical data, not live performance.

| Metric | Logistic regression | Random Forest (150 trees, calibrated) |
|---|---|---|
| ROC-AUC | 0.644 | 0.647 |
| PR-AUC (base rate 0.120) | 0.217 | 0.220 |
| Top-10% recall / precision | — | 0.213 / 0.256 |
| Max calibrated probability | — | 0.474 |

## Role screens

| Role | Screens | Status |
|---|---|---|
| Administrator | Dashboard (patients, admissions, discharges, departments, verified readmissions, interventions) · Departments (add/edit/view/deactivate) · Users (add/edit/role/department/activate) · Patients + CSV import · Audit history (who/what/when, verify chain) | Implemented |
| Clinician | Dashboard (assigned, high-risk, pending reviews, approved plans, awaiting assessment, reassessment, escalations) · Review queue · Patient record with 10 tabs · Escalations | Implemented |
| Coordinator | Dashboard (assigned, pending, overdue, completed, escalated) · Worklist with risk/department/status/coordinator filters · Care plan tracking · Follow-up call form with escalation | Implemented |
| Leadership | Verified readmissions by department · Predicted vs actual · Intervention completion · Risk distribution · Model performance (confusion matrix, ROC-AUC, F1, recall, precision, accuracy, calibration) · Threshold tuner | Implemented |

## Features

| ID | Feature | Status |
|---|---|---|
| F01 | Login, roles, RBAC, department scoping | Implemented |
| F02 | Patients, encounters, CSV import with row-level rejects, synthetic labels | Implemented |
| F03 | Score, explain, bands, KPIs from live queries | Implemented |
| F04 | Clinician review: approve / reject with reason / modify with diff / readiness (4 states) | Implemented |
| U03 | Confidence and completeness | Implemented |
| U05 | Medication-change radar | Implemented |
| U07 | Threshold tuner | Implemented |
| U08 | Clinical Brief (patient record Overview tab + `GET /api/briefs/{id}`) | Implemented (time-to-decision metric not yet logged) |
| U09 | Discharge Passport checklist; fit with open items needs a reason | Implemented (auto-ticks pending U13 consent / appointments) |
| U10 | Override reason capture on reject | Partial — reasons stored; aggregate view pending |
| U11 | Plan diff + hash-chained Decision Receipts | Implemented |
| U29 | Escalations: raise, acknowledge (Under review), assess and resolve, SLA shown | Partial — SLA timers shown; automatic level-2 promotion needs the tick (Phase 4) |
| U13–U15, U35 | Consent, outbox, check-ins, Time Machine | Not implemented (Phase 4–5) |
| U25 | Capacity-aware Daily Plan with points | Partial — worklist priority order (escalation → overdue → risk → due); points and capacity pending (Phase 6) |
| U01, U02, U04, U06, U12, U16–U24, U26–U28, U30–U34, U36 | Tier 2 / 3 | Not implemented |
