import type { Role } from "./auth";
import type { TourStep } from "./components/Tour";

const guideStep: TourStep = {
  target: "guide",
  title: "Replay this guide any time",
  body: "Select Guide in the top bar to walk through these steps again.",
};

export function tourSteps(role: Role, name: string): TourStep[] {
  const first = name.split(" ")[0];
  switch (role) {
    case "admin":
      return [
        { route: "/admin", title: `Welcome, ${first}`, body: "As Admin you manage the application: departments, user accounts for all four roles, patient import and the audit history. You do not make treatment decisions. This short guide shows you around." },
        { route: "/admin", target: "getting-started", title: "Getting started", body: "On a new system, follow these steps: add departments, create staff accounts, then admit the first patient. The checklist ticks itself as you go." },
        { route: "/admin", target: "kpis", title: "Hospital at a glance", body: "Live counts from the database. Select any card to open the list behind the number, already filtered." },
        { route: "/admin/departments", target: "add-department", title: "Departments", body: "Add, edit or deactivate departments. Inactive departments cannot receive imported patients." },
        { route: "/admin/users", target: "add-user", title: "Create accounts", body: "Create users for any of the four roles: Admin, Clinician, Care coordinator or Leadership. Give staff a department to limit what they see." },
        { route: "/admin/users", target: "users-table", title: "Manage users", body: "Edit a user's role or department, reset a password, or deactivate an account. Every change is recorded in the audit history." },
        { route: "/patients", target: "import", title: "Import patients", body: "Upload a CSV using the template. Good rows are imported and scored; rows with problems are listed with their row number and reason." },
        { route: "/admin/audit", target: "verify-chain", title: "Audit history", body: "See who did what and when. Verify chain checks that no entry has been edited or deleted since it was written." },
        { route: "/admin/time-machine", title: "Time Machine (testing)", body: "Move the application's clock forward to test overdue activities, escalation response times and 30-day outcomes without waiting days." },
        guideStep,
        { title: "You're ready", body: "Start with Getting started on your dashboard: add departments, then staff accounts." },
      ];
    case "clinician":
      return [
        { route: "/clinician", title: `Welcome, ${first}`, body: "You are the decision-maker. CareGuard shows each patient's predicted readmission risk, the reasons behind it and a proposed plan. Nothing reaches coordinators until you approve it." },
        { route: "/clinician", target: "kpis", title: "Your patients at a glance", body: "High-risk patients, pending reviews, discharge assessments and open escalations. Select a card to open that filtered list." },
        { route: "/admissions/new", title: "Admit a patient", body: "Use New admission to add a patient. When you save, the model scores their readmission risk straight away." },
        { route: "/clinician", target: "pending-reviews", title: "Plans waiting for you", body: "Highest predicted risk first. Select a row to open the full patient record." },
        { route: "/reviews", target: "review-queue", title: "Review queue", body: "Open a plan to approve it, modify it (changes are recorded as a before/after difference) or reject it with a reason." },
        { route: "/reviews", title: "The patient record", body: "Each record has ten tabs: overview, demographics, medical history, encounters, risk prediction, explainable AI, intervention plan, clinical review, follow-up history and discharge summary. Discharge readiness is your separate decision; the risk score never changes it." },
        { route: "/patients", target: "patient-filters", title: "Find any patient", body: "Search by name or MRN and filter by status, risk, readiness, plan or department." },
        { route: "/escalations", target: "escalation-filters", title: "Escalations", body: "Concerns reported after discharge. Acknowledge them, then record your assessment to resolve them. The patient's original words are always kept." },
        guideStep,
        { title: "You're ready", body: "Start with your pending reviews." },
      ];
    case "coordinator":
      return [
        { route: "/coordinator", title: `Welcome, ${first}`, body: "You make sure approved care plans are carried out after discharge: calls, appointments and follow-ups. You do not change predictions or make clinical decisions." },
        { route: "/coordinator", target: "kpis", title: "Your work at a glance", body: "Pending, overdue and completed activities, and escalated cases. Select a card to open the worklist with that filter." },
        { route: "/coordinator", target: "overdue", title: "Overdue first", body: "Activities whose due date has passed. Overdue is never counted as completed." },
        { route: "/worklist", target: "worklist", title: "Worklist", body: "Ordered by open escalation, then overdue work, then predicted risk. Filter by risk, department, task status or coordinator, and select a patient to open their care plan." },
        { route: "/worklist", title: "Recording a call", body: "On a care plan, select Record follow-up call. Note whether you reached the patient, what they said and any symptoms. If they report a worrying symptom, tick Escalate so the clinical team is notified at once." },
        { route: "/escalations", target: "escalation-filters", title: "Escalation status", body: "Follow each escalation from Open to Under review to Resolved." },
        guideStep,
        { title: "You're ready", body: "Start with anything overdue." },
      ];
    case "leader":
      return [
        { route: "/leadership", title: `Welcome, ${first}`, body: "This view shows how the readmission programme is performing. Rates use verified outcomes only; predictions are shown separately and never counted as readmissions." },
        { route: "/leadership", target: "kpis", title: "Headline numbers", body: "Verified readmission rate, outcomes awaiting verification, intervention completion and escalation response. Select a card to jump to its detail." },
        { route: "/leadership", target: "dept-rates", title: "By department", body: "Verified 30-day readmission rate per department. Small samples are flagged because their rates are unstable." },
        { route: "/leadership", target: "pred-vs-actual", title: "Predicted versus actual", body: "For patients with a verified outcome, compare what the model predicted with what happened, by risk band." },
        { route: "/leadership", target: "interventions", title: "Intervention completion", body: "How many approved activities were completed, are pending or are overdue." },
        { route: "/model", target: "confusion", title: "Model performance", body: "Offline test results: confusion matrix, ROC-AUC, precision, recall, F1 and accuracy, with calibration." },
        { route: "/tuner", target: "tuner", title: "Threshold tuner", body: "Set how many patients are flagged High risk to match your coordinators' capacity, and see the trade-off in readmissions caught and missed." },
        guideStep,
        { title: "You're ready", body: "Start with the department rates." },
      ];
  }
}
