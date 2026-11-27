import { Link } from "react-router-dom";
import { useApi } from "../../api";
import { BarChart, Empty, Kpi, KpiRow, RiskBadge, Section } from "../../components/ui";
import { dateTime, num, pct } from "../../format";
import type { Band } from "../../types";

interface Extras {
  departments: { department: string; encounters: number; high_risk_volume: number; avg_risk: number | null; beds: number | null; occupied: number }[];
  overdue_feed: { intervention_id: number; encounter_id: number; encounter_code: string; patient: string; department: string; activity: string; band: Band | null; probability: number | null; due_at: string; hours_overdue: number; coordinator: string | null; escalated_to_leadership: boolean }[];
  alert_hours: number;
  impact: { completed_high_risk_bundles: number; expected_readmissions_avoided: number; bed_days_saved: number; cost_avoided: number; assumed_risk_reduction: number; label: string };
  quality: { clinician_agreement_rate: number | null; plans_decided: number; coordinator_sla_compliance: number | null; completed: number; completed_on_time: number; overdue_now: number };
}

const inr = (v: number) => `₹${Math.round(v).toLocaleString("en-IN")}`;

export function LeadershipExtras() {
  const { data } = useApi<Extras>("/api/analytics/leadership/extras");
  if (!data) return null;
  const q = data.quality;
  const im = data.impact;
  const escalated = data.overdue_feed.filter((f) => f.escalated_to_leadership).length;
  return (
    <>
      <KpiRow>
        <Kpi label="Doctor agreement with AI plans" value={pct(q.clinician_agreement_rate, 0)} hint={`${q.plans_decided} plans decided`} tone="ok" />
        <Kpi label="Coordinator on-time rate" value={pct(q.coordinator_sla_compliance, 0)} hint={`${q.completed_on_time} of ${q.completed + q.overdue_now} on time`} tone={q.overdue_now ? "warn" : "ok"} />
        <Kpi label="Overdue follow-ups" value={data.overdue_feed.length} hint={`${escalated} past ${data.alert_hours} h`} tone={data.overdue_feed.length ? "alert" : undefined} to="#overdue-feed" />
        <Kpi label="Estimated bed-days saved" value={num(im.bed_days_saved, 1)} hint="Scenario estimate" to="#impact" />
        <Kpi label="Estimated cost avoided" value={inr(im.cost_avoided)} hint="Scenario estimate" to="#impact" />
      </KpiRow>
      <Section title="Overdue follow-ups (high risk first)" id="overdue-feed" tour="lead-overdue">
        {!data.overdue_feed.length ? <Empty title="Nothing overdue" /> : (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Patient</th><th>Risk</th><th>Activity</th><th>Overdue by</th><th>Coordinator</th><th></th></tr></thead>
              <tbody>{data.overdue_feed.map((f) => (
                <tr key={f.intervention_id} className={f.band === "HIGH" ? "row-alert" : ""}>
                  <td><span className="cell-strong">{f.patient}</span><span className="cell-sub">{f.encounter_code} · {f.department}</span></td>
                  <td><RiskBadge band={f.band} probability={f.probability ?? undefined} /></td>
                  <td>{f.activity}<span className="cell-sub">due {dateTime(f.due_at)}</span></td>
                  <td className="overdue-flag">{f.hours_overdue < 48 ? `${Math.round(f.hours_overdue)} h` : `${(f.hours_overdue / 24).toFixed(1)} days`}</td>
                  <td>{f.coordinator ?? "Unassigned"}</td>
                  <td>{f.escalated_to_leadership && <span className="sev sev-red">Escalated to leadership</span>}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
        <p className="muted" style={{ marginTop: 8 }}>Follow-ups overdue for more than {data.alert_hours} hours are escalated to leadership (set by Admin in AI Governance → Alerts).</p>
      </Section>
      <div className="grid-2">
        <Section title="High-risk patients by department">
          <BarChart ariaLabel="High-risk patient volume by department" format={(v) => num(v)}
                    data={data.departments.map((d) => ({ label: d.department, value: d.high_risk_volume, note: `${d.encounters} stays` }))} />
        </Section>
        <Section title="Average predicted risk by department">
          <BarChart ariaLabel="Average predicted readmission risk by department" format={(v) => pct(v)}
                    data={data.departments.map((d) => ({ label: d.department, value: d.avg_risk, note: `${d.occupied}/${d.beds ?? "?"} beds occupied` }))} />
        </Section>
      </div>
      <Section title="Bed-capacity and cost impact (estimate)" id="impact" tour="lead-impact">
        <dl className="kv">
          <dt>Completed high-risk follow-up bundles</dt><dd>{im.completed_high_risk_bundles}</dd>
          <dt>Expected readmissions avoided</dt><dd>{num(im.expected_readmissions_avoided, 2)}</dd>
          <dt>Bed-days saved</dt><dd>{num(im.bed_days_saved, 1)}</dd>
          <dt>Cost avoided</dt><dd>{inr(im.cost_avoided)}</dd>
          <dt>Assumed risk reduction</dt><dd>{pct(im.assumed_risk_reduction, 0)}</dd>
        </dl>
        <p className="notice warn" style={{ marginTop: 8 }}>{im.label} Assumptions are set by Admin (AI Governance → Alerts and estimates; Departments and beds). <Link to="/model">Model performance</Link></p>
      </Section>
    </>
  );
}
