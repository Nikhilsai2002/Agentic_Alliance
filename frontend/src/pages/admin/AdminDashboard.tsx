import { Link } from "react-router-dom";
import { useApi } from "../../api";
import { BarChart, ErrorBox, Kpi, KpiRow, Loading, PageHeader, Section, StatusChip } from "../../components/ui";
import { num } from "../../format";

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
function GettingStarted({ depts, users, patients }: { depts: number; users: number; patients: number }) {
  const steps = [
    { done: depts > 0, text: "Add your departments", to: "/admin/departments", detail: `${depts} so far` },
    { done: users > 4, text: "Create staff accounts (clinicians, care coordinators, leadership)", to: "/admin/users", detail: `${users} accounts` },
    { done: patients > 0, text: "Admit or import the first patient", to: "/admissions/new", detail: `${patients} patients` },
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

export function AdminDashboard() {
  const { data, error, loading, reload } = useApi<Overview>("/api/admin/overview");
  if (loading && !data) return <Loading />;
  if (error || !data) return <ErrorBox message={error ?? "No data"} onRetry={reload} />;
  const r = data.readmissions;
  const verified = r.verified_readmitted + r.verified_not_readmitted;

  return (
    <>
      <PageHeader title="Hospital overview" subtitle="Hospital-wide counts, live from the database." />
      <GettingStarted depts={data.departments.length} users={data.users.total} patients={data.total_patients} />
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
