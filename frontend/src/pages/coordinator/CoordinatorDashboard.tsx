import { Link } from "react-router-dom";
import { useApi } from "../../api";
import { ErrorBox, Kpi, KpiRow, Loading, PageHeader, Section, StatusChip } from "../../components/ui";
import { dateTime } from "../../format";
import type { Intervention, WorklistRow } from "../../types";
import { WorklistTable } from "./Worklist";
import { HandoverTable, type HandoverRow } from "./Handovers";

type Due = Intervention & { patient: { mrn: string; full_name: string } };
interface Dash {
  scope: string;
  kpis: { assigned_patients: number; pending_activities: number; overdue_activities: number; completed_activities: number; escalated_cases: number };
  patients: { pending: number; overdue: number; completed: number };
  priority: WorklistRow[];
  upcoming: Due[];
  overdue: Due[];
}

function DueList({ items, empty }: { items: Due[]; empty: string }) {
  if (!items.length) return <p className="muted">{empty}</p>;
  return (
    <ul className="checklist">
      {items.map((i) => (
        <li key={i.id}>
          <StatusChip status={i.display_status} label={i.display_label} />
          <Link to={`/care/${i.encounter_id}`}><strong>{i.patient.full_name}</strong></Link>
          <span>{i.description}</span>
          <span className="spacer" />
          <span className={i.overdue ? "overdue-flag" : "muted"}>Due {dateTime(i.due_at)}</span>
        </li>
      ))}
    </ul>
  );
}

export function CoordinatorDashboard() {
  const { data, error, loading, reload } = useApi<Dash>("/api/dashboard/coordinator");
  const handovers = useApi<{ items: HandoverRow[] }>("/api/handovers");
  if (loading && !data) return <Loading />;
  if (error || !data) return <ErrorBox message={error ?? "No data"} onRetry={reload} />;
  const k = data.kpis;
  const waiting = handovers.data?.items ?? [];
  return (
    <>
      <PageHeader title="Coordinator dashboard" subtitle={`Discharged patients with approved care plans (${data.scope}). You carry out approved plans; you do not change predictions or make clinical decisions.`}
                  actions={<Link className="btn primary" to="/worklist">Open worklist</Link>} />
      <KpiRow>
        <Kpi label="Discharge handovers" value={waiting.length} tone={waiting.length ? "warn" : undefined} hint="Doctor approved; your checklist" to="/handovers" />
        <Kpi label="Assigned patients" value={k.assigned_patients} to="/worklist" />
        <Kpi label="Pending activities" value={k.pending_activities} tone="warn" hint={`across ${data.patients.pending} patients`} to="/worklist?activity=pending" />
        <Kpi label="Overdue activities" value={k.overdue_activities} tone={k.overdue_activities ? "alert" : undefined} hint={`across ${data.patients.overdue} patients`} to="/worklist?activity=overdue" />
        <Kpi label="Completed activities" value={k.completed_activities} tone="ok" hint={`across ${data.patients.completed} patients`} to="/worklist?activity=completed" />
        <Kpi label="Escalated cases" value={k.escalated_cases} tone={k.escalated_cases ? "alert" : undefined} to="/escalations" />
      </KpiRow>
      {waiting.length > 0 && (
        <Section title="Waiting for your discharge checklist" tour="co-handovers" actions={<Link className="btn small" to="/handovers">All handovers</Link>}>
          <HandoverTable rows={waiting.slice(0, 6)} />
        </Section>
      )}
      <div className="grid-2">
        <Section title="Overdue" tour="overdue"><DueList items={data.overdue} empty="Nothing overdue." /></Section>
        <Section title="Due next"><DueList items={data.upcoming} empty="Nothing scheduled." /></Section>
      </div>
      <Section title="Top of the worklist" actions={<Link className="btn small" to="/worklist">Full worklist</Link>}>
        <WorklistTable rows={data.priority} />
      </Section>
    </>
  );
}
