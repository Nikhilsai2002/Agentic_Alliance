# CAREGUARD AI

## Complete Product Requirements Document (PRD), Technical Design and Claude Build Specification

**Project:** AI Hospital Readmission Risk Prediction & Care Coordination
Assistant\
**Prototype window:** 6:00 PM--6:00 AM (12 hours)\
**Frontend:** React.js + Vite\
**Backend:** Python FastAPI\
**Machine learning:** Scikit-learn (Random Forest and Logistic
Regression baseline)\
**Explainability:** SHAP where feasible, with a clearly labelled
fallback\
**Generative AI:** Optional LLM integration with deterministic fallback\
**Database:** SQLite for the overnight prototype, using SQLAlchemy for
PostgreSQL portability\
**Dataset:** UCI Diabetes 130-US Hospitals dataset\
**Source control:** GitHub

------------------------------------------------------------------------

# 1. Product overview

## 1.1 Product name

**CareGuard AI -- Intelligent Hospital Readmission Prevention & Care
Coordination Platform**

## 1.2 Product vision

CareGuard AI helps hospital teams identify patients who may be
readmitted within 30 days after discharge, understand the factors
contributing to the model's prediction, prepare proposed preventive-care
interventions, obtain clinician review, coordinate post-discharge
activities, and record the actual outcome.

The product is not merely a readmission prediction dashboard. It is a
closed-loop workflow spanning hospitalization, pre-discharge assessment,
clinician review, discharge, post-discharge coordination, escalation,
and 30-day outcome evaluation.

## 1.3 Problem

Hospitals lose time and resources when patients return soon after
discharge. Clinical teams may rely on manual reviews and fragmented
records to identify patients who need additional support. This can
result in late identification, inconsistent follow-up, missed medication
reviews, untracked activities, and limited visibility into outcomes.

## 1.4 Product objectives

1.  Ingest relevant patient and encounter information.
2.  Predict the probability of readmission within 30 days after
    discharge.
3.  Explain the factors contributing to each prediction.
4.  Prioritize patients for clinical review and care coordination.
5.  Propose interventions based on model explanations and approved
    hospital guidance.
6.  Require clinician review of high-risk flags and intervention plans.
7.  Track assigned post-discharge activities.
8.  Escalate concerning patient updates to clinical staff.
9.  Record verified readmission outcomes.
10. Show hospital and model-performance analytics.

**Important:** The prototype is a decision-support demonstration, not a
clinically validated medical device. Predictions and suggested
interventions must not independently determine discharge, diagnosis,
treatment, or readmission.

------------------------------------------------------------------------

# 2. Core clinical workflow and business rules

## 2.1 When does the application start?

The workflow begins while a patient is hospitalized. The model is run
before discharge using only information available at the prediction
time. If the patient is discharged, the application activates a 30-day
post-discharge monitoring workflow.

There are two separate decisions:

### A. Clinical discharge readiness

The treating clinician determines whether the patient is medically fit
for discharge. Possible states:

-   `PENDING_ASSESSMENT`
-   `FIT_FOR_DISCHARGE`
-   `NOT_FIT_FOR_DISCHARGE`
-   `DISCHARGE_POSTPONED`

If the patient is not fit, they remain in the hospitalization/treatment
workflow. They must not enter the post-discharge follow-up queue. The
clinician can reassess later.

### B. Readmission risk prediction

The ML model estimates the probability of readmission within 30 days
after discharge. A high score does **not** mean that the patient must
remain in hospital. The clinician independently determines discharge
readiness.

## 2.2 End-to-end lifecycle

1.  **Admission and data collection:** Register patient and create an
    encounter. Collect demographics, diagnoses, medication information,
    admission history, and other relevant data.
2.  **Pre-discharge scoring:** When appropriate, score the encounter
    using information available at that time.
3.  **Explainability:** Generate patient-specific model explanations.
4.  **Recommendation:** Generate proposed interventions using
    transparent rules and approved guidance; optionally use an LLM to
    phrase them clearly.
5.  **Clinical review:** Clinician reviews the risk flag, explanations,
    discharge readiness, and intervention plan. They may approve,
    modify, or reject the plan.
6.  **Discharge:** Only the authorized clinical workflow records
    discharge. On discharge, activate the 30-day monitoring case and
    approved tasks.
7.  **Post-discharge coordination:** Coordinators perform and record
    calls, medication reviews, appointments, and other approved
    activities.
8.  **Escalation:** Concerning patient-reported information is referred
    to a clinician. Emergency symptoms must follow hospital-approved
    emergency instructions; the app must not delay urgent care.
9.  **Readmission:** If a patient returns, create a new encounter and
    link it to the original discharge encounter.
10. **Outcome evaluation:** At the end of the 30-day window, record
    `READMITTED`, `NOT_READMITTED`, or `UNKNOWN/UNVERIFIED`.

Intervention completion and readmission outcome are separate facts.
Completing interventions does not prove that readmission was prevented.
Some readmissions may be clinically necessary and not avoidable.

## 2.3 Encounter-centric design

A patient can have multiple hospital encounters. Use a unique
`patient_id` and a unique `encounter_id` for every admission. Each
discharge encounter has its own prediction history, intervention plan,
monitoring window, and outcome.

------------------------------------------------------------------------

# 3. User roles and feature counts

The prototype has four primary authenticated roles. Patient-facing
content is generated for the patient but does not require a patient
login in the MVP.

## 3.1 Hospital Administrator --- 8 role-specific features

1.  View hospital-wide dashboard.
2.  View patient admission and discharge statistics.
3.  View department statistics.
4.  Manage departments.
5.  Manage user accounts.
6.  Assign roles and departments.
7.  View system activity and audit history.
8.  View intervention and readmission analytics.

## 3.2 Clinician / Doctor --- 9 role-specific features

1.  View assigned patients and encounters.
2.  View patient medical and encounter history.
3.  View ML risk score and category.
4.  View patient-specific risk drivers.
5.  View proposed interventions.
6.  Set discharge readiness.
7.  Approve, reject, or modify intervention plans.
8.  Add clinical comments and review history.
9.  Request reassessment when relevant pre-discharge data changes.

## 3.3 Care Coordinator / Nurse --- 9 role-specific features

1.  View prioritized discharged-patient worklist.
2.  View clinician-approved intervention plans.
3.  View assigned follow-up tasks.
4.  Record follow-up calls and attempts.
5.  Update medication-review status.
6.  Track appointments and home visits.
7.  Record patient feedback and concerns.
8.  Escalate concerning updates to clinicians.
9.  Track pending, completed, and overdue activities.

## 3.4 Hospital Management / Leadership --- 5 role-specific features

1.  View department-wise readmission trends.
2.  View verified 30-day readmission rates.
3.  Compare predicted and actual outcomes.
4.  View intervention completion statistics.
5.  View model performance and prediction trends.

**Total: 31 role-specific features**, excluding shared platform
capabilities such as login, navigation, notifications, and audit
infrastructure.

## 3.5 Patient-facing output

Generate a plain-language discharge summary containing approved
information:

-   Discharge diagnosis from the clinical record.
-   Medication instructions copied from approved records.
-   Follow-up appointments.
-   Clinician-approved care instructions.
-   Warning signs and contact instructions from approved hospital
    guidance.

The LLM may simplify wording but must not invent diagnoses, medication
names, dosages, or clinical instructions.

------------------------------------------------------------------------

# 4. Functional modules

## Module 1 --- Authentication and role-based access

-   Login and logout.
-   Demo accounts for each role.
-   Role-specific navigation.
-   Backend authorization on every protected endpoint.
-   Show current user and role.
-   Restrict users to permitted departments/records where applicable.

For the overnight demo, simple authentication is acceptable, but do not
rely only on hiding frontend buttons. Enforce role checks in the backend
too.

## Module 2 --- Patient and encounter management

Patient fields should include:

-   Patient ID/code.
-   Demo patient name or pseudonym.
-   Age and gender where available.
-   Contact details only for synthetic records.
-   Department.
-   Created timestamp.

Encounter fields should include:

-   Encounter ID/code.
-   Patient ID.
-   Admission and discharge dates.
-   Admission type/source.
-   Diagnosis information.
-   Medication information.
-   Length of stay.
-   Previous inpatient, emergency, and outpatient visit counts.
-   Number of diagnoses and medications.
-   Hospitalization status.
-   Discharge readiness and reason.
-   Monitoring status.

Features: - Search and filter patients. - View patient details. - View
encounter history. - Create a new encounter. - Import CSV records. -
Clearly identify synthetic demonstration records.

## Module 3 --- Data ingestion

-   CSV upload.
-   Required-column validation.
-   Missing-value handling.
-   Categorical and numeric type validation.
-   Import summary with accepted/rejected row counts.
-   Store imported data in SQL.
-   Provide a sample CSV template.
-   Score only records with the required model features.

## Module 4 --- ML readmission risk prediction

Use the UCI Diabetes 130-US Hospitals dataset:

https://archive.ics.uci.edu/dataset/296/diabetes+130-us+hospitals+for+years+1999-2008

Train at least one real model. Recommended approach:

-   Logistic Regression as a baseline.
-   Random Forest as the primary prototype candidate.
-   XGBoost only if installation and time permit.

Target transformation:

  Original dataset value   Binary target
  ------------------------ -------------------------------------
  `<30`                    1 --- readmitted within 30 days
  `>30`                    0 --- not readmitted within 30 days
  `NO`                     0 --- no recorded readmission

Potential features, subject to availability and timing: - Age. -
Gender. - Admission type and source. - Length of stay. - Previous
inpatient visits. - Previous emergency visits. - Previous outpatient
visits. - Number of diagnoses. - Number of medications. - Relevant
diagnosis and medication features.

ML requirements: 1. Exclude the target from model inputs. 2. Exclude
identifiers that do not represent generalizable clinical predictors. 3.
Exclude any information unavailable at the intended prediction time. 4.
Handle missing values. 5. Encode categorical features. 6. Use a
reproducible train/test split; where possible, separate by patient to
reduce leakage between encounters. 7. Evaluate the positive readmission
class, not just overall accuracy. 8. Save the complete preprocessing and
model pipeline. 9. Save model version and evaluation metrics. 10. Expose
prediction through FastAPI.

Return: - Probability. - Risk category. - Model version. - Prediction
timestamp. - Prediction stage.

Prototype risk thresholds (configurable, not clinically validated): -
High: probability \>= 0.70. - Medium: 0.40 \<= probability \< 0.70. -
Low: probability \< 0.40.

These thresholds are demonstration settings and must be clearly labelled
as such.

## Module 5 --- Explainable AI

Use SHAP where feasible to provide local, patient-specific explanations.

Show: - Factors contributing toward higher predicted risk. - Factors
contributing toward lower predicted risk. - Relative contribution
visualization. - Plain-language summary.

Do not present global feature importance as an individual patient's
explanation. If SHAP cannot be installed or integrated, provide a
clearly labelled approximation using available model-specific feature
contributions. Never fabricate feature contributions.

## Module 6 --- Risk prioritization

Prioritize operational work based on: 1. Predicted readmission
probability/category. 2. Discharge readiness. 3. Whether clinician
review is pending. 4. Whether approved interventions are overdue. 5.
Whether a clinical escalation is open.

Do not put patients who are not fit for discharge into the
post-discharge coordinator queue. Keep them in the inpatient/clinical
review workflow.

## Module 7 --- Intervention recommendation engine

Use deterministic rules as the reliable baseline. An LLM may phrase the
recommendations using the risk drivers and approved hospital guidance.

Possible examples, subject to clinician review:

**High risk** - Clinician review. - Medication reconciliation. - Early
follow-up call. - Follow-up appointment. - Home visit if clinically
appropriate.

**Medium risk** - Medication review where indicated. - Follow-up call. -
Appointment confirmation. - Patient education.

**Low risk** - Standard discharge instructions. - Routine follow-up.

Recommendations must be linked to actual patient data and the applicable
approved guidance. The LLM must not diagnose, prescribe, alter dosages,
or authorize care.

## Module 8 --- Clinician review

Dedicated review queue showing: - Patient and encounter details. -
Discharge readiness. - Risk probability and category. - Individual risk
explanations. - Proposed intervention plan. - Prediction timestamp and
model version.

Actions: - Approve plan. - Reject plan with reason. - Modify plan. - Add
clinical comments. - Mark fit/not fit for discharge. - Postpone
discharge. - Request reassessment.

Record clinician identity, timestamp, decision, comments, original plan,
and modified plan. High-risk flags and intervention plans require
clinician review before activation.

## Module 9 --- Care coordination worklist

Display: - Patient/encounter identifier. - Department. - Risk category
and probability. - Discharge date. - Assigned coordinator. - Next due
date. - Pending intervention count. - Current task status.

Filters: - Risk category. - Department. - Assigned coordinator. -
Pending. - Overdue. - Completed. - Escalated.

## Module 10 --- Intervention and follow-up tracking

Intervention types: - Follow-up call. - Medication review. -
Appointment. - Home visit. - Patient education.

Suggested statuses: - Recommended. - Awaiting clinician approval. -
Approved. - Assigned. - In progress. - Completed. - Overdue. -
Rejected. - Cancelled.

For each call, record: - Date and attempt number. - Contact
successful/unsuccessful. - Patient feedback. - Symptoms or concerns
reported. - Next action. - Next follow-up date. - Coordinator comments.

Concerning symptoms must be escalated to the clinical team. Record
escalation status and clinician assessment. Do not let the AI
independently decide whether readmission is required.

## Module 11 --- Discharge summary

Generate a patient-friendly summary using approved encounter data: -
Admission and discharge dates. - Diagnosis from approved records. -
Medication instructions from approved records. - Appointments. -
Clinician-approved instructions. - Approved warning signs and contact
instructions.

Offer English first. Regional language support is optional. Provide
print/download only if time permits.

## Module 12 --- Hospital analytics

KPI cards: - Patients processed. - Patients currently hospitalized. -
Patients awaiting discharge assessment. - High/medium/low predicted-risk
counts. - Patients awaiting clinician review. - Approved intervention
plans. - Pending and overdue follow-ups. - Completed interventions. -
Verified 30-day readmissions.

Charts: - Readmission outcomes by department. - Risk distribution. -
Predicted versus actual outcomes. - Intervention completion trends. -
Follow-up completion rates. - Monthly trends where enough dated data
exists.

Clearly distinguish predictions from verified outcomes and synthetic
demonstration data.

## Module 13 --- Model monitoring

Display: - Model name and version. - Training dataset. - Training
timestamp. - Number of predictions. - Accuracy. - Precision. - Recall. -
F1-score. - ROC-AUC. - Confusion matrix.

These are offline evaluation metrics unless a properly labelled live
evaluation process is implemented. Do not imply that a small demo
dataset establishes clinical validity.

## Module 14 --- Notifications and escalation

In-app notifications for: - New high-risk patient. - Pending clinician
review. - Approved plan ready for assignment. - Overdue follow-up. -
Clinical escalation. - Completed intervention.

SMS, WhatsApp, and email are future enhancements, not MVP dependencies.

## Module 15 --- Audit history

Record: - Prediction created/updated. - Discharge readiness changed. -
Plan approved/rejected/modified. - Intervention assigned. - Follow-up
completed. - Escalation created/resolved. - Readmission outcome
recorded.

Each event should include user, timestamp, encounter, action, and
relevant old/new values or comments.

------------------------------------------------------------------------

# 5. Screens and navigation

Use a professional, responsive enterprise healthcare design with a left
sidebar and top navigation.

Suggested navigation: 1. Overview. 2. Patients. 3. Risk Assessment. 4.
Clinician Review. 5. Care Coordination. 6. Follow-up Tracking. 7.
Discharge Summaries. 8. Hospital Analytics. 9. Model Monitoring. 10.
User Management. 11. Audit History. 12. Settings.

Show only relevant navigation items for each role.

## Required screens

### 1. Login

-   Branding.
-   Email/password.
-   Demo role accounts.
-   Login action.

### 2. Hospital Overview

-   KPI cards.
-   Department statistics.
-   Risk distribution.
-   Pending approvals.
-   Follow-up status.
-   Readmission analytics.

### 3. Patient Directory

-   Search and filters.
-   Patient table.
-   Add patient.
-   CSV import.
-   Patient details navigation.

### 4. Patient Details

Tabs or sections: - Overview. - Demographics. - Medical history. -
Encounters. - Risk prediction. - Explainable AI. - Intervention plan. -
Clinical review. - Follow-up history. - Discharge summary.

### 5. Risk Assessment

-   Patient worklist.
-   Risk percentage/category.
-   Risk drivers.
-   Prediction timestamp.
-   Score/reassess action.
-   Filters and sorting.

### 6. Clinician Review

-   Pending review queue.
-   Discharge readiness.
-   Risk explanation.
-   Intervention plan.
-   Approve/reject/modify.
-   Clinical comments.
-   Decision history.

### 7. Care Coordination

-   Prioritized discharged-patient worklist.
-   Approved tasks.
-   Assignment.
-   Due dates.
-   Pending and overdue status.

### 8. Follow-up Tracking

-   Task list.
-   Call attempts and contact status.
-   Patient feedback.
-   Symptoms/concerns.
-   Escalation.
-   Completion status.

### 9. Discharge Summary

-   Approved patient instructions.
-   Medication information.
-   Appointments.
-   Print/copy option.

### 10. Hospital Analytics

-   Department trends.
-   Readmission statistics.
-   Intervention statistics.
-   Predicted versus actual outcomes.

### 11. Model Monitoring

-   Model metrics.
-   Confusion matrix.
-   Prediction distribution.
-   Model version and training information.

### 12. User Management and Audit

-   Users and roles.
-   Departments.
-   Activity history.

------------------------------------------------------------------------

# 6. Technical architecture

## 6.1 High-level flow

React frontend → FastAPI backend → application services → ML/SHAP/LLM
services → SQL database.

## 6.2 Frontend

Use: - React.js. - Vite. - React Router. - Axios. - Recharts. - Lucide
React. - Tailwind CSS.

Responsibilities: - Role-specific user interface. - Patient and
encounter management. - Risk visualization. - Clinical approval. - Care
coordination. - Analytics.

## 6.3 Backend

Use: - Python. - FastAPI. - Pydantic. - SQLAlchemy. - Pandas. - NumPy.

Responsibilities: - API endpoints. - Authentication and authorization. -
Data ingestion. - Patient/encounter management. - ML prediction. -
Explainability. - Recommendations. - Clinical review. - Follow-up and
outcome management. - Analytics aggregation.

## 6.4 Machine learning

Use Scikit-learn and SHAP where feasible. Save a reproducible model
pipeline and expose it through a service called by FastAPI.

## 6.5 LLM

Use an available LLM API only when credentials are supplied. Store keys
in environment variables. Provide deterministic fallback templates so
the application works without an external LLM.

## 6.6 Database

Use SQLite for rapid local development, with SQLAlchemy models that can
be migrated to PostgreSQL. Persist all workflow actions.

------------------------------------------------------------------------

# 7. Database design

Create these logical tables. Add foreign keys, indexes, timestamps, and
suitable constraints.

## users

-   id
-   name
-   email
-   password_hash
-   role
-   department_id
-   is_active
-   created_at

## departments

-   id
-   department_name
-   description

## patients

-   id
-   patient_code
-   name_or_demo_identifier
-   age
-   gender
-   phone_for_synthetic_demo_only
-   department_id
-   created_at

## encounters

-   id
-   encounter_code
-   patient_id
-   admission_date
-   discharge_date
-   admission_type
-   diagnosis
-   medication_information
-   length_of_stay
-   previous_inpatient_visits
-   previous_emergency_visits
-   previous_outpatient_visits
-   number_of_diagnoses
-   hospitalization_status
-   discharge_readiness
-   discharge_readiness_reason
-   monitoring_status
-   created_at

## risk_predictions

-   id
-   encounter_id
-   model_version
-   predicted_probability
-   risk_category
-   risk_drivers_json
-   prediction_timestamp
-   prediction_stage
-   is_latest

## intervention_plans

-   id
-   encounter_id
-   prediction_id
-   clinician_id
-   approval_status
-   clinician_comments
-   approved_at
-   created_at

## interventions

-   id
-   plan_id
-   encounter_id
-   intervention_type
-   description
-   assigned_coordinator_id
-   due_date
-   status
-   completion_date
-   coordinator_comments
-   created_at

## follow_up_records

-   id
-   intervention_id
-   encounter_id
-   coordinator_id
-   contact_date
-   contact_attempt
-   contact_status
-   patient_feedback
-   symptoms_reported
-   next_action
-   next_followup_date
-   escalation_status
-   comments

## readmission_outcomes

-   id
-   original_encounter_id
-   readmitted
-   readmission_date
-   linked_new_encounter_id
-   verification_status
-   recorded_at

## notifications

-   id
-   user_id
-   encounter_id
-   notification_type
-   message
-   is_read
-   created_at

## audit_logs

-   id
-   user_id
-   encounter_id
-   action
-   old_value
-   new_value
-   comments
-   timestamp

## model_metrics

-   id
-   model_version
-   training_timestamp
-   dataset_name
-   accuracy
-   precision
-   recall
-   f1_score
-   roc_auc
-   confusion_matrix_json

### Data integrity rules

-   One patient can have multiple encounters.
-   One encounter can have multiple risk predictions; preserve history.
-   Each encounter can have one active intervention plan, while
    retaining prior plan history.
-   One plan can have multiple interventions.
-   One intervention can have multiple follow-up records.
-   Each discharge encounter has its own 30-day monitoring window.
-   A later encounter can be linked to the original encounter when it
    represents a readmission.
-   Never overwrite audit history.
-   Keep unknown outcomes separate from verified non-readmission.

------------------------------------------------------------------------

# 8. FastAPI endpoint specification

Use consistent JSON response schemas, validation, status codes, and
error handling.

## Authentication

-   `POST /api/auth/login`
-   `GET /api/auth/me`
-   `POST /api/auth/logout`

## Patients

-   `GET /api/patients`
-   `POST /api/patients`
-   `GET /api/patients/{patient_id}`
-   `PUT /api/patients/{patient_id}`
-   `GET /api/patients/{patient_id}/encounters`
-   `POST /api/patients/import`

## Encounters

-   `GET /api/encounters`
-   `POST /api/encounters`
-   `GET /api/encounters/{encounter_id}`
-   `PUT /api/encounters/{encounter_id}`
-   `PUT /api/encounters/{encounter_id}/discharge-readiness`

## Predictions

-   `POST /api/predictions/score/{encounter_id}`
-   `POST /api/predictions/score-batch`
-   `GET /api/predictions/{encounter_id}`
-   `GET /api/predictions/{encounter_id}/explanations`
-   `GET /api/model/metrics`
-   `GET /api/model/info`

## Recommendations

-   `POST /api/recommendations/{encounter_id}/generate`
-   `GET /api/recommendations/{encounter_id}`

## Clinical review

-   `GET /api/clinical-reviews/pending`
-   `POST /api/clinical-reviews/{plan_id}/approve`
-   `POST /api/clinical-reviews/{plan_id}/reject`
-   `PUT /api/clinical-reviews/{plan_id}/modify`

## Interventions

-   `GET /api/interventions`
-   `POST /api/interventions`
-   `PUT /api/interventions/{intervention_id}`
-   `PUT /api/interventions/{intervention_id}/assign`
-   `PUT /api/interventions/{intervention_id}/status`

## Follow-ups

-   `GET /api/followups`
-   `POST /api/followups`
-   `PUT /api/followups/{followup_id}`
-   `POST /api/followups/{followup_id}/escalate`

## Discharge summaries

-   `GET /api/discharge-summary/{encounter_id}`
-   `POST /api/discharge-summary/{encounter_id}/generate`

## Outcomes

-   `POST /api/outcomes/{encounter_id}`
-   `GET /api/outcomes/{encounter_id}`

## Analytics

-   `GET /api/analytics/overview`
-   `GET /api/analytics/departments`
-   `GET /api/analytics/readmissions`
-   `GET /api/analytics/interventions`
-   `GET /api/analytics/risk-distribution`

## Notifications and audit

-   `GET /api/notifications`
-   `GET /api/audit-logs`

Enforce authorization on the backend. Validate that only authorized
clinicians can change discharge readiness and approve care plans, and
only authorized coordinators can update assigned follow-up activities.

------------------------------------------------------------------------

# 9. ML implementation details

## 9.1 Training workflow

1.  Download and load the UCI dataset.
2.  Inspect columns and target distribution.
3.  Remove invalid records and identifiers from model features.
4.  Transform the target to binary.
5.  Select features available at the intended pre-discharge prediction
    time.
6.  Handle missing values.
7.  Encode categorical columns.
8.  Split training and testing data. Prefer patient-level separation
    where patient identifiers permit it.
9.  Train Logistic Regression baseline.
10. Train Random Forest.
11. Evaluate both models.
12. Select a model based on appropriate metrics and practical
    trade-offs.
13. Save the full preprocessing/model pipeline.
14. Save evaluation metrics and model version.
15. Integrate prediction with FastAPI.

Avoid data leakage. The target, future events, post-discharge
information, and identifiers must not be model inputs. Be especially
careful with features such as discharge disposition or other fields that
may not be available at the exact scoring time. Document the chosen
prediction-time feature set.

## 9.2 Evaluation

Display: - Accuracy. - Precision. - Recall. - F1-score. - ROC-AUC. -
Confusion matrix.

Discuss precision and recall for the positive readmission class.
Accuracy alone is insufficient, especially if classes are imbalanced.

## 9.3 Example API response

``` json
{
  "encounter_id": "ENC1024",
  "probability": 0.76,
  "risk_category": "HIGH",
  "model_version": "1.0",
  "prediction_stage": "PRE_DISCHARGE",
  "risk_drivers": [
    {
      "feature": "previous_inpatient_visits",
      "direction": "increases_predicted_risk"
    },
    {
      "feature": "length_of_stay",
      "direction": "increases_predicted_risk"
    }
  ]
}
```

This is a response schema example, not a hardcoded prediction.

------------------------------------------------------------------------

# 10. LLM and recommendation implementation

Keep the three intelligence responsibilities separate:

1.  **ML model:** calculates readmission probability.
2.  **Explainability service:** identifies model-supported contributing
    factors.
3.  **LLM assistant:** translates verified information into clear
    language and proposes actions grounded in approved guidance.

## Risk explanation prompt

"You are an assistant supporting hospital care coordinators. Use only
the supplied patient information and model explanation. Explain why the
model generated this risk estimate. Do not invent medical facts,
diagnoses, medications, or treatments. Distinguish model predictions
from verified clinical facts. Use clear, concise language."

## Intervention prompt

"You support hospital care coordination. Based only on the supplied
patient information, model explanation, and approved hospital
intervention guidance, draft possible follow-up activities. Do not
diagnose, prescribe, change medication dosages, or authorize discharge.
Clearly mark all actions as proposals requiring clinician review."

## LLM output example

**Explanation:** "The model estimates elevated readmission risk. The
strongest contributing factors in this prediction include multiple
previous inpatient visits and an extended hospital stay."

**Possible actions for clinician review:** 1. Review the discharge plan.
2. Consider medication reconciliation. 3. Consider an early follow-up
call. 4. Confirm an appropriate follow-up appointment.

If the LLM API is unavailable, use deterministic templates based on
verified risk drivers and rules. Do not block the core workflow on LLM
availability.

------------------------------------------------------------------------

# 11. Demo data and scenarios

Create approximately 30--50 synthetic patient/encounter records
across: - Cardiology. - General Medicine. - Endocrinology. -
Neurology. - Pulmonology.

Include these scenarios:

1.  High predicted risk and fit for discharge.
2.  High predicted risk and not fit for discharge.
3.  Medium predicted risk and fit for discharge.
4.  Low predicted risk and fit for discharge.
5.  Discharged patient with pending follow-up.
6.  Discharged patient with completed follow-up.
7.  Discharged patient with overdue follow-up.
8.  Patient reporting concerning symptoms.
9.  Patient escalated to clinician.
10. Patient readmitted within 30 days.
11. Patient completing 30 days without recorded readmission.
12. Patient with unknown/unverified outcome.

Use actual model predictions for records with valid model-compatible
inputs. If a synthetic workflow record lacks the required features,
complete the features or label its risk value as illustrative. Never
present hardcoded scores as actual model predictions.

All demo records and simulated outcomes must be visibly labelled as
synthetic.

------------------------------------------------------------------------

# 12. Recommended repository structure

``` text
careguard-ai/
  frontend/
    src/
      components/
      pages/
      layouts/
      services/
      hooks/
      context/
      utils/
      assets/
      App.jsx
      main.jsx
    package.json

  backend/
    app/
      main.py
      database.py
      models/
      schemas/
      routes/
      services/
      ml/
        train.py
        predict.py
        explain.py
        preprocessing.py
        artifacts/
      ai/
        llm_service.py
        recommendation_service.py
        prompt_templates.py
      utils/
      config.py
    scripts/
      seed_demo_data.py
      import_dataset.py
    requirements.txt

  data/
    raw/
    processed/
    demo/

  docs/
    architecture.md
    api_documentation.md

  .env.example
  .gitignore
  README.md
```

Do not commit API keys, real patient data, local database files
containing sensitive data, or large unneeded dataset artifacts.

------------------------------------------------------------------------

# 13. Strict 12-hour development schedule

Prioritize a connected MVP over optional features. The schedule is a
target, not a reason to skip validation.

  ---------------------------------------------------------------------------------
  Time                    Work                              Expected deliverable
  ----------------------- --------------------------------- -----------------------
  6:00--6:30 PM           Repository, Vite, FastAPI,        Frontend and backend
                          dependencies, database connection start

  6:30--7:30 PM           SQLAlchemy tables, departments,   Patient APIs and seeded
                          users, synthetic records          data

  7:30--9:00 PM           Download dataset, preprocess,     Real model prediction
                          train/evaluate model, save        endpoint
                          pipeline, prediction API          

  9:00--10:00 PM          SHAP/fallback explanations, risk  Explainable risk and
                          bands, recommendations, optional  proposed actions
                          LLM                               

  10:00--11:30 PM         Login, overview, patients,        Connected dashboard
                          patient details, risk worklist    

  11:30 PM--12:30 AM      Discharge readiness, clinician    Working clinical
                          review,                           workflow
                          approval/rejection/modification   

  12:30--1:30 AM          Coordinator worklist, assignment, Working care
                          follow-up records, escalation     coordination

  1:30--2:15 AM           Discharge summary, monitoring,    Patient lifecycle
                          readmission outcomes              completion

  2:15--3:15 AM           Hospital analytics and model      Management dashboard
                          monitoring                        

  3:15--4:15 AM           Integration and end-to-end        Stable connected
                          testing                           workflow

  4:15--5:00 AM           UI polish, responsive checks,     Presentation-ready UI
                          demo scenarios                    

  5:00--5:30 AM           Clean startup test, database      Reproducible prototype
                          persistence, GitHub, README       

  5:30--6:00 AM           Demo rehearsal and presentation   Judge-ready walkthrough
  ---------------------------------------------------------------------------------

If time slips, protect the following in order: 1. Real trained model and
prediction API. 2. Patient-specific explanation. 3. Clinician review and
discharge readiness. 4. Approved intervention creation. 5. Coordinator
follow-up tracking. 6. Outcome recording. 7. Basic analytics. 8. Visual
polish and optional LLM/RAG.

------------------------------------------------------------------------

# 14. Minimum acceptance criteria

## Machine learning

-   [ ] Public dataset used.
-   [ ] At least one model actually trained.
-   [ ] Test metrics available.
-   [ ] Valid patient records can be scored.
-   [ ] Probability and risk category returned.
-   [ ] Model version and timestamp stored.

## Explainability

-   [ ] Patient-specific explanation available.
-   [ ] Explanation tied to the actual prediction.
-   [ ] Explanation understandable to care coordinators.
-   [ ] Fallback labelled honestly if SHAP is unavailable.

## Patient lifecycle

-   [ ] Patient records accessible.
-   [ ] Multiple encounters supported.
-   [ ] Discharge readiness separate from ML risk.
-   [ ] Not-fit patients remain in inpatient workflow.
-   [ ] Discharge activates the monitoring workflow.

## Clinician review

-   [ ] High-risk flags appear in review queue.
-   [ ] Clinician can approve, reject, or modify plans.
-   [ ] Clinical comments stored.
-   [ ] Approval history visible.
-   [ ] Unauthorized users cannot approve plans.

## Care coordination

-   [ ] Approved tasks can be assigned.
-   [ ] Follow-up status can be updated.
-   [ ] Completed and overdue tasks visible.
-   [ ] Patient feedback can be recorded.
-   [ ] Clinical escalation can be initiated.

## Outcomes

-   [ ] Readmission can be recorded.
-   [ ] New encounter can link to original encounter.
-   [ ] 30-day monitoring status maintained.
-   [ ] Unknown outcome differs from verified no-readmission.

## Dashboard

-   [ ] Role-specific navigation works.
-   [ ] Hospital statistics visible.
-   [ ] Department charts work.
-   [ ] Model metrics visible.
-   [ ] Follow-up progress visible.
-   [ ] Synthetic data is labelled.

------------------------------------------------------------------------

# 15. Judge-ready demonstration script

Demonstrate one complete patient journey and one important exception.

## Main patient: P1024

Department: General Medicine\
Admission: November 20\
Proposed discharge: November 25

1.  **Admission:** Show demographics, diagnoses, medications, previous
    admissions, and length of stay.
2.  **Prediction:** Trigger the real model and show its probability,
    risk category, model version, and timestamp.
3.  **Explanation:** Show patient-specific contributing factors.
4.  **Recommendations:** Show proposed clinician-review, medication
    reconciliation, and follow-up actions.
5.  **Clinician review:** Log in as clinician, review the risk and
    readiness, approve the plan, and record discharge when appropriate.
6.  **Coordination:** Log in as coordinator, view assigned tasks, record
    a follow-up call, and update its status.
7.  **Escalation:** Use a separate synthetic patient who reports
    concerning symptoms. Show coordinator escalation and clinician
    assessment.
8.  **Outcome:** Show a separate synthetic readmission case and a
    separate verified no-readmission case. Explain that these are
    simulated outcomes.
9.  **Management:** Show risk distribution, department outcomes,
    intervention completion, and model metrics.

## Exception scenario: P1025 not fit for discharge

Show a patient with a high predicted risk whose clinician marks them
`NOT_FIT_FOR_DISCHARGE`.

Demonstrate that: - The patient remains in the inpatient workflow. - No
post-discharge tasks are activated. - The clinician can reassess
later. - A high model risk score does not itself make the discharge
decision.

------------------------------------------------------------------------

# 16. Business value and impact measures

CareGuard AI is intended to support:

1.  Earlier identification of patients who may need additional care.
2.  More transparent clinical decision support.
3.  Better prioritization of follow-up work.
4.  Improved visibility into task completion and escalation.
5.  More understandable patient discharge information.
6.  Hospital-level insight into readmission outcomes.

Potential long-term benefits include reduced avoidable readmissions,
better bed utilization, improved patient experience, and more efficient
care coordination. These are hypotheses to evaluate, not results to
claim from the prototype.

------------------------------------------------------------------------

# 17. Future enhancements

Do not allow these to delay the MVP:

1.  Regional-language discharge instructions.
2.  Automated SMS/WhatsApp reminders.
3.  Patient-facing mobile application.
4.  Voice-enabled care coordination assistant.
5.  RAG over approved hospital guidelines.
6.  Electronic Health Record integration.
7.  Real-time hospital data ingestion.
8.  Automated outcome verification through hospital integration.
9.  Model drift monitoring.
10. Bed-capacity impact estimation.
11. Advanced explainability visualizations.
12. Multi-hospital support.

------------------------------------------------------------------------

# 18. Safety, privacy, and implementation requirements

1.  The ML model must never make discharge decisions.
2.  The LLM must never override a clinician.
3.  Do not automatically prescribe or modify medication.
4.  High-risk flags and intervention plans require clinician review.
5.  Do not present predictions as confirmed medical facts.
6.  Maintain patient and encounter histories.
7.  Maintain approval and audit records.
8.  Enforce role-based access in the backend.
9.  Use synthetic patient data in the demo.
10. Never commit real patient information to GitHub.
11. Store API keys in environment variables.
12. Label synthetic records and simulated outcomes.
13. Do not claim clinical validity or reduced readmissions without
    evidence.
14. Escalate urgent symptoms according to approved emergency guidance.
15. Keep unknown outcomes separate from verified non-readmissions.
16. Use only information available at the prediction time for model
    scoring.
17. Make it clear that UCI historical diabetes data is not a
    representative validation dataset for every hospital or department.

------------------------------------------------------------------------

# 19. Instructions to Claude --- build execution

Act as a senior full-stack engineer, machine-learning engineer, AI
architect, and product-focused UI/UX designer.

Build the complete CareGuard AI application described in this document.

## Non-negotiable development instructions

1.  Read the full specification before implementation.
2.  Build a functional end-to-end application, not static mockup
    screens.
3.  Use React.js, FastAPI, Python ML libraries, and SQL.
4.  Train an actual model using the specified public dataset.
5.  Connect the trained model to the FastAPI prediction endpoint.
6.  Implement patient-specific explanations.
7.  Implement intervention recommendations.
8.  Implement clinician approval and discharge readiness workflows.
9.  Implement care coordinator task tracking.
10. Implement 30-day outcome recording.
11. Implement role-based frontend navigation and backend authorization.
12. Persist frontend changes in the database.
13. Use synthetic records for demonstration.
14. Make every major visible button functional.
15. Do not use hardcoded statistics as live application data.
16. Provide deterministic fallback when external AI APIs are
    unavailable.
17. Keep code modular and understandable.
18. Provide setup and execution instructions.
19. Test the full patient journey.
20. Prioritize acceptance criteria over optional enhancements.

## Execution order

**Priority 1:** Project setup, database, patient records, and ML
prediction.

**Priority 2:** Explainable AI and intervention recommendations.

**Priority 3:** React dashboard and patient management.

**Priority 4:** Clinician review and discharge readiness.

**Priority 5:** Care coordination and follow-up tracking.

**Priority 6:** Outcome tracking and analytics.

**Priority 7:** UI polish, integration testing, and documentation.

Do not spend excessive time on advanced LLM or RAG functionality before
the core workflow works.

When blocked: - Diagnose the issue. - Implement the simplest reliable
fix. - Retest the affected feature. - Continue with remaining MVP work.

Do not leave placeholder pages for mandatory features. If a feature
cannot be completed, report it honestly and identify what is missing.

## Final deliverables

1.  Complete React frontend.
2.  Complete FastAPI backend.
3.  SQL database implementation.
4.  Trained ML model and preprocessing artifacts.
5.  Risk prediction API.
6.  Explainability service.
7.  Intervention recommendation service.
8.  Clinician approval workflow.
9.  Care coordinator workflow.
10. Follow-up tracking.
11. Readmission outcome management.
12. Hospital analytics dashboard.
13. Synthetic demo dataset.
14. GitHub-ready project structure.
15. README and setup instructions.
16. API documentation.
17. End-to-end test instructions.
18. Judge-ready demo scenario.

**Final instruction:** Deliver a connected working prototype
demonstrating the complete patient journey from hospitalization and
pre-discharge prediction through clinician review, discharge,
post-discharge care coordination, and 30-day outcome evaluation. The
system must support clinical teams without replacing authorized human
clinical decisions.

------------------------------------------------------------------------

**Product:** CareGuard AI\
**Positioning:** AI-powered Hospital Readmission Prevention & Care
Coordination Platform\
**Core value:** Predict Early. Explain Clearly. Coordinate Care. Track
Outcomes.
