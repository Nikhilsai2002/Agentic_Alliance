# CareGuard AI — Evaluator Demo Walkthrough

A 15-minute live demo that follows one patient, Lakshmi Iyer, from admission to a verified 30-day outcome, through all five roles: Admin, Front Desk, Doctor, Care coordinator and Leadership. Every number on screen comes from the running app; the patients are synthetic.

```
Admin ──sets up──▶ Front Desk ──routes patient──▶ Doctor decides
                       ▲                            │      ▲
     readmitted within │                  approved  │      │ escalation
               30 days │                      plan  ▼      │
Leadership ◀── 30-day outcome ◀────────── Care coordinator
```

Only the doctor's approval moves a patient to the coordinator. A readmission within 30 days goes back to Front Desk as a flagged, high-priority stay, and becomes a verified outcome for Leadership.

## Before the demo (30 minutes ahead)

Start clean, pre-build the admin setup so the live demo spends its time on the patient journey, and check the AI once.

- [ ] Reset to the five role accounts: in `backend`, `python -m app.reset_data --yes`
- [ ] Start the API (`uvicorn app.main:app --port 8000`) and the web app (`npm run dev`); open http://localhost:5173
- [ ] Open five private browser windows, one per role, and sign in with the role buttons (password `CareGuard-Demo-2026`): admin, frontdesk, drrao, coordanita, leader
- [ ] Skip each first-login guide (or show one in Act 1)
- [ ] As Admin, pre-create departments: Cardiology (30 beds, ₹180,000 per readmission, 6 days), Endocrinology, Pulmonology, Neurology, General Medicine
- [ ] As Admin, AI Governance → Knowledge base: upload `docs/samples/Heart_Failure_Discharge_Protocol.pdf` and `Diabetes_Discharge_Protocol.pdf`
- [ ] As Admin, AI Governance → Features and access: **Test connection** shows "Responding"
- [ ] As Front Desk, import `docs/samples/sample_patients_import.csv` (12 patients) so dashboards have data
- [ ] As Doctor (drrao), evaluate 4–5 imported patients and approve two, so the coordinator and leadership views are populated
- [ ] Keep `Sample_Lab_Report_P1001.pdf` and `sample_patients_import_with_errors.csv` ready to drag in live
- [ ] Time Machine shows real time (no yellow banner)
- [ ] Keep screenshots or a screen recording as backup

## Run of show (15 minutes)

| Time | Act | Window | What the evaluator should take away |
| --- | --- | --- | --- |
| 0:00–2:00 | 1. Admin sets up and governs | admin | One person controls staff, beds and every AI feature |
| 2:00–4:30 | 2. Front Desk admits Lakshmi Iyer | frontdesk | Intake is fast, routes the patient, and never shows risk |
| 4:30–9:00 | 3. Doctor evaluates and decides | drrao | Explainable risk plus a grounded AI draft; the doctor decides |
| 9:00–11:30 | 4. Coordinator follows up | coordanita | Notified handover, own checklist, confirms discharge; risk-sorted follow-up |
| 11:30–13:30 | 5. Escalation and the 30-day loop | drrao, admin, frontdesk | The loop closes with a verified outcome |
| 13:30–15:00 | 6. Leadership and Admin monitoring | leader, admin | Measured outcomes, staff performance, tamper-evident audit |

If you run short of time, skip the Hold step in Act 3 and the error CSV in Act 2.

## Act 1 — Admin sets up and governs (2 min)

**Window: admin.** Say: "Admin runs the hospital's setup and owns every AI switch. Admin never registers patients or makes clinical decisions."

1. **Overview.** Point at the KPI cards; click one to show it opens its page.
2. **Departments.** Show Cardiology: 30 beds, ₹180,000 per readmission, 6-day readmission stay. These numbers feed the Leadership cost estimate.
3. **Users → Add user.** Enter first name, last name, email, role Doctor, department Cardiology. The username previews automatically (Ravi Kumar → `ravik`; a second Ravi Kumar becomes `ravik2`). On localhost the sign-in details are emailed; on the hosted demo Admin copies the temporary password to hand over. Optional: sign in as that user to show the forced **Set your password** screen and the department name in the top bar.
4. **AI Governance → Features and access.** Show the five AI features (care-plan drafting, discharge guide, report summary, guideline grounding, translation), the roles allowed to use each, and **Test connection** → "Responding".
5. **AI Governance → Knowledge base.** Show the uploaded Heart Failure protocol. Run **Test what the AI would retrieve** with "pharmacist insulin".
6. **AI Governance → Risk thresholds.** Show the fixed-cutoff preview at 0.70/0.40: almost no one is flagged. Explain that capacity-based bands flag the top share of patients the team can actually call.

## Act 2 — Front Desk admits the patient (2.5 min)

**Window: frontdesk.** Say: "Front Desk handles intake and routing. They never see a risk score."

1. **Dashboard.** Admissions today, patients waiting for a doctor, readmissions, free beds.
2. **Identity, automatically.** Open **Admit patient**: there is no search box and no MRN field. Type **Lakshmi Iyer** and Aadhaar **2345 6789 0123**.
   - Expected: "New patient: will be registered as **P1001** (Aadhaar XXXX XXXX 0123)".
   - Say: "Name and Aadhaar are checked together. Only the last 4 digits are kept; the number itself is stored as a one-way fingerprint."
3. **Bed from vacancies.** Choose **Cardiology (30 beds free)**. The bed fills itself: **Cardiology Ward 1 · Bed 1 (next free)**. Then choose doctor **drrao** (or the new doctor) and coordinator **coordanita**.
4. **Diagnoses with the ICD-9 dictionary.**
   - Select chip **428**: "428: Heart failure" appears under the field.
   - Open **ICD-9 codes** in the top bar and type "heart failure" to show the matches.
   - Type 250.02 and select **Secondary**.
   - Type 428 in the third field: it is flagged as a repeat of the primary. Change it to 401.
   - Say: "11,700 ICD-9 codes; the panel stays open until you close it. If a phrase isn't found, AI suggests codes, governed by Admin."
5. Fill in: female, age 70–80, Hindi, prior inpatient stays 3, emergency visits 2, medicine changed Yes, insulin Increased, HbA1c above 8%. **Admit**. The record shows Ward 1 · Bed 1 and **no risk score**.
6. **Reports.** Drag `Sample_Lab_Report_P1001.pdf` onto the upload area → **✓ Indexed**. Select **Read** to show the extracted text.
7. **Bulk import.** Upload `docs/samples/sample_patients_import.csv`.
   - Expected: **12 accepted, 0 rejected**, each given the next free bed in its department.
8. Upload `docs/samples/sample_patients_import_with_errors.csv`.
   - Expected: **2 accepted, 7 rejected**. The reasons:
     - unknown department
     - bad age
     - text in a number field
     - unknown doctor
     - duplicate MRN
     - invalid Aadhaar
     - secondary diagnosis repeating the primary
   - Say: "Bad rows never reach the clinical queue; the good rows still load."

### CSV columns

Required: `mrn, full_name, department, age, gender, admission_type_id, admission_source_id, time_in_hospital, num_lab_procedures, num_procedures, num_medications, number_outpatient, number_emergency, number_inpatient, diag_1, number_diagnoses`.

Optional: `aadhaar, preferred_language, diag_2, diag_3, max_glu_serum, A1Cresult, change, diabetesMed, insulin, is_synthetic, doctor_username, coordinator_username, ward, bed_number`. Leave ward and bed empty to assign the next free bed.

The department must already exist, and the doctor and coordinator usernames must be active staff.

## Act 3 — Doctor evaluates and decides (4.5 min)

**Window: drrao.** Say: "The doctor is the only role that makes a clinical decision. AI drafts, the doctor decides."

1. **Dashboard.** Awaiting evaluation, my patients, high-priority readmissions. Open Lakshmi Iyer → **Discharge review**.
2. Select **Evaluate for discharge**. Within a few seconds the page shows:
   - **Risk** as a percentage, its band, × the baseline rate and a confidence note
   - **Top drivers** as +/− percentage points (prior stays, emergency visits, insulin change, HbA1c), labelled as a SHAP-style approximation
   - **From the uploaded reports (AI summary)**: values pulled from the lab PDF, such as NT-proBNP and creatinine
   - **Hospital guidance used** with citations [G1]
   - An **AI-drafted care plan**: each action has a "Why", and protocol actions such as the 48-hour pharmacist call and 7-day lab check cite the guideline
   - An **AI-drafted plain-language guide** for the patient
3. **Discharge checklist.**
   - Only the 2 **doctor's items** (medication reconciliation, pending results) have buttons.
   - The 6 coordinator items are read-only: "Opens for the care coordinator after the doctor approves discharge".
   - Mark both doctor items done.
4. **Hold (optional).** Select **Hold discharge**, reason "Discharge postponed". Nothing reaches the coordinator.
5. **Edit and approve.** Re-evaluate.
   - Untick one action and use **+ Add order** to add "Dietitian phone consult".
   - Edit a sentence in the guide.
   - Select **Approve discharge & hand over**.
6. Expected: "handed over to the coordinator". The status becomes **Discharge approved: with the care coordinator**, and the patient is **still admitted**. Say: "The clinical decision is locked; discharge happens after the coordinator's practical checks."

## Act 4 — Care coordinator follows up (2.5 min)

**Window: coordanita.** Say: "The coordinator works highest risk first and only sees patients a doctor has approved."

1. **Notification.** The bell shows **1 new**, and the dashboard shows **Waiting for your discharge checklist**. Open the notification.
2. **Handover page.** It shows "Discharge approved by Dr…" with:
   - the **doctor's clinical review (read-only)**: the decision, the doctor's checklist items "Done by" with times, and the approved plan
   - **Your discharge checklist**: follow-up booked, transport, caregiver, teach-back, messaging consent, emergency instructions
3. Mark the items done, then **Confirm discharge**. If any are still open, a reason is required. The patient is discharged, the bed is freed, and the doctor is notified.
4. **Discharge packet.** Choose **Hindi** and select **Translate with AI** (labelled as a machine translation). Then **Print** and **Send WhatsApp**: an in-app phone shows it, marked **SIMULATED**.
5. **Worklist and tasks.** The worklist is sorted by risk, with "Due in X hrs". **Schedule** the pharmacist call (Pending → Scheduled) and **Mark completed** on another task.
6. **Record follow-up call** with "difficulty breathing" and tick **Escalate**. The escalation opens and the doctor's bell shows it.

## Act 5 — Escalation and the 30-day loop (2 min)

1. **Window: drrao → Escalations.** Select **Acknowledge** (Under review), then **Record assessment and resolve** (Resolved).
2. **Window: admin → Time Machine.** Select **+7 days**. A yellow banner shows simulated time in every window. Say: "We can't wait 30 days in a demo, so the clock moves for everyone."
3. **Window: frontdesk → Admit patient.** Type the name **Meena Rao** with the same Aadhaar. Expected: blocked with "Name and Aadhaar do not match", showing the masked owner P1001.
4. Change the name to **lakshmi iyer**. A red **30-day readmission: P1001** alert appears on its own, with department, doctor and bed already filled in. Select chip 428, then **Admit as readmission**.
   - The new stay is flagged, the first stay's outcome is recorded as **readmitted**, and the patient is **high priority** in the doctor's queue.
5. **Window: admin → Time Machine → +31 days.** Overdue activities appear for the coordinator and in Leadership's overdue feed.
6. Leave the clock forward for Act 6, then select **Back to real time** at the end.

## Act 6 — Leadership and Admin monitoring (1.5 min)

**Window: leader.** Say: "Leadership sees verified outcomes, not just predictions."

- Verified readmission rate by department and predicted vs actual
- Doctor agreement with AI plans, and the coordinator on-time rate
- Overdue follow-ups, in red with highest risk first
- Estimated bed-days saved and cost avoided, clearly labelled as an estimate from the department figures Admin entered

**Window: admin.**

1. **Staff performance.** Each doctor's evaluations, approvals, holds, AI agreement, time to discharge and readmission rate. Each coordinator's on-time rate and overdue work.
2. **AI Governance → AI activity log.** Every evaluation (with or without AI), translation and settings change.
3. **Audit.** Select **Verify chain** → "Chain intact". The **Prediction log** shows every risk score and who triggered it.
4. **Governance in action.** Untick **Care coordinator** for translation and save. In the coordinator window, the translate button now says "Translation is not enabled for your role". Close with: "Every AI feature is switched on, off, and scoped in one place, and enforced on the server."

## Requirement coverage

| Requirement | Where it is shown |
| --- | --- |
| Role-based access (5 roles) | Every act; Front Desk never sees risk; only the doctor approves or holds |
| Account creation with username generation and forced password change | Act 1, step 3 |
| Departments, beds and costs | Act 1, step 2; feeds Act 6 estimate |
| Automatic patient identity (full name + Aadhaar) | Act 2, step 2; Act 5, steps 3–4 |
| Automatic ward and bed from vacancies | Act 2, step 3; CSV import |
| ICD-9 dictionary, distinct diagnoses, AI code suggestions | Act 2, step 4 |
| Report upload and text extraction | Act 2, step 6 |
| CSV bulk import with validation | Act 2, steps 7–8 |
| ML risk prediction with explanation | Act 3, step 2 |
| LLM care plan grounded in hospital guidelines (RAG) | Act 3, step 2; Act 1, step 5 |
| Checklist items owned by doctor or coordinator | Act 3, step 3; Act 4, steps 2–3 |
| Human-in-the-loop approve, edit or hold | Act 3, steps 4–5 |
| Doctor → coordinator handover with notification | Act 3, step 6; Act 4, steps 1–3 |
| Translated patient guide, print and simulated WhatsApp | Act 4, step 4 |
| Follow-up tracking, Pending → Scheduled → Completed | Act 4, step 5 |
| Escalation to the doctor | Act 4, step 6; Act 5, step 1 |
| 30-day readmission detection and verified outcome | Act 5, step 4 |
| Overdue alerts | Act 5, step 5 |
| Leadership metrics and cost estimate | Act 6 |
| Staff performance monitoring | Act 6, Admin step 1 |
| Central AI governance | Act 1, step 4; Act 6, Admin step 4 |
| Audit trail and prediction log | Act 6, Admin step 3 |

## Likely evaluator questions

**How accurate is the model?** A calibrated random forest on the UCI Diabetes 130-Hospitals dataset (about 100,000 encounters). ROC-AUC is 0.647 (logistic regression 0.644) and PR-AUC 0.220 against a 12% base rate. Flagging the top 10% catches 21% of readmissions at 26% precision, roughly twice the base rate. That is in line with published results on this dataset, which lacks vitals and labs.

**Why capacity-based bands instead of 70%/40% cutoffs?** The highest predicted probability is about 47%, so fixed cutoffs flag nobody. Capacity bands flag the share of patients the team can actually call. The Risk thresholds preview shows this live.

**Are the explanations real SHAP?** They are exact path-based contributions through the trees, labelled "SHAP-style approximation", shown in percentage points.

**What keeps the AI safe?**

- The doctor approves every plan; nothing reaches the patient without approval.
- AI can only add actions from an approved catalogue and must cite a real guideline passage.
- A filter blocks medication doses in AI text.
- If the AI is off or fails, a rules-based plan and template guide are used.
- Admin can switch each feature off or restrict it by role.

**What patient data goes to the LLM?** De-identified clinical facts and report text only: no name, phone or MRN. The LLM is Groq `openai/gpt-oss-120b`.

**How is the Aadhaar number protected?** It is never stored or logged in full. The app keeps a keyed one-way fingerprint (HMAC-SHA256) for matching, and the last 4 digits for display. The check is sent in a request body, never in a URL. A matching Aadhaar with a different name is blocked, and the owner's name is shown masked.

**Is the audit trail tamper-evident?** Yes. Each entry is hash-chained to the previous one, and **Verify chain** recomputes the chain.

**Does it send real messages?** Email works on localhost via SMTP. WhatsApp and SMS are simulated. On the hosted version the free tier blocks outgoing mail, so Admin hands over temporary passwords.

**What does it cost to run?** Nothing: Render, Vercel and Neon free tiers, plus Groq's free API tier.

## Fallbacks

| If this happens | Do this |
| --- | --- |
| The AI is slow or fails during Evaluate | The plan falls back to rules-based actions and a template guide. Say so: it is the designed safety behaviour. Turn AI back on after the demo |
| The hosted API is asleep (Render free tier) | Open the API URL two minutes before; the first request takes about 30–60 seconds |
| An email doesn't arrive | Use the manual handover: Admin copies the temporary password from Users |
| Time Machine left forward | Admin → Time Machine → **Back to real time** |
| Data gets messy mid-demo | Use one of the 12 imported CSV patients instead of Lakshmi Iyer |
| Anything else breaks | Switch to the backup recording and keep narrating |
