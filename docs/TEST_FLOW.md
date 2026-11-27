# CareGuard AI — Step-by-step test flow (localhost)

Start from an empty system. Only four accounts exist. Each step says what to do and what
you should see. Tick the box when it matches.

> Decision support prototype. Use made-up patients only.

## 0. Start the application

Two terminals, from `d:\AI_Hospital_Readmission`:

```powershell
# Terminal 1 — API (http://localhost:8000)
cd backend
.\.venv\Scripts\uvicorn app.main:app --port 8000

# Terminal 2 — web app (http://localhost:5173)
cd frontend
npm run dev
```

Open **http://localhost:5173**.

| Role | Username | Password |
|---|---|---|
| Admin | `admin` | `CareGuard-Demo-2026` |
| Clinician (all departments) | `drrao` | `CareGuard-Demo-2026` |
| Care coordinator (all departments) | `coordanita` | `CareGuard-Demo-2026` |
| Leadership | `leader` | `CareGuard-Demo-2026` |

On the sign-in page, the four role buttons fill these in for you.
Use a **separate browser profile or a private window per role** so you can stay signed in as
several people at once.

To start over at any time: stop Terminal 1, run `.\.venv\Scripts\python -m app.reset_data --yes`
in `backend`, and start it again. That returns to these four accounts and nothing else.

---

## 1. Admin — set up the hospital

Sign in as **admin**.

- [ ] **1.1 Guided tour.** A guide opens on first sign-in. It dims the screen, highlights each
  area and moves between pages. Select **Skip guide** or go through it.
  *Expected:* it does not appear again when you sign in later. **? Guide** in the top bar
  replays it.
- [ ] **1.2 Empty dashboard.** All counts are 0. A **Getting started** checklist shows three
  steps.
- [ ] **1.3 Departments.** Open **Departments**, then **+ Add department**. Add `Cardiology`,
  `General Medicine`, `Pulmonology` and `Neurology`. Try adding `cardiology` again.
  *Expected:* the duplicate is refused. Step 1 of Getting started is now ticked.
- [ ] **1.4 Create a staff account (email).** Open **Users and roles**, then **+ Add user**.
  Enter a first name, last name, **your own email**, role **Clinician** and department
  **Cardiology**. The dialog previews the username (for example Nikhil Sai → `nikhils`).
  *Expected:* "User created" says the details were emailed. You do **not** see the password.
  The email arrives from `defineservice3@gmail.com` with the username and a temporary
  password. Check your spam folder.
- [ ] **1.5 Duplicate name.** Add another user with the same first and last name.
  *Expected:* the preview says the name is taken, and the username gets a number
  (for example `nikhils2`).
- [ ] **1.6 Coordinator and leadership accounts.** Create a **Care coordinator** with
  department Cardiology, and a **Leadership** user.
  *Expected:* the Password column shows "Temporary: not yet changed" for the new users.
- [ ] **1.7 Resend.** Select **Resend sign-in details** on one new user.
  *Expected:* a new email arrives, and the older temporary password stops working.
- [ ] **1.8 Deactivate.** Deactivate one test user, then try to sign in as them.
  *Expected:* sign-in is refused. Activate them again.

## 2. A new user's first sign-in

Use the username and temporary password from the email (step 1.4).

- [ ] **2.1** Sign in with the **username** and the temporary password.
  *Expected:* only the **Set your password** screen appears. There is no menu, and typing
  `/patients` in the address bar still shows this screen.
- [ ] **2.2** Try a weak password such as `short`.
  *Expected:* the rules stay unticked and the button stays disabled.
- [ ] **2.3** Set a strong password, for example `Cardio-Heart-2026`.
  *Expected:* the app opens and the guide starts. The top bar shows your **department**
  (for example "Cardiology") rather than "Clinician".
- [ ] **2.4** Sign out and sign in again, this time with your **email** and the new password.
  *Expected:* you go straight in. The old temporary password no longer works.
- [ ] **2.5** **Password** in the top bar lets you change it again.

## 3. Clinician — admit, assess, plan

Sign in as **drrao**, or as the Cardiology clinician you created.

- [ ] **3.1 New admission.** Select **+ New admission**.
  - Fill in the name, sex and age band, and department Cardiology.
  - Choose diagnosis chip **428 Heart failure**.
  - Set inpatient stays in the past year to 3 and length of stay to 6.
  - Set "Diabetes medicine changed" to Yes and insulin to Increased.
  - Leave the MRN empty.

  *Expected:* the patient record opens. A toast shows the risk, for example
  "high risk, 18.9%". The MRN is generated as `P1001` and the encounter is `ENC1001`.
- [ ] **3.2 Second patient.** Admit a lower-risk patient: no prior stays, length of stay 2,
  diagnosis 715.
  *Expected:* a lower score and band.
- [ ] **3.3 Risk and explanation.** Open the **Risk prediction** and **Explainable AI** tabs.
  *Expected:* the probability, "× baseline", confidence, model version and timestamp.
  Factors raising and lowering the score are specific to this patient, labelled
  "path-based (SHAP-style approximation)".
- [ ] **3.4 Medical history and demographics tabs** show what you entered.
- [ ] **3.5 Plan.** Open **Intervention plan**, then **Generate plan**.
  *Expected:* the actions match the band, for example High gets medication reconciliation, a
  48-hour call, an appointment and a home visit. Each action shows **Why** (the band, the
  driver or the medication flag). All are "Awaiting clinician approval".
- [ ] **3.6 Reject with reason.** Select **Reject plan** without choosing a reason.
  *Expected:* the button stays disabled. Cancel.
- [ ] **3.7 Modify.** Select **Modify plan**, edit one action, remove one and add "Dietitian
  phone consult", then save.
  *Expected:* the status is **Modified**. Admin → Audit history shows the before/after
  difference.
- [ ] **3.8 Review queue** (second patient). Open **Review queue**, select the patient and
  **Approve plan**.
- [ ] **3.9 Readiness rules.** Open **Clinical review** and choose **Not fit for discharge**.
  *Expected:* Save is disabled until you type a reason.
  Save it with "Requires continued inpatient observation".
  *Expected:* the patient stays admitted and nothing appears on the coordinator worklist.
  This is the P1025 judge scenario.
- [ ] **3.10 Fit with open checklist.** For the first patient, choose **Fit for discharge**
  with checklist items still open and no reason.
  *Expected:* an error lists the open items. Mark the items **done** (or add a reason), then
  save.
- [ ] **3.11 Discharge.** Select **Discharge patient** and confirm.
  *Expected:* the status is Discharged, and the approved activities now have due dates and
  are assigned to a coordinator.
- [ ] **3.12 Readmission.** Select **+ New admission** with the same MRN (`P1001`) while the
  patient is discharged.
  *Expected:* it is accepted as a readmission, and the **Encounters** tab shows two stays.
  The same MRN while still admitted is refused.

## 4. Care coordinator — follow up

Sign in as **coordanita**, or as the Cardiology coordinator you created.

- [ ] **4.1 Dashboard.** It shows assigned patients and pending activities. Select each card.
  *Expected:* the worklist opens with the matching filter, and the counts agree.
- [ ] **4.2 Worklist.** The discharged patient is listed. The not-fit patient from 3.9 is
  **not**.
- [ ] **4.3 Care plan.** Open the patient, then **Start** an activity, and **Mark completed**
  on another.
- [ ] **4.4 Cancel needs a reason.** Select **Cancel** on an activity.
  *Expected:* the confirm button is disabled until you type a reason.
- [ ] **4.5 Follow-up call with escalation.** Select **Record follow-up call**.
  - Set contact to successful.
  - Patient feedback: "I am experiencing difficulty breathing."
  - Tick the symptom chip **breathless**, tick **Escalate to the clinical team**, choose AMBER.
  - Save.

  *Expected:* an escalation card appears (**Open**) and the call is in the follow-up history.
- [ ] **4.6 Reassign** an activity to another coordinator with the **Reassign to…** dropdown.

## 5. Clinician — respond to the escalation

- [ ] **5.1** As the clinician, the top bar shows **"1 new"**, and the dashboard shows 1 open
  escalation. Select the card.
- [ ] **5.2** **Acknowledge**.
  *Expected:* the status is **Under review**, with who acknowledged it and when.
- [ ] **5.3** **Record assessment and resolve**: choose "Bring forward the appointment" and
  add a note.
  *Expected:* **Resolved**. The patient's original words are unchanged, and the escalated
  activity returns to "In progress" for the coordinator.

## 6. Admin — Time Machine (test the 30 days after discharge)

Sign in as **admin**, then open **Time Machine**.

- [ ] **6.1** Select **+7 days**.
  *Expected:* a yellow "SIMULATED TIME" banner appears on every screen and for every role.
- [ ] **6.2** As the coordinator, refresh the dashboard.
  *Expected:* **Overdue activities** is above 0, and overdue items show in red. Overdue is
  never counted as completed.
- [ ] **6.3** Raise a new AMBER escalation (4.5). Without acknowledging it, enter **3** in
  Custom (hours) and select **Move forward**. AMBER must be acknowledged within 2 hours
  (RED within 10 minutes).
  *Expected:* the escalation shows "SLA passed".
- [ ] **6.4** Select **+31 days**. As the clinician, open the discharged patient →
  **Follow-up history** → **Verified 30-day outcome**, choose "Not readmitted within
  30 days" and select **Record outcome**.
- [ ] **6.5** Select **Back to real time**.
  *Expected:* the banner disappears.

## 7. Leadership — performance

Sign in as **leader**.

- [ ] **7.1 Overview.** The verified 30-day readmission rate uses **only** recorded outcomes
  ("x of 1 verified"). Outcomes not yet verified are shown separately and never counted.
- [ ] **7.2 KPI cards.** Select each card.
  *Expected:* it scrolls to the department rates, predicted vs actual or intervention
  completion, or opens Escalations (read-only).
- [ ] **7.3 Model performance** shows the confusion matrix, ROC-AUC, precision, recall, F1,
  accuracy and calibration, labelled as offline test results.
- [ ] **7.4 Threshold tuner.** Move the slider and select **Save bands**.
  *Expected:* the readouts change. The saved setting applies to new scores only and is
  recorded in the audit history.

## 8. Admin — data import and audit

- [ ] **8.1** **Patients and import**: select **Download template**, add two rows (one with
  a department that doesn't exist) and upload it.
  *Expected:* 1 accepted and 1 rejected, with the row number and reason.
- [ ] **8.2** **Audit history**: every action above is listed (who, what, when), and you can
  filter by user and activity. Select **Verify chain**.
  *Expected:* "Chain intact".
- [ ] **8.3** **Dashboard**: all counts now reflect what you did, and the Getting started
  checklist has gone.

## 9. Department scoping and permissions

- [ ] **9.1** As the **Cardiology** clinician, the Patients list shows Cardiology patients
  only. **New admission** is locked to Cardiology.
- [ ] **9.2** Admit a patient to General Medicine as **drrao** (all departments).
  *Expected:* the Cardiology clinician cannot see that patient.
- [ ] **9.3** As the **coordinator**, a patient record has no Approve, Reject or Discharge
  buttons.
- [ ] **9.4** As **leadership**, there are no patient-editing screens.

## 10. Mobile

- [ ] **10.1** Open the app at phone width (DevTools device toolbar, 360 px).
  *Expected:* the menu sits behind **☰ Menu**, KPI cards show two per row, there is no
  sideways scrolling, and the guide's popup sits at the bottom of the screen.

---

### Where things live

| What | Where |
|---|---|
| Live email on localhost | `EMAIL_MODE=smtp` in `backend/.env` (sends from defineservice3@gmail.com) |
| Deployed site | `EMAIL_MODE=manual`: the admin types or generates the temporary password and hands it over |
| Reset to the 4 accounts | `python -m app.reset_data --yes` (backend, API stopped) |
| 48-patient demo data instead | `python -m app.demo_seed` (after a reset; adds the default departments) |
