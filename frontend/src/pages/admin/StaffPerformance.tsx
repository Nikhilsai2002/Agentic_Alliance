import { useApi } from "../../api";
import { BarChart, Empty, ErrorBox, Loading, PageHeader, Section } from "../../components/ui";
import { num, pct } from "../../format";

interface Doctor {
  id: number; name: string; username: string; department: string; is_active: boolean;
  assigned_patients: number; inpatients_now: number; awaiting_evaluation: number; evaluations: number;
  approved_discharges: number; held_now: number; agreement_rate: number | null;
  median_hours_evaluate_to_discharge: number | null; median_length_of_stay_hours: number | null;
  verified_outcomes: number; verified_readmissions: number; readmission_rate: number | null;
}
interface Coordinator {
  id: number; name: string; username: string; department: string; is_active: boolean;
  patients: number; activities: number; completed: number; completed_on_time: number; on_time_rate: number | null;
  overdue_now: number; pending: number; scheduled: number; calls_logged: number; escalations_raised: number;
}
interface Analytics { doctors: Doctor[]; coordinators: Coordinator[]; labels: Record<string, string> }

const hrs = (h: number | null) => (h == null ? "—" : h < 48 ? `${h.toFixed(1)} h` : `${(h / 24).toFixed(1)} d`);

/** Admin: monitoring of each doctor's and coordinator's work and outcomes. */
export function StaffPerformancePage() {
  const { data, error, loading, reload } = useApi<Analytics>("/api/admin/analytics");
  if (loading && !data) return <Loading />;
  if (error || !data) return <ErrorBox message={error ?? "No data"} onRetry={reload} />;
  return (
    <>
      <PageHeader title="Staff performance" subtitle="How each doctor and care coordinator is working, from live records. Use it to support staff and balance workload, not to rank people on small numbers." />
      <Section title="Doctors" tour="perf-doctors">
        {!data.doctors.length ? <Empty title="No doctors yet">Create doctor accounts in Users and roles.</Empty> : (
          <>
            <div className="table-wrap">
              <table className="data">
                <thead><tr><th>Doctor</th><th className="num">Patients</th><th className="num">Inpatients</th><th className="num">Awaiting eval.</th>
                  <th className="num">Evaluations</th><th className="num">Approved</th><th className="num">On hold</th><th className="num">AI agreement</th>
                  <th className="num">Evaluate → discharge</th><th className="num">Readmission rate</th></tr></thead>
                <tbody>{data.doctors.map((d) => (
                  <tr key={d.id}>
                    <td><span className="cell-strong">{d.name}</span><span className="cell-sub">{d.username} · {d.department}{d.is_active ? "" : " · inactive"}</span></td>
                    <td className="num">{d.assigned_patients}</td><td className="num">{d.inpatients_now}</td>
                    <td className={`num ${d.awaiting_evaluation ? "overdue-flag" : ""}`}>{d.awaiting_evaluation}</td>
                    <td className="num">{d.evaluations}</td><td className="num">{d.approved_discharges}</td><td className="num">{d.held_now}</td>
                    <td className="num">{pct(d.agreement_rate, 0)}</td><td className="num">{hrs(d.median_hours_evaluate_to_discharge)}</td>
                    <td className="num">{pct(d.readmission_rate, 0)}<span className="cell-sub">{d.verified_readmissions} of {d.verified_outcomes}</span></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
            <div className="grid-2" style={{ marginTop: 16 }}>
              <div><h3>Approved discharges</h3><BarChart ariaLabel="Approved discharges by doctor" format={(v) => num(v)} data={data.doctors.map((d) => ({ label: d.name, value: d.approved_discharges }))} /></div>
              <div><h3>Patients awaiting evaluation</h3><BarChart ariaLabel="Patients awaiting evaluation by doctor" format={(v) => num(v)} data={data.doctors.map((d) => ({ label: d.name, value: d.awaiting_evaluation }))} /></div>
            </div>
            <p className="muted" style={{ marginTop: 8 }}>AI agreement: {data.labels.agreement} Readmission rate: {data.labels.readmission}</p>
          </>
        )}
      </Section>
      <Section title="Care coordinators" tour="perf-coords">
        {!data.coordinators.length ? <Empty title="No care coordinators yet" /> : (
          <>
            <div className="table-wrap">
              <table className="data">
                <thead><tr><th>Coordinator</th><th className="num">Patients</th><th className="num">Activities</th><th className="num">Pending</th>
                  <th className="num">Scheduled</th><th className="num">Completed</th><th className="num">On time</th><th className="num">Overdue now</th>
                  <th className="num">Calls</th><th className="num">Escalations</th></tr></thead>
                <tbody>{data.coordinators.map((c) => (
                  <tr key={c.id}>
                    <td><span className="cell-strong">{c.name}</span><span className="cell-sub">{c.username} · {c.department}{c.is_active ? "" : " · inactive"}</span></td>
                    <td className="num">{c.patients}</td><td className="num">{c.activities}</td><td className="num">{c.pending}</td><td className="num">{c.scheduled}</td>
                    <td className="num">{c.completed}</td><td className="num">{pct(c.on_time_rate, 0)}</td>
                    <td className={`num ${c.overdue_now ? "overdue-flag" : ""}`}>{c.overdue_now}</td>
                    <td className="num">{c.calls_logged}</td><td className="num">{c.escalations_raised}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
            <p className="muted" style={{ marginTop: 8 }}>On time: {data.labels.on_time}</p>
          </>
        )}
      </Section>
    </>
  );
}
