# CareGuard AI — Step-by-step test flow (5 roles, localhost)

Start from an empty system with five accounts. Each step says what to do and what you
should see. Sample files for testing are in `docs/samples/`: two fictional hospital
protocols and one fictional lab report.

> Decision-support prototype. Use made-up patients only.

## 0. Start

```powershell
# Terminal 1 — API
cd backend
.\.venv\Scripts\uvicorn app.main:app --port 8000
# Terminal 2 — web app
cd frontend
npm run dev
```

Open **http://localhost:5173**. The role buttons on the sign-in page fill in these details.

| Role | Username | Password |
|---|---|---|
| Admin | `admin` | `CareGuard-Demo-2026` |
| Front Desk | `frontdesk` | `CareGuard-Demo-2026` |
| Doctor (all departments) | `drrao` | `CareGuard-Demo-2026` |
| Care coordinator (all departments) | `coordanita` | `CareGuard-Demo-2026` |
| Leadership | `leader` | `CareGuard-Demo-2026` |

Use one private browser window per role. To start over: stop the API, run
`.\.venv\Scripts\python -m app.reset_data --yes` in `backend`, then start it again.

---

## 1. Admin — set up and govern

- [ ] **1.1** Sign in as **admin**. The guide runs once. The Overview shows **Getting started**.
- [ ] **1.2 Departments and beds.** Add `Cardiology` with 30 beds, cost per readmission 180000 and readmission stay 6 days. Add `General Medicine` too.
- [ ] **1.3 Users.** Add a **Doctor** (Cardiology) and a **Care coordinator** (Cardiology), using your own email address.
  *Expected:* the username is previewed (Ravi Kumar → `ravik`) and the sign-in details are emailed. If two people have the same name, the second gets a number (`ravik2`).
- [ ] **1.4 AI Governance → Features and access.** Select **Test connection**.
  *Expected:* "Responding". Review the features and which roles may use each, and the safeguards.
- [ ] **1.5 AI Governance → Knowledge base.** Upload `docs/samples/Heart_Failure_Discharge_Protocol.pdf`.
  *Expected:* "✓ 3 passages". **Test what the AI would retrieve** with "pharmacist insulin" shows a matching passage.
- [ ] **1.6 AI Governance → Risk thresholds.** Switch to **Fixed cutoffs**, enter 0.70 and 0.40, and look at the preview.
  *Expected:* about 0 per 100 patients flagged, with a warning. Switch back to **capacity-based**.
- [ ] **1.7 AI Governance → Alerts and estimates.** Set the overdue alert to 24 hours and save.

## 2. New staff — first sign-in

- [ ] **2.1** Sign in as the new doctor with the emailed temporary password.
  *Expected:* only **Set your password** appears. Set a new password and the app opens.
  The top bar shows **Cardiology**. Do the same for the new coordinator.

## 3. Front Desk — intake

- [ ] **3.1** Sign in as **frontdesk**. The dashboard shows admissions, patients waiting for a doctor, readmissions and beds.
- [ ] **3.2 Admit patient.**
  - Leave the MRN empty.
  - Enter a name, sex, age band [70-80), a phone number and preferred language Hindi.
  - Department **Cardiology (30 beds free)**, ward and bed, the **new doctor** and the **new coordinator**.
  - Diagnosis chip **428 Heart failure**. Prior inpatient stays 3, emergency visits 2. Diabetes medicine changed **Yes**, insulin **Increased**, HbA1c **Above 8%**.

  *Expected:* `P1001 / ENC1001` is created. The record shows **no risk score**, because Front Desk doesn't see risk.
- [ ] **3.3 Reports.** Drag `docs/samples/Sample_Lab_Report_P1001.pdf` onto the upload area.
  *Expected:* **✓ Indexed**. Select **Read** to see the extracted text.
- [ ] **3.4** Change the ward or bed and save. Change the coordinator and save. The doctor is notified.

## 4. Doctor — evaluate and decide

- [ ] **4.1** Sign in as the new doctor. The dashboard shows **Awaiting evaluation: 1**, and **My patients** lists the patient.
- [ ] **4.2** Open the patient's **Discharge review** and select **Evaluate for discharge**.
  *Expected, within a few seconds:*
  - risk % with band, × baseline and confidence
  - top drivers as **+/− points**
  - **From the uploaded reports (AI summary)**, e.g. NT-proBNP and creatinine high
  - **Hospital guidance used** [G1]
  - an **AI-drafted** care plan where each action shows "Why", and protocol actions such as "48-hour pharmacist call" or "7-day lab check" cite the guideline
  - an **AI-drafted** plain-language guide
- [ ] **4.3 Hold.** Select **Hold discharge**, choose "Discharge postponed" and give a reason.
  *Expected:* the status is **Discharge on hold**, and nothing appears on the coordinator's worklist.
- [ ] **4.4** Re-evaluate. Untick one action, use **+ Add order** to add "Dietitian phone consult", edit a sentence in the guide, then **Approve discharge & care plan** (give a reason if checklist items are open).
  *Expected:* the patient is discharged and the plan is locked as "approved with changes".
- [ ] **4.5** Turn off **AI care-plan drafting** in Admin → AI Governance, then evaluate another patient.
  *Expected:* the plan is "Rules-based" and there's no AI text.

## 5. Care coordinator — follow-up

- [ ] **5.1** Sign in as the new coordinator. The **Worklist** is sorted by risk, highest first, with "Due in X hrs".
- [ ] **5.2** Open the patient. **Discharge packet**: choose Hindi, then **Translate with AI**.
  *Expected:* the Hindi text appears, labelled as machine translation. Then select **Print**, and **Send WhatsApp**: an in-app phone shows it, marked SIMULATED.
- [ ] **5.3** Tasks: **Schedule** one (Pending → Scheduled), then **Mark completed** on another.
- [ ] **5.4** **Record follow-up call** with "difficulty breathing" and tick **Escalate**.
  *Expected:* the escalation is Open, and the doctor is notified.

## 6. Doctor — escalation

- [ ] **6.1** As the doctor, open **Escalations**, select **Acknowledge** (Under review), then **Record assessment and resolve** (Resolved).

## 7. Readmission intake (closed loop)

- [ ] **7.1** As admin, open **Time Machine** and select **+7 days**.
- [ ] **7.2** As Front Desk, open **Admit patient** and search for the patient's name, then select **Use**.
  *Expected:* a red **30-day readmission** alert. Select **Admit as readmission**.
  *Expected:* the new stay is flagged, the previous stay's outcome is recorded as **readmitted**, and the patient shows **high priority** in the doctor's queue.
- [ ] **7.3** As admin, select **+31 days**.
  *Expected:* the coordinator dashboard shows **Overdue** activities, and Leadership's **Overdue follow-ups** marks them escalated after 24 hours. Then select **Back to real time**.

## 8. Leadership

- [ ] **8.1** Sign in as **leader**. Check:
  - doctor agreement with AI plans
  - coordinator on-time rate
  - overdue follow-ups (red, high risk first)
  - estimated bed-days saved and cost avoided (labelled as an estimate)
  - department charts and verified rates
  - predicted vs actual

## 9. Admin — monitoring

- [ ] **9.1 Staff performance:** each doctor's evaluations, approvals, holds, AI agreement, time to discharge and readmission rate; each coordinator's on-time rate and overdue work.
- [ ] **9.2 AI Governance → AI activity log:** shows the evaluations (with or without AI), translations and settings changes.
- [ ] **9.3 Audit and predictions:** every action is listed. **Verify chain** shows "Chain intact". The **Prediction log** shows every risk score and who triggered it.
- [ ] **9.4 Governance enforcement:** untick **Care coordinator** for translation and save.
  *Expected:* the coordinator now sees "Translation is not enabled for your role".

## 10. Permissions (spot checks)

- [ ] Front Desk sees no risk scores and can't open AI Governance.
- [ ] Admin sees Discharge review read-only: no Evaluate, Approve or Hold.
- [ ] A coordinator has no Approve or Hold controls.
- [ ] Leadership can't edit patients.
