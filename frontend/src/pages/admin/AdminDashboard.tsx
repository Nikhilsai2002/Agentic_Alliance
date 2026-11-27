import { Link } from "react-router-dom";
import { useApi } from "../../api";
import { BarChart, ErrorBox, Kpi, KpiRow, Loading, PageHeader, Section, StatusChip } from "../../components/ui";
import { num, pct } from "../../format";

interface Overview {
  total_patients: number;
  current_admissions: number;
  discharges: number;
  departments: { id: number; name: string; is_active: boolean; patients: number; admitted: number; discharged: number }[];
  readmissions: { verified_readmitted: number; verified_not_readmitted: number; unknown: number; note: string };
  interventions: { total: number; by_status: Record<string, number> };
  users: { total: number; active: number };
}

/** Shown until the hospital is set up: departments, staff accounts, first patient. */
function GettingStarted({ depts, users, patients, guidelines }: { depts: number; users: number; patients: number; guidelines: number }) {
  const steps = [
    { done: depts > 0, text: "Add departments with bed counts", to: "/admin/departments", detail: `${depts} so far` },
    { done: users > 5, text: "Create staff accounts (doctors, care coordinators, front desk, leadership)", to: "/admin/users", detail: `${users} accounts` },
    { done: guidelines > 0, text: "Upload hospital guidelines and review AI settings", to: "/admin/ai?tab=knowledge", detail: `${guidelines} guidelines` },
    { done: patients > 0, text: "Front Desk admits the first patient", to: "/admin/users", detail: `${patients} patients` },
  ];
  if (steps.every((s) => s.done)) return null;
  return (
    <Section title="Getting started" tour="getting-started">
      <ol className="checklist" style={{ listStyle: "none" }}>
        {steps.map((s, i) => (
          <li key={s.text}>
            <StatusChip status={s.done ? "COMPLETED" : "PENDING"} label={s.done ? "Done" : `Step ${i + 1}`} />
            <span className="grow">{s.text} <span className="cell-sub">{s.detail}</span></span>
            <Link className={`btn small ${s.done ? "" : "primary"}`} to={s.to}>{s.done ? "Open" : "Start"}</Link>
          </li>
        ))}
      </ol>
    </Section>
  );
}

const STATUS_ORDER = ["AWAITING_APPROVAL", "APPROVED", "ASSIGNED", "IN_PROGRESS", "OVERDUE", "ESCALATED", "COMPLETED", "CANCELLED", "REJECTED"];

interface Analytics {
  funnel: { step: string; count: number }[];
  kpis: { ai_evaluations: number; ai_drafted_plans: number; clinician_agreement_rate: number | null; follow_up_completion: number | null; overdue_now: number; verified_readmission_rate: number | null; open_escalations: number };
}

export function AdminDashboard() {
  const { data, error, loading, reload } = useApi<Overview>("/api/admin/overview");
  const an = useApi<Analytics>("/api/admin/analytics");
  const guides = useApi<unknown[]>("/api/guidelines");
  if (loading && !data) return <Loading />;
  if (error || !data) return <ErrorBox message={error ?? "No data"} onRetry={reload} />;
  const r = data.readmissions;
  const verified = r.verified_readmitted + r.verified_not_readmitted;
  const a = an.data;

  return (
    <>
      <PageHeader title="Hospital overview" subtitle="End-to-end activity across the hospital, live from the database." />
      <GettingStarted depts={data.departments.length} users={data.users.total} patients={data.total_patients} guidelines={guides.data?.length ?? 0} />
      {a && (
        <div className="grid-2">
          <Section title="Patient journey, end to end" tour="admin-funnel">
            <BarChart ariaLabel="Patients at each step of the journey" format={(v) => num(v)}
                      data={a.funnel.map((f) => ({ label: f.step, value: f.count }))} />
          </Section>
          <Section title="AI and care quality" actions={<Link className="btn small" to="/admin/performance">Staff performance</Link>}>
            <div className="kpi-row" style={{ marginBottom: 0 }}>
              <Kpi label="AI evaluations" value={num(a.kpis.ai_evaluations)} hint={`${a.kpis.ai_drafted_plans} AI-drafted plans`} to="/admin/ai?tab=activity" />
              <Kpi label="Doctor agreement with AI plans" value={pct(a.kpis.clinician_agreement_rate, 0)} to="/admin/performance" />
              <Kpi label="Follow-ups completed" value={pct(a.kpis.follow_up_completion, 0)} tone="ok" to="/admin/performance" />
              <Kpi label="Overdue now" value={num(a.kpis.overdue_now)} tone={a.kpis.overdue_now ? "alert" : undefined} to="/leadership" />
              <Kpi label="Verified readmission rate" value={pct(a.kpis.verified_readmission_rate)} to="/leadership#dept-rates" />
              <Kpi label="Open escalations" value={num(a.kpis.open_escalations)} tone={a.kpis.open_escalations ? "alert" : undefined} to="/escalations" />
            </div>
          </Section>
        </div>
      )}
      <KpiRow>
        <Kpi label="Total patients" value={num(data.total_patients)} to="/patients" />
        <Kpi label="Current admissions" value={num(data.current_admissions)} to="/patients?status=ADMITTED" />
        <Kpi label="Discharges" value={num(data.discharges)} to="/patients?status=DISCHARGED" />
        <Kpi label="Verified readmissions" value={num(r.verified_readmitted)} hint={`of ${verified} verified outcomes`} tone="alert" to="/leadership#dept-rates" />
        <Kpi label="Care activities" value={num(data.interventions.total)} hint={`${data.interventions.by_status.OVERDUE ?? 0} overdue`} tone="warn" to="/worklist" />
        <Kpi label="Active users" value={`${data.users.active}/${data.users.total}`} to="/admin/users" />
      </KpiRow>

      <div className="grid-2">
        <Section title="Patients by department" tour="departments-chart" actions={<Link className="btn small" to="/admin/departments">Manage departments</Link>}>
          <BarChart ariaLabel="Patients by department" format={(v) => num(v)}
                    data={data.departments.map((d) => ({ label: d.name, value: d.patients, note: `${d.admitted} admitted, ${d.discharged} discharged` }))} />
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table className="data">
              <thead><tr><th>Department</th><th className="num">Patients</th><th className="num">Admitted</th><th className="num">Discharged</th><th>Status</th></tr></thead>
              <tbody>
                {data.departments.map((d) => (
                  <tr key={d.id}>
                    <td>{d.name}</td><td className="num">{d.patients}</td><td className="num">{d.admitted}</td>
                    <td className="num">{d.discharged}</td>
                    <td><StatusChip status={d.is_active ? "COMPLETED" : "CANCELLED"} label={d.is_active ? "Active" : "Inactive"} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>

        <div>
          <Section title="Readmission statistics">
            <dl className="kv">
              <dt>Readmitted within 30 days</dt><dd>{r.verified_readmitted}</dd>
              <dt>Not readmitted</dt><dd>{r.verified_not_readmitted}</dd>
              <dt>Awaiting verification</dt><dd>{r.unknown}</dd>
            </dl>
            <p className="muted" style={{ marginTop: 8 }}>{r.note}</p>
          </Section>
          <Section title="Intervention statistics">
            <table className="data">
              <thead><tr><th>Status</th><th className="num">Activities</th></tr></thead>
              <tbody>
                {STATUS_ORDER.filter((s) => data.interventions.by_status[s]).map((s) => (
                  <tr key={s}><td><StatusChip status={s} /></td><td className="num">{data.interventions.by_status[s]}</td></tr>
                ))}
              </tbody>
            </table>
          </Section>
        </div>
      </div>
    </>
  );
}
