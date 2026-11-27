import { Link } from "react-router-dom";
import { useApi } from "../../api";
import { EncounterTable } from "../../components/tables";
import { ErrorBox, Kpi, KpiRow, Loading, PageHeader, Section, SeverityChip } from "../../components/ui";
import type { EncounterSummary, Escalation } from "../../types";

interface Dash {
  kpis: { assigned_patients: number; high_risk_patients: number; pending_reviews: number; approved_plans: number; awaiting_discharge_assessment: number; needs_reassessment: number; open_escalations: number };
  pending_reviews: EncounterSummary[];
  awaiting_assessment: EncounterSummary[];
  needs_reassessment: EncounterSummary[];
  escalations: Escalation[];
  label: string;
}

export function ClinicianDashboard() {
  const { data, error, loading, reload } = useApi<Dash>("/api/dashboard/clinician");
  if (loading && !data) return <Loading />;
  if (error || !data) return <ErrorBox message={error ?? "No data"} onRetry={reload} />;
  const k = data.kpis;
  return (
    <>
      <PageHeader title="Clinician dashboard" subtitle={data.label}
                  actions={<div className="row">
                    <Link className="btn" to="/admissions/new">+ New admission</Link>
                    <Link className="btn primary" to="/reviews">Open review queue ({k.pending_reviews})</Link>
                  </div>} />
      <KpiRow>
        <Kpi label="Assigned inpatients" value={k.assigned_patients} to="/patients?status=ADMITTED" />
        <Kpi label="High-risk patients" value={k.high_risk_patients} tone="alert" hint="Prototype band" to="/patients?status=ADMITTED&band=HIGH" />
        <Kpi label="Pending reviews" value={k.pending_reviews} tone="warn" to="/reviews" />
        <Kpi label="Approved plans" value={k.approved_plans} tone="ok" to="/patients?plan_status=APPROVED" />
        <Kpi label="Awaiting discharge assessment" value={k.awaiting_discharge_assessment} tone="warn" to="/patients?status=ADMITTED&readiness=NOT_ASSESSED" />
        <Kpi label="Need reassessment" value={k.needs_reassessment} hint="Postponed or not fit" to="/patients?status=ADMITTED&readiness=DISCHARGE_POSTPONED,NOT_FIT_FOR_DISCHARGE" />
        <Kpi label="Open escalations" value={k.open_escalations} tone={k.open_escalations ? "alert" : undefined} to="/escalations" />
      </KpiRow>

      {data.escalations.length > 0 && (
        <Section title="Open escalations" actions={<Link className="btn small" to="/escalations">All escalations</Link>}>
          <ul className="checklist">
            {data.escalations.map((e) => (
              <li key={e.id}>
                <SeverityChip severity={e.severity} />
                <Link to={`/patients/${e.encounter_id}`}><strong>{e.patient?.full_name}</strong></Link>
                <span>"{e.reported_concern}"</span>
                <span className="spacer" />
                <span className={e.sla_breached ? "overdue-flag" : "muted"}>{e.display_status} · {Math.round(e.minutes_open)} min open</span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="Pending clinical reviews" tour="pending-reviews">
        <EncounterTable rows={data.pending_reviews} empty="No plans awaiting your review." />
      </Section>
      <div className="grid-2">
        <Section title="Awaiting discharge assessment">
          <EncounterTable rows={data.awaiting_assessment} empty="Everyone has been assessed." showPlan={false} />
        </Section>
        <Section title="Need reassessment">
          <EncounterTable rows={data.needs_reassessment} empty="No postponed or not-fit patients." showPlan={false} />
        </Section>
      </div>
    </>
  );
}
