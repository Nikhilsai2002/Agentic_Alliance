import { useApi } from "../../api";
import { BarChart, ErrorBox, Kpi, KpiRow, Loading, PageHeader, PairedBarChart, RiskBadge, Section } from "../../components/ui";
import { num, pct } from "../../format";
import { LeadershipExtras } from "./LeadershipExtras";
import type { Band } from "../../types";

interface Lead {
  label: string;
  departments: { department: string; verified_readmissions: number; verified_total: number; awaiting_verification: number; rate: number | null; small_sample: boolean }[];
  verified: { total: number; readmitted: number; rate: number | null; awaiting_verification: number };
  predicted_vs_actual: { band: Band; n: number; readmitted: number; not_readmitted: number; observed_rate: number | null; mean_predicted: number | null }[];
  interventions: { total_approved: number; completed: number; pending: number; overdue: number; completion_rate: number | null; by_type: { type: string; total: number; completed: number }[] };
  risk_distribution: Record<Band, number>;
  escalations: { total: number; resolved: number; acknowledged_within_sla: number };
}

export function LeadershipOverview() {
  const { data, error, loading, reload } = useApi<Lead>("/api/analytics/leadership");
  if (loading && !data) return <Loading />;
  if (error || !data) return <ErrorBox message={error ?? "No data"} onRetry={reload} />;
  const v = data.verified;
  const iv = data.interventions;

  return (
    <>
      <PageHeader title="Readmission and programme performance" subtitle="Rates use recorded, verified 30-day outcomes only. Predictions are shown separately and are never counted as readmissions." />
      <p className="notice">{data.label}</p>
      <KpiRow>
        <Kpi label="Verified 30-day readmission rate" value={pct(v.rate)} hint={`${v.readmitted} of ${v.total} verified outcomes`} tone="alert" to="#dept-rates" />
        <Kpi label="Outcomes awaiting verification" value={num(v.awaiting_verification)} hint="Not counted in any rate" to="#pred-vs-actual" />
        <Kpi label="Intervention completion rate" value={pct(iv.completion_rate)} hint={`${iv.completed} of ${iv.total_approved} approved`} tone="ok" to="#interventions" />
        <Kpi label="Overdue interventions" value={num(iv.overdue)} tone={iv.overdue ? "alert" : undefined} to="#interventions" />
        <Kpi label="Escalations acknowledged in SLA" value={`${data.escalations.acknowledged_within_sla}/${data.escalations.total}`} to="/escalations" />
      </KpiRow>
      <LeadershipExtras />

      <div className="grid-2">
        <Section title="Verified readmission rate by department" id="dept-rates" tour="dept-rates">
          <BarChart ariaLabel="Verified 30-day readmission rate by department" format={(x) => pct(x)}
                    data={data.departments.map((d) => ({ label: d.department, value: d.verified_total ? d.rate : null, note: `${d.verified_readmissions} of ${d.verified_total} verified` }))} />
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table className="data">
              <thead><tr><th>Department</th><th className="num">Verified readmissions</th><th className="num">Verified outcomes</th><th className="num">Rate</th><th className="num">Awaiting</th></tr></thead>
              <tbody>
                {data.departments.map((d) => (
                  <tr key={d.department}>
                    <td>{d.department}</td><td className="num">{d.verified_readmissions}</td><td className="num">{d.verified_total}</td>
                    <td className="num">{pct(d.rate)}{d.small_sample && d.verified_total > 0 && <span className="cell-sub">small sample</span>}</td>
                    <td className="num">{d.awaiting_verification}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted" style={{ marginTop: 8 }}>Departments with fewer than 30 verified outcomes are marked "small sample": treat their rates as unstable.</p>
        </Section>

        <Section title="Predicted versus actual (verified outcomes)" id="pred-vs-actual" tour="pred-vs-actual">
          <PairedBarChart ariaLabel="Mean predicted probability versus observed readmission rate by risk band"
                          seriesNames={["Mean predicted probability", "Observed readmission rate"]} format={(x) => pct(x)}
                          data={data.predicted_vs_actual.map((r) => ({ label: `${r.band.charAt(0)}${r.band.slice(1).toLowerCase()} band`, a: r.mean_predicted, b: r.observed_rate, note: `n = ${r.n}` }))} />
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table className="data">
              <thead><tr><th>Predicted band</th><th className="num">Verified</th><th className="num">Readmitted</th><th className="num">Not readmitted</th><th className="num">Mean predicted</th><th className="num">Observed</th></tr></thead>
              <tbody>
                {data.predicted_vs_actual.map((r) => (
                  <tr key={r.band}>
                    <td><RiskBadge band={r.band} /></td><td className="num">{r.n}</td><td className="num">{r.readmitted}</td>
                    <td className="num">{r.not_readmitted}</td><td className="num">{pct(r.mean_predicted)}</td><td className="num">{pct(r.observed_rate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted" style={{ marginTop: 8 }}>Each row compares what the model predicted with what was verified for the same patients. Small counts make the observed rates noisy.</p>
        </Section>

        <Section title="Intervention completion" id="interventions" tour="interventions">
          <dl className="kv">
            <dt>Total approved interventions</dt><dd>{iv.total_approved}</dd>
            <dt>Completed</dt><dd>{iv.completed}</dd>
            <dt>Pending</dt><dd>{iv.pending}</dd>
            <dt>Overdue</dt><dd>{iv.overdue}</dd>
            <dt>Completion rate</dt><dd>{pct(iv.completion_rate)}</dd>
          </dl>
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table className="data">
              <thead><tr><th>Intervention</th><th className="num">Approved</th><th className="num">Completed</th><th className="num">Rate</th></tr></thead>
              <tbody>{iv.by_type.map((t) => <tr key={t.type}><td>{t.type}</td><td className="num">{t.total}</td><td className="num">{t.completed}</td><td className="num">{pct(t.completed / t.total, 0)}</td></tr>)}</tbody>
            </table>
          </div>
        </Section>

        <Section title="Current risk distribution">
          <BarChart ariaLabel="Encounters by current risk band" format={(x) => num(x)}
                    data={(["HIGH", "MEDIUM", "LOW"] as Band[]).map((b) => ({ label: `${b.charAt(0)}${b.slice(1).toLowerCase()}`, value: data.risk_distribution[b] }))} />
          <p className="muted" style={{ marginTop: 8 }}>Predicted bands for scored encounters. These are predictions, not outcomes.</p>
        </Section>
      </div>
    </>
  );
}
