# CareGuard AI: end-to-end test flow (all five roles, localhost)

One patient, **Lakshmi Iyer**, goes from admission to a verified 30-day outcome. On the way, every role does its part. Each step lists what to do, what you should see, and **why** the step exists.

> Decision-support prototype. Use made-up patients and made-up Aadhaar numbers only.

## Before you start

```powershell
# Terminal 1: API
cd backend
.\.venv\Scripts\alembic upgrade head          # once, after pulling new code
.\.venv\Scripts\python -m app.reset_data --yes # optional: start from the five accounts only
.\.venv\Scripts\uvicorn app.main:app --port 8000
# Terminal 2: web app
cd frontend
npm run dev
```

Open **http://localhost:5173**. Use one private browser window per role. The role buttons on the sign-in page fill in the details.

| Role | Username | Password |
|---|---|---|
| Admin | `admin` | `CareGuard-Demo-2026` |
| Front Desk | `frontdesk` | `CareGuard-Demo-2026` |
| Doctor (all departments) | `drrao` | `CareGuard-Demo-2026` |
| Care coordinator (all departments) | `coordanita` | `CareGuard-Demo-2026` |
| Leadership | `leader` | `CareGuard-Demo-2026` |

Test files are in `docs/samples/`:

| File | Used in |
|---|---|
| `Heart_Failure_Discharge_Protocol.pdf`, `Diabetes_Discharge_Protocol.pdf` | Step 6 |
| `Sample_Lab_Report_P1001.pdf` | Step 13 |
| `sample_patients_import.csv`, `sample_patients_import_with_errors.csv` | Steps 15–16 |

---

## Part A: Admin sets up the hospital

**Step 1. Sign in as Admin.**
- *Expected:* the guided tour runs once, then the Overview shows **Getting started**.
- *Why:* Admin is the top role. Nothing works until departments, staff and AI settings exist.

**Step 2. Departments and beds.** Open Departments and beds and add:
- **Cardiology:** 30 beds, cost per readmission 180000, readmission stay 6 days.
- **General Medicine**, **Endocrinology**, **Pulmonology**, **Neurology:** for example 20 beds each. These are needed for the CSV import.

*Expected:* each row shows `0 / 30` (or `0 / 20`) beds occupied.

*Why:* the bed count drives **automatic ward and bed assignment**. Beds are grouped into wards of 10: "Cardiology Ward 1" holds beds 1–10. The cost and stay figures feed Leadership's cost estimate.

**Step 3. Create staff.** Open Users and roles, then **Add user**. Enter only first name, last name, email, role and department:
- a **Doctor** in Cardiology (Ravi Kumar)
- a **Care coordinator** in Cardiology (Suresh Babu)

*Expected:*
- The username is generated: `ravik`, `sureshb`. A second Ravi Kumar would get `ravik2`.
- On localhost the sign-in details are emailed. Otherwise copy the temporary password shown.

*Why:* accounts are created centrally with forced password change, so no shared passwords exist.

**Step 4. AI Governance → Features and access.**
- Select **Test connection**. *Expected:* "Responding".
- Review the six AI features and which roles may use each, including the new **ICD-9 code finder (AI suggestions)** for Front Desk and Doctor.

*Why:* every generative-AI feature is switched on, off and role-scoped in one place, and the server enforces it.

**Step 5. AI Governance → Risk thresholds.** Try **Fixed cutoffs** 0.70 / 0.40 and look at the preview, then switch back to **capacity-based**.
- *Expected:* about 0 patients per 100 flagged at fixed cutoffs.
- *Why:* the model's probabilities rarely exceed 47%, so fixed cutoffs flag nobody. Capacity bands flag the share of patients the team can actually call.

**Step 6. AI Governance → Knowledge base.** Upload both protocol PDFs, then test retrieval with "pharmacist insulin".
- *Expected:* "✓ indexed", and a matching passage.
- *Why:* the AI's care-plan suggestions must cite real hospital guidance.

## Part B: New staff first sign-in

**Step 7. Sign in as the new doctor and the new coordinator** with their temporary passwords.
- *Expected:* only **Set your password** appears. After setting it, the top bar shows **Cardiology**.
- *Why:* temporary passwords can't be reused, and department scoping is visible.

## Part C: Front Desk admits the patient

**Step 8. Sign in as Front Desk → Admit patient.**
- *Expected:* there is **no search box and no MRN field**.
- *Why:* patient identity is found automatically from name + Aadhaar.

**Step 9. Identity: full name + Aadhaar.** Type **Lakshmi Iyer** and Aadhaar **2345 6789 0123**.
- *Expected:* "New patient: will be registered as **P1001** (Aadhaar XXXX XXXX 0123)".
- *Why:* name and Aadhaar are checked **together**. Only the last 4 digits are kept for display; the full number is stored as a one-way fingerprint and never shown.

**Step 10. Stay and routing.** Choose department **Cardiology (30 beds free)**.
- *Expected:* the bed is filled automatically: **Cardiology Ward 1 · Bed 1 (next free)**. You may pick another free bed from the list.
- Then choose the doctor (Ravi Kumar) and the coordinator (Suresh Babu).
- *Why:* beds come from live vacancies, so two patients can never be put in the same bed. A discharge frees the bed at once.

**Step 11. Clinical data and the ICD-9 dictionary.**
1. Primary diagnosis: select the chip **428 Heart failure**. *Expected:* "428: Heart failure" appears under the field.
2. Select **ICD-9 codes** in the top bar (or **Find** next to a field). A panel opens on the right.
3. Type **heart failure**. *Expected:* the matching codes are listed.
4. Type **250.02**, then select **Secondary**. *Expected:* the secondary field fills with the code and its disease name.
5. Optional: type a phrase that isn't in the dictionary, such as "fluid in lungs", and select **Ask AI for likely codes**. *Expected:* AI suggestions, keeping only codes that exist in the dictionary.
6. Type **428** in the third diagnosis. *Expected:* "Same code as the primary diagnosis", and Admit is blocked. Change it to **401**.

*Why:* secondary and third diagnoses must differ from the primary. The dictionary (11,700+ ICD-9 codes) avoids typing errors. The panel **stays open, even across pages, until you close it**.

**Step 12. Fill in and admit.** Fill in:
- sex Female, age 70–80, phone, language Hindi
- inpatient stays 3, emergency visits 2
- medicine changed Yes, insulin Increased, HbA1c above 8%

Then select **Admit patient**.
- *Expected:* P1001 / ENC1001 is created, and the record shows Ward 1 · Bed 1 and the masked Aadhaar. **No risk score is shown.**
- *Why:* Front Desk handles intake and routing only. The doctor is notified.

**Step 13. Reports.** Drag `Sample_Lab_Report_P1001.pdf` onto the upload area, then select **Read**.
- *Expected:* "✓ Indexed" and the extracted text.
- *Why:* the doctor's AI summary is built from this report.

**Step 14. Move bed (optional).** On the patient's page, choose another bed from **Ward and bed (vacant beds only)** and save.
- *Expected:* only free beds are offered.

**Step 15. Bulk import.** Open **Patients and reports** → **Import patients (CSV)** and upload `sample_patients_import.csv`.
- *Expected:* **12 accepted, 0 rejected**. Each patient gets the next free bed in their department; ward and bed are blank in the file on purpose.
- *Why:* bulk intake for the demo dashboards.

**Step 16. Validation.** Upload `sample_patients_import_with_errors.csv`.
- *Expected:* **2 accepted, 7 rejected**, each with a reason:
  - unknown department "Dermatology"
  - bad age format
  - "many" in a number field
  - unknown doctor "dr.nobody"
  - duplicate MRN
  - Aadhaar starting with 1
  - secondary diagnosis repeating the primary
- Upload the first file again. *Expected:* every row is rejected with "aadhaar already registered".
- *Why:* bad rows never reach the clinical queue, and a patient can't be registered twice.

## Part D: Doctor evaluates and approves

**Step 17. Sign in as the doctor.**
- *Expected:* the dashboard shows **Awaiting evaluation**, and Lakshmi Iyer is in **My patients**.

**Step 18. Evaluate for discharge.** Open the patient's **Discharge review** and select **Evaluate for discharge**.
- *Expected:*
  - risk % with band, × baseline and confidence
  - top drivers in **+/− points**
  - an **AI summary** of the lab report
  - **hospital guidance** citations [G1]
  - an AI-drafted care plan with a "Why" for each action
  - an AI-drafted plain-language guide
- *Why:* the ML model scores the risk, and the governed AI drafts the plan from the hospital's own guidelines. The doctor decides.

**Step 19. Discharge checklist (doctor's part).** Scroll to **Discharge checklist**.
- *Expected:*
  - Only the **Doctor's items** (medication reconciliation, pending test results) have **Mark done** buttons.
  - The 6 **Care coordinator's items** are read-only and say "Opens for the care coordinator after the doctor approves discharge".
- Mark both doctor items done.
- *Why:* each person answers only for their own items. The doctor can no longer tick transport or teach-back.

**Step 20. Hold (optional).** Select **Hold discharge**, choose "Discharge postponed" and give a reason.
- *Expected:* the status is "Discharge on hold", and nothing reaches the coordinator. Then select **Re-evaluate**.

**Step 21. Edit and approve.**
1. Untick one action and use **+ Add order** to add "Dietitian phone consult".
2. Edit a sentence in the guide.
3. Select **Approve discharge & hand over**, then **Approve and hand over**.

*Expected:*
- The toast says the patient was "handed over to Suresh Babu".
- The status is **"Discharge approved: with the care coordinator"**. The patient is **still admitted**.

*Why:* the doctor's clinical decision is locked. Discharge happens only after the coordinator's practical checks.

## Part E: Care coordinator completes the handover and follows up

**Step 22. Sign in as the coordinator.**
- *Expected:*
  - The bell shows **1 new**.
  - The dashboard shows a **Discharge handovers** KPI and **Waiting for your discharge checklist**.
  - The menu has **Discharge handovers**.
- *Why:* the coordinator is notified the moment the doctor approves.

**Step 23. Open the notification.**
- *Expected:* the handover page shows "Discharge approved by Ravi Kumar", with:
  - the **Doctor's clinical review (read-only)**: decision, note, the doctor's checklist items "Done by Ravi Kumar" with time, and the approved follow-up plan
  - **Your discharge checklist** (6 items)
- *Why:* the coordinator sees exactly what the doctor approved for this review, and can't change it.

**Step 24. Complete the checklist and confirm discharge.** Mark the items done; for testing, leave one open. Select **Confirm discharge**.
- *Expected:* with an item open, a reason is required. Then the patient is **discharged**, the bed is freed, the doctor gets "discharged by Suresh Babu", and **Care activities** appear with due dates.
- *Why:* follow-up dates start from the real discharge time.

**Step 25. Discharge packet.**
1. Choose **Hindi** and select **Translate with AI**. *Expected:* labelled as a machine translation.
2. Select **Print**.
3. Select **Send WhatsApp**. *Expected:* an in-app phone shows the message, marked SIMULATED.

**Step 26. Tasks.** **Schedule** one task (Pending → Scheduled), then **Mark completed** on another.

**Step 27. Follow-up call with escalation.** Select **Record follow-up call**, note "difficulty breathing" and tick **Escalate**.
- *Expected:* the escalation is Open, and the doctor's bell shows it.

## Part F: Doctor resolves the escalation

**Step 28.** As the doctor, open **Escalations**. Select **Acknowledge** (Under review), then **Record assessment and resolve** (Resolved).
- *Why:* the clinical loop closes with a recorded decision.

## Part G: 30-day readmission (closed loop)

**Step 29. Time Machine.** As Admin, open **Time Machine** and select **+7 days**.
- *Expected:* a yellow banner in every window.
- *Why:* to simulate the patient returning within 30 days.

**Step 30. Aadhaar conflict check.** As Front Desk, open **Admit patient** and type the name **Meena Rao** with Aadhaar **2345 6789 0123**.
- *Expected:* a red "Name and Aadhaar do not match", showing the existing patient as **L•••••• I••• (P1001)**.
- *Why:* a typo can't create a duplicate patient or attach a stay to the wrong person.

**Step 31. Automatic readmission.** Change the name to **lakshmi iyer** (any case or spacing).
- *Expected:* "**30-day readmission: P1001**". Department, doctor, coordinator and previous stays are filled in, and the bed is auto-assigned.
- Select chip 428, then **Admit as readmission**.
- *Expected:* the stay is flagged, the first stay's outcome is **readmitted within 30 days**, and the patient is **high priority** for the doctor.

**Step 32. Overdue.** Admin → Time Machine → **+31 days**.
- *Expected:* overdue activities on the coordinator's dashboard and in Leadership's overdue feed.
- Then select **Back to real time**.

## Part H: Leadership

**Step 33. Sign in as Leadership.** Check:
- verified readmission rates by department
- predicted vs actual
- doctor agreement with AI plans
- coordinator on-time rate
- overdue follow-ups
- bed-days and cost avoided, labelled as an estimate

*Why:* outcomes are measured from verified records, not predictions.

## Part I: Admin monitoring and governance

**Step 34. Staff performance.**
- Each doctor's evaluations, approvals, holds, AI agreement and readmission rate.
- Each coordinator's on-time rate and overdue work.

**Step 35. AI Governance → AI activity log.**
- *Expected:* evaluations, translations, ICD-9 AI look-ups and settings changes.

**Step 36. Audit and predictions.** Select **Verify chain**.
- *Expected:* "Chain intact". The audit also lists "Doctor approved discharge; handed over to coordinator" and "Coordinator confirmed discharge".

**Step 37. Governance in action.** Untick **Care coordinator** for translation, or **Front desk** for the ICD-9 code finder, and save.
- *Expected:* that role now sees "not enabled for your role".

## Part J: Permission spot checks

- [ ] Front Desk sees no risk scores, and can't open AI Governance.
- [ ] The doctor can't tick coordinator checklist items, and can't discharge directly.
- [ ] The coordinator can't tick doctor items, or tick their own items before the doctor approves.
- [ ] Admin sees the checklist read-only and makes no clinical decisions.
- [ ] Leadership can't edit patients.
