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
        { route: "/admin", title: `Welcome, ${first}`, body: "As Admin you oversee the whole hospital in CareGuard: staff accounts for all five roles, departments and beds, every AI setting, analytics on each doctor and coordinator, and the audit trail. You do not register patients or make treatment decisions." },
        { route: "/admin", target: "getting-started", title: "Getting started", body: "On a new system: add departments with bed counts, create staff accounts, upload hospital guidelines and review AI settings. Front Desk then admits the first patient." },
        { route: "/admin", target: "admin-funnel", title: "End-to-end activity", body: "How many patients reached each step: admitted, assigned, evaluated, discharge approved, follow-ups completed, outcome verified." },
        { route: "/admin/performance", target: "perf-doctors", title: "Staff performance", body: "Each doctor's workload, evaluations, approvals, holds, agreement with AI plans, time to discharge and verified readmission rate; each coordinator's on-time rate and overdue work." },
        { route: "/admin/users", target: "add-user", title: "Users and roles", body: "Create accounts for Admin, Front Desk, Doctor, Care coordinator and Leadership. Usernames are generated; sign-in details are emailed (or handed over on the live site)." },
        { route: "/admin/departments", target: "add-department", title: "Departments and beds", body: "Set bed counts and readmission cost assumptions. Front Desk sees free beds; Leadership's estimate uses the costs." },
        { route: "/admin/ai", target: "ai-features", title: "AI Governance", body: "All AI is managed here: switch each feature on or off, choose which roles may use it, pick the model, set risk thresholds, manage the guideline library and read the AI activity log." },
        { route: "/admin/audit", target: "verify-chain", title: "Audit and predictions", body: "Every action and every AI prediction, with who did it and when. Verify chain checks nothing was altered." },
        guideStep,
        { title: "You're ready", body: "Start with Getting started on the Overview." },
      ];
    case "front_desk":
      return [
        { route: "/front-desk", title: `Welcome, ${first}`, body: "You keep patient intake flowing: register patients, link their ABHA, open admissions, route each patient to a doctor and a care coordinator, and book check-ups for new callers." },
        { route: "/front-desk", target: "kpis", title: "Your shift at a glance", body: "Registrations today, patients waiting for a doctor, and the check-ups you booked. Select a card to open the list." },
        { route: "/front-desk", target: "fd-calls", title: "Today's calls", body: "Reminder calls for check-ups you booked, and rescue calls for callers who missed one. Admitted patients are called by their care coordinator." },
        { route: "/admissions/new", target: "fd-find", title: "Find or register", body: "Search for a returning patient first. If they were discharged in the last 30 days you'll see a red readmission alert: admitting them closes the loop on their last stay and flags them high priority." },
        { route: "/admissions/new", target: "fd-routing", title: "Route the patient", body: "Choose the department, ward and bed, then the attending doctor (required) and a care coordinator. The doctor is notified straight away." },
        { route: "/patients", target: "patient-filters", title: "Patients and reports", body: "Open any patient to see their ABHA reports, update ward, bed or contact details, or reassign the doctor. Lab reports and clinical notes are uploaded by the care coordinator. You can also import a CSV." },
        guideStep,
        { title: "You're ready", body: "Start with + Admit patient." },
      ];
    case "clinician":
      return [
        { route: "/doctor", title: `Welcome, ${first}`, body: "You decide discharge. For each assigned patient, select Evaluate for discharge: the model scores 30-day readmission risk and explains it, and the AI drafts a care plan and discharge guide from hospital guidelines. You edit, then approve or hold." },
        { route: "/doctor", target: "kpis", title: "Your patients at a glance", body: "Awaiting evaluation, ready for your decision, held, approved, readmissions and escalations. Select a card to filter your list." },
        { route: "/doctor/queue", target: "doc-filters", title: "My patients", body: "Only the patients assigned to you, newest admission first. Search by name or MRN, filter by status, risk, readiness or plan. 30-day readmissions are flagged. Open a patient to reach their Discharge review." },
        { route: "/doctor/queue", title: "Discharge review", body: "In a patient's Discharge review: Evaluate, check the risk score and drivers (+ points raise the score), read the AI summary of uploaded reports and the guidelines it cited, tick or untick plan actions, edit the guide, then Approve discharge & care plan or Hold discharge with a reason." },
        { route: "/escalations", target: "escalation-filters", title: "Escalations", body: "Concerns raised after discharge. Acknowledge, then record your assessment. The patient's words are always kept." },
        guideStep,
        { title: "You're ready", body: "Start with patients awaiting evaluation." },
      ];
    case "coordinator":
      return [
        { route: "/coordinator", title: `Welcome, ${first}`, body: "You take patients home safely and keep them well for 30 days: hand over at discharge, make the follow-up calls, and bring the doctor in when someone gets worse." },
        { route: "/coordinator", target: "kpis", title: "Today", body: "Your day in order: discharges waiting for you, overdue and due-today follow-ups, doctor decisions to act on, and plans ready to close on day 30." },
        { route: "/handovers", title: "Discharges", body: "When the doctor approves a discharge, open the patient and work through 4 steps: review the plan, prepare the patient, schedule follow-ups, discharge." },
        { route: "/worklist", target: "worklist", title: "My patients", body: "Everyone in 30-day follow-up, highest risk first, with the day of follow-up and the next activity." },
        { route: "/worklist", title: "Calls and escalations", body: "Record each call as fine, no answer (retried automatically, the doctor is alerted after 3) or a concern for the doctor. The doctor decides: home advice, medicine change, earlier OPD visit or readmission." },
        { route: "/escalations", target: "escalation-filters", title: "Readmission", body: "When the doctor recommends readmission, call the patient, record their agreement and readmit in one click. Emergency arrivals are readmitted by the front desk." },
        guideStep,
        { title: "You're ready", body: "Start at the top of Today." },
      ];
    case "leader":
      return [
        { route: "/leadership", title: `Welcome, ${first}`, body: "This view shows how the readmission programme performs. Rates use verified outcomes only; estimates are clearly labelled as assumptions." },
        { route: "/leadership", target: "kpis", title: "Quality and impact", body: "Doctor agreement with AI plans, coordinator on-time rate, overdue follow-ups, and estimated beds and costs saved." },
        { route: "/leadership", target: "lead-overdue", title: "Overdue follow-ups", body: "High-risk patients whose follow-up passed its deadline, with those past the alert time escalated to you." },
        { route: "/leadership", target: "dept-rates", title: "By department", body: "Verified 30-day readmission rate, high-risk volume and average risk per department." },
        { route: "/leadership", target: "lead-impact", title: "Bed and cost estimate", body: "A scenario estimate from completed high-risk follow-up bundles, using Admin's assumptions. Not a measured effect." },
        guideStep,
        { title: "You're ready", body: "Start with the overdue follow-ups." },
      ];
  }
  return [];
}
