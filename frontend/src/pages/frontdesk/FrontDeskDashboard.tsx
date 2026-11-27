import { Link, useNavigate } from "react-router-dom";
import { useApi } from "../../api";
import { PatientCell } from "../../components/tables";
import { Empty, ErrorBox, Kpi, KpiRow, Loading, PageHeader, Section } from "../../components/ui";
import { dateTime } from "../../format";
import type { EncounterSummary } from "../../types";

interface Dash {
  kpis: { admissions_today: number; currently_admitted: number; unassigned: number; without_coordinator: number; readmissions_30d: number; reports_today: number; without_reports: number };
  unassigned: EncounterSummary[];
  readmissions: EncounterSummary[];
  recent: EncounterSummary[];
  without_reports: EncounterSummary[];
  beds: { department: string; beds: number | null; occupied: number }[];
}

export function IntakeTable({ rows, empty }: { rows: EncounterSummary[]; empty: string }) {
  const nav = useNavigate();
  if (!rows.length) return <Empty title={empty} />;
  return (
    <div className="table-wrap">
      <table className="data">
        <thead><tr><th>Patient</th><th>Department</th><th>Ward / bed</th><th>Doctor</th><th>Coordinator</th><th>Admitted</th></tr></thead>
        <tbody>
          {rows.map((e) => (
            <tr key={e.id} className="clickable" tabIndex={0} onClick={() => nav(`/patients/${e.id}`)}
                onKeyDown={(k) => k.key === "Enter" && nav(`/patients/${e.id}`)}>
              <td><PatientCell e={e} />{e.is_readmission && <span className="badge band-high" style={{ marginTop: 4 }}>30-day readmission</span>}</td>
              <td>{e.department.name}</td>
              <td>{[e.ward, e.bed_number && `Bed ${e.bed_number}`].filter(Boolean).join(" · ") || "—"}</td>
              <td>{e.attending ?? <span className="overdue-flag">Unassigned</span>}</td>
              <td>{e.coordinator ?? <span className="muted">—</span>}</td>
              <td>{dateTime(e.admitted_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function FrontDeskDashboard() {
  const { data, error, loading, reload } = useApi<Dash>("/api/dashboard/front-desk");
  if (loading && !data) return <Loading />;
  if (error || !data) return <ErrorBox message={error ?? "No data"} onRetry={reload} />;
  const k = data.kpis;
  return (
    <>
      <PageHeader title="Front desk" subtitle="Register patients, open admissions, attach reports and route each patient to a doctor and care coordinator."
                  actions={<Link className="btn primary" to="/admissions/new">+ Admit patient</Link>} />
      <KpiRow>
        <Kpi label="Admissions today" value={k.admissions_today} to="/patients?status=ADMITTED" />
        <Kpi label="Currently admitted" value={k.currently_admitted} to="/patients?status=ADMITTED" />
        <Kpi label="Waiting for a doctor" value={k.unassigned} tone={k.unassigned ? "alert" : "ok"} to="/patients?unassigned=true" />
        <Kpi label="Without a coordinator" value={k.without_coordinator} tone={k.without_coordinator ? "warn" : undefined} />
        <Kpi label="30-day readmissions" value={k.readmissions_30d} tone={k.readmissions_30d ? "alert" : undefined} hint="Returned within 30 days" />
        <Kpi label="Reports uploaded today" value={k.reports_today} />
        <Kpi label="Inpatients without reports" value={k.without_reports} tone={k.without_reports ? "warn" : undefined} />
      </KpiRow>
      {data.unassigned.length > 0 && (
        <Section title="Waiting for a doctor" tour="fd-unassigned">
          <IntakeTable rows={data.unassigned} empty="Everyone is assigned." />
        </Section>
      )}
      <Section title="30-day readmissions" tour="fd-readmissions">
        <IntakeTable rows={data.readmissions} empty="No readmissions in the last 30 days." />
      </Section>
      <div className="grid-2">
        <Section title="Admitted in the last 24 hours">
          <IntakeTable rows={data.recent} empty="No admissions today." />
        </Section>
        <Section title="Beds by department">
          {data.beds.length ? (
            <table className="data">
              <thead><tr><th>Department</th><th className="num">Occupied</th><th className="num">Beds</th><th className="num">Free</th></tr></thead>
              <tbody>{data.beds.map((b) => (
                <tr key={b.department}><td>{b.department}</td><td className="num">{b.occupied}</td>
                  <td className="num">{b.beds ?? "—"}</td>
                  <td className={`num ${b.beds != null && b.beds - b.occupied <= 0 ? "overdue-flag" : ""}`}>{b.beds != null ? b.beds - b.occupied : "—"}</td></tr>
              ))}</tbody>
            </table>
          ) : <Empty title="No departments yet">Ask an administrator to add departments and bed counts.</Empty>}
        </Section>
      </div>
      {data.without_reports.length > 0 && (
        <Section title="Inpatients without uploaded reports">
          <IntakeTable rows={data.without_reports} empty="" />
        </Section>
      )}
    </>
  );
}
