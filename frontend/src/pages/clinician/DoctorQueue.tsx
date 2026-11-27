import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useApi } from "../../api";
import { PatientCell } from "../../components/tables";
import { Empty, ErrorBox, Kpi, KpiRow, Loading, PageHeader, RiskBadge, Section, SeverityChip } from "../../components/ui";
import { dateTime } from "../../format";
import type { EncounterSummary, Escalation } from "../../types";

const STATES: [string, string][] = [
  ["", "All"], ["AWAITING_EVALUATION", "Awaiting evaluation"], ["READY_FOR_REVIEW", "Ready for discharge review"],
  ["HELD", "Discharge held"], ["AWAITING_COORDINATOR", "Approved: with coordinator"], ["APPROVED", "Discharged"],
];
const LABEL: Record<string, string> = Object.fromEntries(STATES.filter(([k]) => k));

function QueueTable({ rows, empty }: { rows: EncounterSummary[]; empty: string }) {
  const nav = useNavigate();
  if (!rows.length) return <Empty title={empty} />;
  return (
    <div className="table-wrap">
      <table className="data">
        <thead><tr><th>Patient</th><th>Department / bed</th><th>Risk</th><th>Status</th><th>Admitted</th></tr></thead>
        <tbody>{rows.map((e) => (
          <tr key={e.id} className="clickable" tabIndex={0} onClick={() => nav(`/patients/${e.id}?tab=discharge`)}
              onKeyDown={(k) => k.key === "Enter" && nav(`/patients/${e.id}?tab=discharge`)}>
            <td><PatientCell e={e} />
              {e.is_readmission && <span className="badge band-high" style={{ marginTop: 4 }}>&lt;30-day readmission</span>}</td>
            <td>{e.department.name}<span className="cell-sub">{[e.ward, e.bed_number && `Bed ${e.bed_number}`].filter(Boolean).join(" · ")}</span></td>
            <td><RiskBadge band={e.risk?.band} probability={e.risk?.probability} /></td>
            <td>{LABEL[e.doctor_status] ?? e.doctor_status}</td>
            <td>{dateTime(e.admitted_at)}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

export function DoctorQueue() {
  const [params, setParams] = useSearchParams();
  const status = params.get("status") ?? "";
  const { data, error, loading, reload } = useApi<{ items: EncounterSummary[]; counts: Record<string, number> }>(
    `/api/doctor/queue${status ? `?status=${status}` : ""}`);
  return (
    <>
      <PageHeader title="My patients" subtitle="Patients assigned to you. Open one to evaluate for discharge, review the AI-drafted plan, then approve or hold." />
      <div className="chip-row" style={{ marginBottom: 12 }} role="group" aria-label="Filter by status" data-tour="doc-filters">
        {STATES.map(([k, l]) => (
          <button key={k} className="chip" aria-pressed={status === k} onClick={() => setParams(k ? { status: k } : {}, { replace: true })}>
            {l}{k && data?.counts ? ` (${data.counts[k] ?? 0})` : ""}
          </button>
        ))}
      </div>
      {loading && !data ? <Loading /> : error ? <ErrorBox message={error} onRetry={reload} /> : (
        <Section title={`${data!.items.length} patients`}><QueueTable rows={data!.items} empty="No patients in this view." /></Section>
      )}
    </>
  );
}

interface Dash {
  kpis: { assigned_inpatients: number; awaiting_evaluation: number; ready_for_review: number; held: number; with_coordinator: number; approved: number; high_risk: number; readmissions: number; open_escalations: number };
  awaiting_evaluation: EncounterSummary[]; ready_for_review: EncounterSummary[]; held: EncounterSummary[]; escalations: Escalation[];
}

export function DoctorDashboard() {
  const { data, error, loading, reload } = useApi<Dash>("/api/dashboard/doctor");
  if (loading && !data) return <Loading />;
  if (error || !data) return <ErrorBox message={error ?? "No data"} onRetry={reload} />;
  const k = data.kpis;
  return (
    <>
      <PageHeader title="Doctor dashboard" subtitle="Your assigned patients. You decide discharge; the AI drafts, you approve."
                  actions={<Link className="btn primary" to="/doctor/queue">My patients</Link>} />
      <KpiRow>
        <Kpi label="Assigned inpatients" value={k.assigned_inpatients} to="/doctor/queue" />
        <Kpi label="Awaiting evaluation" value={k.awaiting_evaluation} tone={k.awaiting_evaluation ? "warn" : undefined} to="/doctor/queue?status=AWAITING_EVALUATION" />
        <Kpi label="Ready for discharge review" value={k.ready_for_review} tone="warn" to="/doctor/queue?status=READY_FOR_REVIEW" />
        <Kpi label="Discharge held" value={k.held} to="/doctor/queue?status=HELD" />
        <Kpi label="Approved: with coordinator" value={k.with_coordinator} hint="Coordinator completes checklist and discharges" to="/doctor/queue?status=AWAITING_COORDINATOR" />
        <Kpi label="Discharged" value={k.approved} tone="ok" to="/doctor/queue?status=APPROVED" />
        <Kpi label="High-risk inpatients" value={k.high_risk} tone={k.high_risk ? "alert" : undefined} hint="After evaluation" />
        <Kpi label="30-day readmissions" value={k.readmissions} tone={k.readmissions ? "alert" : undefined} />
        <Kpi label="Open escalations" value={k.open_escalations} tone={k.open_escalations ? "alert" : undefined} to="/escalations" />
      </KpiRow>
      {data.escalations.length > 0 && (
        <Section title="Open escalations">
          <ul className="checklist">{data.escalations.map((e) => (
            <li key={e.id}><SeverityChip severity={e.severity} /><Link to={`/patients/${e.encounter_id}?tab=followups`}><strong>{e.patient?.full_name}</strong></Link>
              <span>"{e.reported_concern}"</span><span className="spacer" /><span className={e.sla_breached ? "overdue-flag" : "muted"}>{e.display_status}</span></li>
          ))}</ul>
        </Section>
      )}
      <Section title="Awaiting evaluation" tour="doc-awaiting"><QueueTable rows={data.awaiting_evaluation} empty="Nobody is waiting for evaluation." /></Section>
      <div className="grid-2">
        <Section title="Ready for your discharge decision"><QueueTable rows={data.ready_for_review} empty="No evaluated patients waiting." /></Section>
        <Section title="Discharge held"><QueueTable rows={data.held} empty="No discharges on hold." /></Section>
      </div>
    </>
  );
}
