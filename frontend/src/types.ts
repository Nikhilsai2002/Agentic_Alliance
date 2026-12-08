export type Band = "HIGH" | "MEDIUM" | "LOW";

export interface RiskBrief {
  prediction_id: number;
  probability: number;
  band: Band;
  times_baseline: number;
  model_version: string;
  stage: string;
  timestamp: string;
  confidence: string | null;
}

export interface EncounterSummary {
  id: number;
  encounter_code: string | null;
  patient: { id: number; mrn: string; full_name: string; sex: string | null; age_band: string | null; is_synthetic: boolean };
  department: { id: number; name: string };
  status: "ADMITTED" | "DISCHARGED";
  readiness: string;
  readiness_label: string;
  readiness_reason: string | null;
  admitted_at: string;
  discharged_at: string | null;
  length_of_stay: number | null;
  attending: string | null;
  risk: RiskBrief | null;
  plan_status: string | null;
  is_synthetic: boolean;
  ward: string | null;
  bed_number: string | null;
  discharge_disposition: string | null;
  attending_id: number | null;
  coordinator: string | null;
  coordinator_id: number | null;
  is_readmission: boolean;
  high_priority: boolean;
  readmission_of_id: number | null;
  evaluated_at: string | null;
  doctor_status: "AWAITING_EVALUATION" | "READY_FOR_REVIEW" | "HELD" | "AWAITING_COORDINATOR" | "APPROVED" | "PLAN_DECIDED";
}

export interface Report {
  id: number;
  patient_id: number;
  encounter_id: number | null;
  kind: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  indexed: boolean;
  passages: number;
  uploaded_by: string | null;
  created_at: string;
  preview: string;
}

export interface Citation { tag: string; title: string; passage: number; text: string }

export interface Intervention {
  id: number;
  plan_id: number;
  encounter_id: number;
  intervention_type: string;
  description: string;
  rationale: string | null;
  due_offset_days: number;
  due_at: string | null;
  scheduled_for: string | null;
  hours_to_due: number | null;
  status: string;
  display_status: string;
  display_label: string;
  overdue: boolean;
  assigned_coordinator_id: number | null;
  assigned_coordinator: string | null;
  completed_at: string | null;
  coordinator_comments: string | null;
}

export interface Plan {
  id: number;
  version: number;
  status: string;
  is_current: boolean;
  clinician: string | null;
  clinician_comments: string | null;
  approved_at: string | null;
  created_at: string;
  interventions: Intervention[];
  guide_text: string | null;
  guide_ai_drafted: boolean;
  translations: Record<string, { text: string; machine: boolean; model: string; at: string }>;
  report_summary: string | null;
  citations: Citation[];
  llm_model: string | null;
  approved_with_changes: boolean | null;
}

export interface Driver {
  feature: string;
  label: string;
  value: string;
  contribution: number;
  direction: string;
  sentence: string;
}

export interface Escalation {
  id: number;
  encounter_id: number;
  encounter_code: string | null;
  patient: { mrn: string; full_name: string } | null;
  department: string | null;
  source: string;
  severity: "RED" | "AMBER" | "GREEN";
  status: string;
  display_status: string;
  reported_concern: string | null;
  raised_by: string | null;
  opened_at: string;
  ack_at: string | null;
  ack_by: string | null;
  sla_ack_minutes: number;
  minutes_open: number;
  sla_breached: boolean;
  assessment: string | null;
  /** What the coordinator does next for the doctor's decision. */
  next_step?: string | null;
  resolution_note: string | null;
  resolved_at: string | null;
}

export interface FollowUp {
  id: number;
  intervention_id: number | null;
  call_at: string;
  attempt_number: number;
  contact_successful: boolean;
  patient_feedback: string | null;
  symptoms: string[];
  next_action: string | null;
  next_follow_up_at: string | null;
  comments: string | null;
  escalation_id: number | null;
  recorded_by: string | null;
}

export interface ReadinessItem { item_key: string; label: string; status: string; owner_role: string; note: string | null; done_at: string | null; done_by: string | null }

/** The stay this one readmits (`of`) and the stay that later readmitted it (`as`). */
export interface ReadmissionLink {
  /** coordinator_block: why the coordinator may not readmit yet (doctor decision / consent). */
  window: { open: boolean; day: number | null; coordinator_block?: string | null };
  recommendation?: ReadmitRecommendation | null;
  of: { id: number; encounter_code: string; discharged_at: string | null; day_after_discharge: number | null } | null;
  as: { id: number; encounter_code: string; status: string; admitted_at: string; day_after_discharge: number | null } | null;
}

/** The doctor's "readmit" decision on an escalation, and the patient's answer. */
export interface ReadmitRecommendation {
  escalation_id: number;
  by: string | null;
  at: string | null;
  note: string | null;
  concern: string | null;
  consent: { agreed: boolean; at: string | null; note: string | null; by: string | null } | null;
}

/** Day N of the 30-day follow-up after discharge and how the plan was closed. */
export interface FollowUpWindow {
  day: number;
  length: number;
  ends_at: string;
  can_complete: boolean;
  closed_at: string | null;
  closure: "completed" | "lost_to_follow_up" | "readmitted" | null;
  closure_label: string | null;
  closure_note: string | null;
}

export interface EncounterDetail extends EncounterSummary {
  demographics: { mrn: string; full_name: string; sex: string | null; age_band: string | null; preferred_language: string; phone: string | null; is_synthetic: boolean };
  medical_history: {
    diagnoses: { code: string; group: string }[];
    number_diagnoses: number | null;
    medications: { name: string; status: string }[];
    num_medications: number | null;
    medication_change: string | null;
    diabetes_medication: string | null;
    prior_year_visits: { inpatient: number | null; emergency: number | null; outpatient: number | null; from_abha?: boolean };
    labs: { hba1c: string; glucose_serum: string; lab_procedures: number | null; procedures: number | null };
    source: string;
  };
  encounters: { id: number; encounter_code: string | null; department: string; status: string; admitted_at: string; discharged_at: string | null; current: boolean }[];
  prediction: (RiskBrief & {
    base_rate: number | null;
    confidence: { level: string; completeness: number; tree_spread: number; review_recommended: boolean; note: string } | null;
    medication_flags: { key: string; text: string }[] | null;
    label: string;
  }) | null;
  prediction_history: RiskBrief[];
  evaluated_at: string | null;
  evaluated_by: string | null;
  care_coordinator: { id: number; full_name: string; username: string; email: string; is_active: boolean; department: string } | null;
  readmission_link?: ReadmissionLink;
  explanation: { label: string; scope_note: string; increases: Driver[]; decreases: Driver[] } | null;
  plan: Plan | null;
  plan_history: { id: number; version: number; status: string; created_at: string }[];
  reviews: { id: number; status: string; reason_code: string | null; comment: string | null; reviewer: string | null; decided_at: string }[];
  readiness_items: ReadinessItem[];
  handover_pending: boolean;
  /** Approved care activities not yet scheduled, done or cancelled (blocks discharge). */
  activities_to_set_up: number;
  follow_up?: FollowUpWindow | null;
  follow_ups: FollowUp[];
  escalations: Escalation[];
  outcome: { status: string; verified_by: string | null; verified_at: string | null; is_simulated: boolean } | null;
  reports: Report[];
  view: "clinical" | "front_desk";
  discharge_summary: {
    status: string;
    note: string;
    guide_text: string | null;
    guide_approved: boolean;
    sections: { your_stay: string; your_medicines: string; follow_up: string[]; warning_signs: string[]; emergency: string };
    medication_flags: string[];
  };
}

export interface WorklistRow extends EncounterSummary {
  next_due: string | null;
  next_activity?: string | null;
  activities?: string[];
  next_due_hours: number | null;
  pending_tasks: number;
  overdue_tasks: number;
  completed_tasks: number;
  escalated: boolean;
  assigned_coordinators: string[];
  follow_up_day?: number | null;
  task_status: string;
}

/** The coordinator's "Today" queue (GET /api/coordination/today). */
export interface TodayBase {
  encounter_id: number;
  encounter_code: string;
  patient: { full_name: string; mrn: string };
  department: string;
  risk: RiskBrief | null;
  day: number;
}
export interface TodayActivity extends TodayBase { activity_id: number; activity: string; activity_type: string; due_at: string; hours_to_due: number }
export interface TodayEscalation extends TodayBase { escalation_id: number; severity: "RED" | "AMBER" | "GREEN"; concern: string | null; opened_at: string; status: string }
export interface TodayReadmit extends TodayBase { recommendation: ReadmitRecommendation }
export interface TodayQueue {
  generated_at: string;
  patients: number;
  counts: Record<"overdue" | "due_today" | "readmit" | "waiting_on_doctor" | "ready_to_close" | "upcoming", number>;
  overdue: TodayActivity[];
  due_today: TodayActivity[];
  readmit: TodayReadmit[];
  waiting_on_doctor: TodayEscalation[];
  ready_to_close: TodayBase[];
  upcoming: TodayActivity[];
}

export interface Department {
  id: number;
  name: string;
  description: string | null;
  is_active: boolean;
  patients: number;
  staff: number;
  bed_count: number | null;
  readmission_cost: number | null;
  avg_readmission_los: number | null;
  occupied_beds: number;
}

/** Front Desk view of a patient record (no risk or clinical plan). */
export interface FrontDeskRecord extends EncounterSummary {
  view: "front_desk";
  readmission_link?: ReadmissionLink;
  demographics: { mrn: string; full_name: string; sex: string | null; age_band: string | null; preferred_language: string; phone: string | null; is_synthetic: boolean; aadhaar: string | null };
  encounters: { id: number; encounter_code: string | null; department: string; status: string; admitted_at: string; discharged_at: string | null; is_readmission: boolean; current: boolean }[];
  reports: Report[];
}

export interface StaffOption { id: number; full_name: string; username: string; department: string }

export interface StaffUser {
  id: number;
  email: string;
  username: string;
  first_name: string | null;
  last_name: string | null;
  password_status: "temporary" | "set";
  temporary_password_expired: boolean;
  full_name: string;
  role: "admin" | "front_desk" | "clinician" | "coordinator" | "leader";
  department_id: number | null;
  department: string;
  is_senior: boolean;
  is_active: boolean;
}

export interface Paged<T> {
  page: number;
  page_size: number;
  total: number;
  items: T[];
}
