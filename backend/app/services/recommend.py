"""PRD Module 7: deterministic intervention recommendations.

Every action is linked to the patient's actual risk band, drivers or medication flags.
No LLM. Nothing here diagnoses, prescribes, alters dosages or authorises care; all
actions are proposals that a clinician must approve.
"""
from __future__ import annotations

from app.models import RiskPrediction

# intervention_type -> (description, due days after discharge)
CATALOGUE: dict[str, tuple[str, int]] = {
    "medication_reconciliation": ("Medication reconciliation before discharge", 0),
    "medication_review": ("Medication review where indicated", 3),
    "follow_up_call_48h": ("Follow-up call within 48 hours", 2),
    "follow_up_call_7d": ("Follow-up call within 7 days", 7),
    "follow_up_appointment": ("Follow-up appointment within 7 days", 7),
    "appointment_confirmation": ("Appointment confirmation", 5),
    "home_visit": ("Home visit, if clinically appropriate", 5),
    "patient_education": ("Patient education on warning signs and medicines", 1),
    "standard_instructions": ("Standard discharge instructions", 0),
    "routine_follow_up": ("Routine follow-up", 14),
    # Only added when the AI cites an uploaded hospital protocol (never by the rules alone)
    "pharmacist_call_48h": ("48-hour pharmacist call to review medicines", 2),
    "home_nurse_visit": ("Home nurse visit", 3),
    "lab_check_7d": ("7-day lab check", 7),
}
PROTOCOL_ONLY = {"pharmacist_call_48h", "home_nurse_visit", "lab_check_7d"}

BY_BAND = {
    "HIGH": ["medication_reconciliation", "follow_up_call_48h", "follow_up_appointment",
             "home_visit"],
    "MEDIUM": ["medication_review", "follow_up_call_7d", "appointment_confirmation",
               "patient_education"],
    "LOW": ["standard_instructions", "routine_follow_up"],
}

# Which model drivers make an action more relevant (for the rationale shown to clinicians)
DRIVER_LINKS = {
    "follow_up_call_48h": ["number_inpatient", "number_emergency", "time_in_hospital"],
    "follow_up_call_7d": ["number_inpatient", "number_emergency", "time_in_hospital"],
    "follow_up_appointment": ["number_outpatient", "primary_diag_group", "number_diagnoses"],
    "appointment_confirmation": ["number_outpatient", "primary_diag_group"],
    "home_visit": ["age_mid", "number_inpatient", "admission_source"],
    "patient_education": ["a1c_result", "glucose_serum", "diabetes_med"],
    "medication_reconciliation": ["num_medications", "med_change", "insulin"],
    "medication_review": ["num_medications", "med_change", "insulin"],
}

MED_ACTIONS = {"medication_reconciliation", "medication_review"}


def recommend(pred: RiskPrediction) -> list[dict]:
    band = pred.band if pred.band in BY_BAND else "LOW"
    raising = [d for d in (pred.drivers_json or []) if d["contribution"] > 0]
    flags = pred.medication_flags_json or []
    actions = list(BY_BAND[band])

    # Medication flags add a medication action even below High
    if flags and not MED_ACTIONS & set(actions):
        actions.insert(0, "medication_review")
    # Medium-band medication review only when indicated
    if band == "MEDIUM" and not flags and "medication_review" in actions:
        actions.remove("medication_review")

    out = []
    for key in actions:
        desc, due = CATALOGUE[key]
        reasons = [f"{band.title()} risk band (prototype band, not clinically validated)"]
        linked = [d for d in raising if d["feature"] in DRIVER_LINKS.get(key, [])][:2]
        reasons += [f"Driver: {d['label']} ({d['value']})" for d in linked]
        if key in MED_ACTIONS and flags:
            reasons += [f"Flag: {f['text']}" for f in flags[:2]]
        out.append({"intervention_type": key, "description": desc, "due_offset_days": due,
                    "rationale": _fit("; ".join(reasons))})
    return out


RATIONALE_MAX = 300  # Intervention.rationale is String(300); Postgres rejects longer values


def _fit(text: str, limit: int = RATIONALE_MAX) -> str:
    if len(text) <= limit:
        return text
    return text[: limit - 1].rsplit(" ", 1)[0].rstrip(";, ") + "…"
