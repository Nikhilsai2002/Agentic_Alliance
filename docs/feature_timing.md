# Feature timing (leakage control, spec §7.2)

Every model input, and the moment it is known. Scoring at an earlier stage leaves later
inputs missing (NaN → median imputation, and shown as missing in completeness), never zero.

| Model feature | Source column | Known at | Notes |
|---|---|---|---|
| age_mid | age | Admission | Band midpoint |
| gender | gender | Admission | Unknown rows removed from training |
| admission_type | admission_type_id | Admission | emergency / urgent / elective / unknown |
| admission_source | admission_source_id | Admission | emergency_room / referral / transfer / other |
| number_outpatient, number_emergency, number_inpatient | same | Admission | Prior-year visits |
| primary_diag_group | diag_1 | Admission (working), final pre-discharge | ICD-9 chapter |
| time_in_hospital | same | Pre-discharge | Length of stay at scoring |
| num_lab_procedures, num_procedures, num_medications, number_diagnoses | same | Pre-discharge | Accumulate during stay |
| glucose_serum, a1c_result | max_glu_serum, A1Cresult | Pre-discharge | "not_measured" is its own value |
| med_change, diabetes_med, insulin | change, diabetesMed, insulin | Pre-discharge | |

## Excluded

| Column | Reason |
|---|---|
| readmitted, encounter_id, patient_nbr | Target and identifiers |
| discharge_disposition_id | May not be final at scoring time; used only to remove death/hospice (IDs 11, 13, 14, 19, 20, 21) from the cohort |
| weight, payer_code | Mostly missing |
| race | Not a model input; fairness audit only (U06) |
| 23 medication columns (except insulin) | Used for medication-change radar (U05), not the model |
