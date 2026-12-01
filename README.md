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

## Demo patient data (UCI Diabetes 130-US Hospitals 1999-2008)

The hackathon dataset (`diabetic_data.csv`, `IDS_mapping.csv`) is the source of every
demo patient. Only the model's patient-level held-out **test split** is used, so no patient
the model trained on appears in the app.

```powershell
cd backend
# 1. Rebuild the committed cohort (app/data/uci_cohort.csv.gz, ~0.6 MB) from the CSV
.\.venv\Scripts\python -m app.uci_cohort --csv "..\docs\samples\diabetes+130-us+hospitals+for+years+1999-2008 1\diabetic_data.csv"
# 2. Clear patient/clinical data (keeps users, departments, settings) and seed ~124 patients
.\.venv\Scripts\python -m app.demo_seed --reset
# Hosted demo DB (Neon): point DATABASE_URL at it and confirm its exact name
$env:DATABASE_URL = "<neon connection string>"; .\.venv\Scripts\python -m app.demo_seed --reset --confirm-db neondb
```

Names and phone numbers are synthetic (UCI is de-identified). Clinical fields, diagnoses,
medications, discharge disposition and 30-day outcomes are the real UCI values.

## Staff assistant (floating chatbot)

A round button at the bottom-right of every screen opens the CareGuard Assistant. It stays
open, with its conversation, while staff move between pages.

- **Database guardrails:** the assistant reads through a separate read-only engine
  (SQLite `PRAGMA query_only`; Postgres `SET TRANSACTION READ ONLY` + 4 s statement
  timeout), row-capped queries, and an append-only `assistant_messages` log with CHECK
  constraints.
- **Application guardrails:** prompt/SQL-injection and dose/prescribe/diagnose requests are
  blocked. Phone, Aadhaar and email are masked. Patient names and MRNs become `[[PTn]]`
  tokens before the AI sees anything. Tools are allow-listed per role and department.
  Answers are rejected if they contain doses, unknown tokens, prompt leaks or numbers that
  are not in the data. Users are rate-limited (20 per 5 min, 300 per day).
- **Always works:** if AI is off in Admin → AI Governance, not allowed for the role, or the
  provider is busy, keyword rules and fixed templates answer instead.
- Code: `app/services/assistant*.py`, `app/routes/assistant.py`,
  `frontend/src/components/ChatWidget.tsx`. Tests: `tests/test_assistant.py`.

## WhatsApp follow-up reminders (care coordinators)

- **Who:** only care coordinators. A coordinator reaches only *their own* patients: those
  discharged in the last 30 days and assigned to them, and only in *their department*. The
  demo has one coordinator per specialty (`coordcardio`, `coordendo`, `coordpulmo`,
  `coordneuro`). `coordanita` covers General Medicine. Password: `CareGuard-Demo-2026`.
- **Dashboard:** Care coordination dashboard → *Send follow-up reminders* shows a preview
  (patients, exact message, skipped and why). Untick anyone, then send.
- **Chatbot:** type "send follow-up reminders to my patients" (optionally "high risk"). The
  assistant prepares the list from read-only data. Nothing is sent until you press
  **Confirm** or type "yes". The AI can prepare a send but never perform one.
- **Checks at send time:** WhatsApp consent for reminders, phone on file, not readmitted,
  at most one reminder per patient per day (idempotency key), 50 per batch, 200 per day per
  coordinator. Messages never name a diagnosis or medicine and always include 112.
- **Channel** (`CHANNEL_MODE`): `simulator` (default; nothing leaves the server),
  `whatsapp_cloud` (Meta Cloud API, approved template), or `wa_me` (links to send by hand).

## ABHA (Ayushman Bharat Health Account)

On **Admit patient**, the front desk can link or create the patient's ABHA and, with the
patient's consent, fetch their records from the past 12 months.

- **Link:** ABHA number or address, then an OTP to the ABHA-registered mobile.
- **Create:** read the declarations to the patient, record their agreement, then an Aadhaar
  OTP and a mobile for ABHA messages. One ABHA per Aadhaar: an existing one is returned.
- **Fetch records:** a consent request for care management, covering discharge summaries,
  OPD/emergency visits, lab reports and prescriptions from the past 12 months. Valid
  30 days; records are erased when it expires or is revoked.
- **Risk model:** inpatient, emergency and outpatient counts fill the model's past-year visit
  inputs. The larger of the hospital's and ABHA's count is used, never the sum. ABHA
  conditions add to the number of diagnoses. No retraining is needed.
- **Who sees what:** the front desk sees counts only. Doctors, coordinators and admin see the
  records (patient record → ABHA records). The Aadhaar number is never stored.
- **Mode** (`ABHA_MODE`): `simulator` (default) shows OTPs on screen and uses four demo ABHA
  accounts in `app/data/abha_demo.json`. Real ABDM needs NHA sandbox registration (client
  ID/secret, HIU registration, callback URL) and is not wired yet.

The front desk no longer enters length of stay, lab tests, procedures, medications or the
number of diagnoses. Length of stay and the diagnosis count are derived when the doctor
evaluates. The other three are left to the model's typical value, which shows as lower
input completeness. Diagnosis boxes accept a code or a disease name ("fever",
"heart attack", typos like "feaver").

## Risk appears only after the doctor evaluates

A new admission shows **Awaiting evaluation** everywhere: no score, band or drivers. This
applies to the doctor's lists, dashboards, the assistant and leadership views. The risk
score, its band and the top drivers appear once the doctor selects **Evaluate for
discharge**, after the admission work-up.

Doctors are mapped to departments: Dr. Rao → General Medicine, plus one doctor per specialty.
Each doctor's dashboard holds only their own department's patients. To re-map an existing
database without reseeding:
`.\.venv\Scripts\python -m app.demo_seed --assign-doctors`

## Discharge handover: care activities are set up before discharge

After the doctor approves discharge, the coordinator's handover page lists every approved
care activity. Each must be **scheduled** (a time is suggested from the doctor's "day N
after discharge"), **marked completed** (in-hospital items such as medication
reconciliation) or **cancelled with a reason**. *Confirm discharge* stays disabled, and the
API refuses (`activities_not_set_up`), until all are set up. Every approved plan carries
plain-language instructions: the AI draft, or the standard template when there is none.
Existing data: `python -m app.demo_seed --fill-guides`.

## 30-day readmission (automatic)

When a patient on an active care plan gets worse, the coordinator selects **Readmit
patient** on the care plan (any day 1 to 30 after discharge). The doctor can do the same
from the patient record. The front desk can too, from the patient's page or with
**Readmit with previous details** when the Aadhaar check finds a 30-day return. A preview
shows what will happen; one confirmation then does everything:

- A new admission opens in the same department, high priority, carrying the previous
  stay's diagnoses, diabetes markers and medicines, plus one more prior inpatient stay.
- **Doctor:** the previous attending if still active, else the department doctor with the
  fewest inpatients. **Coordinator:** the one who ran the care plan. **Bed:** the next free bed.
- The old stay is closed: 30-day outcome *readmitted*, open follow-ups cancelled (noted
  "Readmitted on day N"), open escalations resolved. Reminders and worklists stop.
- The doctor, the coordinator and the front desk are notified. The readmission is at the top
  of the doctor's My patients, awaiting evaluation (risk appears after Evaluate, as always).
- After day 30 it is a new admission at the front desk, not a readmission.

Code: `app/services/readmission.py`; tests: `tests/test_readmission.py`.

## Front desk vs care coordinator

- **Book appointment** (front desk) books a check-up for a caller who is *not yet a patient*:
  name, mobile, department, time and visit type. A number that matches an existing patient
  is refused, because their follow-ups are booked by the care coordinator.
- The front desk dashboard's **Today's calls**, **Upcoming appointments** and **No-shows**
  show only the check-ups that front desk user booked: a reminder call in the 24 hours
  before, and a rescue call with Rebook after a missed one. Admitted patients' calls stay
  with their care coordinator.
- **30-day readmissions & unassigned intake** is on each care coordinator's dashboard, for
  their own patients (plus department admissions still waiting for a coordinator).
- **Clinical reports:** the care coordinator uploads lab reports and clinical notes
  (patient → Reports). On the front desk's patient page, the section shows the patient's
  ABHA reports instead.
- **Reading reports:** doctors and coordinators open **Summary** or **Original** in a pop-up
  on the same screen; the original PDF is shown inside it. The pop-up's AI summary appears
  only for roles ticked under *Uploaded report summaries* in Admin → AI Governance.
- **Lists:** a doctor's **My patients** holds only the patients they attend, newest
  admission first, with search and filters (there is no "All patients" for doctors). A
  coordinator's **Patients** list is most recently assigned first.

## AI providers

Groq is primary. Claude (`ANTHROPIC_API_KEY`, model `CLAUDE_MODEL`, default
`claude-opus-5-5`) is the fallback when Groq is rate-limited or down. If both fail, every
feature falls back to fixed rules and templates.

## Layout

```
backend/app      FastAPI app (clock.py is the only source of "now")
backend/app/ml   features, training, calibration, scoring; artifacts/
backend/migrations  Alembic
frontend/        React + Vite + TypeScript
docs/            plan, status, feature timing
.github/workflows  CI and backup cron tick
```
