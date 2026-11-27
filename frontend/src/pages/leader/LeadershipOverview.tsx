import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  Bar,
  BarChart as ReBarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip as ReTooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Calculator,
  CheckCircle2,
  FlaskConical,
  Scale,
  ShieldCheck,
  Sliders,
} from "lucide-react";
import { errorText, put, useApi } from "../../api";
import { useAuth } from "../../auth";
import { DashboardToolbar } from "../../components/DashboardToolbar";
import {
  Button,
  Card,
  ChartCard,
  DashboardSkeleton,
  EmptyState,
  ErrorState,
  KpiCard,
  StatusChip,
  SyntheticBadge,
  useToast,
  type DateRangeValue,
} from "../../components/ds";
import { PageHeader } from "../../components/ui";
import { num, pct } from "../../format";
import { useDashboardData } from "../../hooks/useDashboardData";
import type { Band, Department } from "../../types";

interface Lead {
  label: string;
  departments: {
    department: string;
    verified_readmissions: number;
    verified_total: number;
    awaiting_verification: number;
    rate: number | null;
    small_sample: boolean;
  }[];
  verified: { total: number; readmitted: number; rate: number | null; awaiting_verification: number };
  predicted_vs_actual: {
    band: Band;
    n: number;
    readmitted: number;
    not_readmitted: number;
    observed_rate: number | null;
    mean_predicted: number | null;
  }[];
  interventions: {
    total_approved: number;
    completed: number;
    pending: number;
    overdue: number;
    completion_rate: number | null;
    by_type: { type: string; total: number; completed: number }[];
  };
  risk_distribution: Record<Band, number>;
  escalations: { total: number; resolved: number; acknowledged_within_sla: number };
}

interface LeadSummary {
  generated_at: string;
  simulated_label: string;
  offline_model_label: string;
  monthly_trend: { month: string; discharges: number; verified: number; readmitted: number; rate: number | null; simulated: boolean }[];
  messaging_funnel: { step: string; count: number }[];
  sla: { total_escalations: number; acknowledged_in_sla: number; hit_rate: number | null; avg_ack_minutes: number | null };
  completion: { intervention_completion_rate: number | null; follow_up_contact_rate: number | null; total_follow_up_calls: number };
  drift_psi: { feature: string; psi: number; status: "STABLE" | "MODERATE" | "HIGH" }[];
  subgroup_fairness: {
    subgroup: string;
    n_scored: number;
    high_risk_rate: number | null;
    mean_predicted: number | null;
    verified_n: number;
    observed_readmission_rate: number | null;
    small_sample: boolean;
  }[];
  calculator_defaults: {
    assumed_risk_reduction: number;
    default_readmission_cost: number;
    default_readmission_los: number;
    total_discharges: number;
    departments: { id: number; name: string; readmission_cost: number; avg_readmission_los: number }[];
  };
}

interface ThresholdRow {
  top_fraction: number;
  cutoff: number;
  tp: number;
  fp: number;
  fn: number;
  tn: number;
  flagged_per_100: number;
  precision: number | null;
  recall: number | null;
}

interface ModelMetrics {
  label: string;
  test_rows: number;
  test_base_rate: number;
  random_forest: { roc_auc: number; pr_auc: number; brier_sigmoid: number };
  at_top_10pct: { tp: number; fp: number; fn: number; tn: number; precision: number; recall: number; f1: number };
}

const inr = (v: number) => `₹${Math.round(v).toLocaleString("en-IN")}`;

export function LeadershipOverview() {
  const { user } = useAuth();
  const toast = useToast();
  const [range, setRange] = useState<DateRangeValue>({ preset: "90d", startDate: "", endDate: "" });
  const [departmentId, setDepartmentId] = useState("");

  const depts = useApi<Department[]>("/api/departments");
  const lead = useApi<Lead>("/api/analytics/leadership");
  const metrics = useApi<ModelMetrics>("/api/model/metrics");
  const thresholdTable = useApi<{ rows: ThresholdRow[] }>("/api/model/threshold-table");
  const currentBands = useApi<{ high_top_fraction: number; medium_next_fraction: number }>("/api/settings/bands");
  const summary = useDashboardData<LeadSummary>("/api/analytics/leadership-summary", range, departmentId);

  // Threshold tuner state
  const [topPct, setTopPct] = useState(10);
  const [savingBands, setSavingBands] = useState(false);
  useEffect(() => {
    if (currentBands.data) setTopPct(Math.round(currentBands.data.high_top_fraction * 100));
  }, [currentBands.data]);

  // Bed & cost scenario calculator state
  const [calcReduction, setCalcReduction] = useState(20);
  const [calcDept, setCalcDept] = useState("all");

  const activeThreshold = useMemo(
    () => thresholdTable.data?.rows.find((r) => Math.round(r.top_fraction * 100) === topPct) ?? null,
    [thresholdTable.data, topPct],
  );

  async function saveThreshold() {
    setSavingBands(true);
    try {
      await put("/api/settings/bands", {
        mode: "percentile",
        high_top_fraction: topPct / 100,
        medium_next_fraction: currentBands.data?.medium_next_fraction ?? 0.2,
      });
      toast("ok", `Risk threshold updated to top ${topPct}%`);
      currentBands.reload();
    } catch (e) {
      toast("error", errorText(e));
    } finally {
      setSavingBands(false);
    }
  }

  if ((lead.loading || summary.loading) && (!lead.data || !summary.data)) return <DashboardSkeleton />;
  if (lead.error && !lead.data) return <ErrorState message={lead.error} onRetry={lead.reload} />;
  if (summary.error && !summary.data) return <ErrorState message={summary.error} onRetry={summary.reload} />;

  const d = lead.data!;
  const s = summary.data!;
  const m = metrics.data;
  const v = d.verified;
  const iv = d.interventions;

  // Scenario calculator math (aggregate only)
  const calcSelectedDept = s.calculator_defaults.departments.find((x) => String(x.id) === calcDept);
  const costPerReadm = calcSelectedDept?.readmission_cost ?? s.calculator_defaults.default_readmission_cost;
  const losPerReadm = calcSelectedDept?.avg_readmission_los ?? s.calculator_defaults.default_readmission_los;
  const baselineReadm = v.readmitted || Math.round(s.calculator_defaults.total_discharges * 0.12);
  const avoidedReadm = baselineReadm * (calcReduction / 100);
  const bedDaysSaved = avoidedReadm * losPerReadm;
  const costAvoided = avoidedReadm * costPerReadm;

  const canSaveBands = user?.role === "leader" || user?.role === "admin";

  return (
    <div className="space-y-5">
      <PageHeader
        title="Programme & outcome leadership"
        subtitle="Aggregate-only clinical quality, verified 30-day outcomes, messaging funnel, model calibration, drift (PSI), and subgroup fairness. Zero patient identifiers."
        actions={
          <Link className="btn small" to="/model">
            <BarChart3 className="w-3.5 h-3.5" /> Full model metrics
          </Link>
        }
      />

      {/* Explicit simulated & offline labels */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-[var(--amber-soft)] text-[var(--amber-text)] border border-[var(--amber-border)]">
          <FlaskConical className="w-3.5 h-3.5" aria-hidden="true" />
          {s.simulated_label}
        </span>
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-role-soft text-role border border-[color:var(--role-accent-tint)]">
          <Activity className="w-3.5 h-3.5" aria-hidden="true" />
          {s.offline_model_label}
        </span>
      </div>

      <DashboardToolbar
        range={range}
        onRangeChange={setRange}
        departmentId={departmentId}
        onDepartmentChange={setDepartmentId}
        departments={depts.data}
        lastUpdated={summary.lastUpdated}
        onRefresh={() => {
          summary.reload();
          lead.reload();
        }}
      />

      {/* Aggregate KPIs */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3" data-tour="kpis">
        <KpiCard hero label="Verified 30d readmission" value={pct(v.rate)} hint={`SIMULATED · ${v.readmitted}/${v.total}`} tone="alert" icon={<AlertTriangle className="w-4 h-4" />} to="#dept-rates" />
        <KpiCard label="Intervention completion" value={pct(iv.completion_rate)} hint={`${iv.completed}/${iv.total_approved} approved`} tone="ok" icon={<CheckCircle2 className="w-4 h-4" />} to="#interventions" />
        <KpiCard label="Follow-up contact rate" value={pct(s.completion.follow_up_contact_rate, 0)} hint={`${s.completion.total_follow_up_calls} calls in window`} icon={<Activity className="w-4 h-4" />} />
        <KpiCard label="Escalation SLA hit rate" value={pct(s.sla.hit_rate, 0)} hint={`${s.sla.acknowledged_in_sla}/${s.sla.total_escalations} in SLA`} tone="ok" icon={<ShieldCheck className="w-4 h-4" />} to="/escalations" />
        <KpiCard label="Overdue interventions" value={num(iv.overdue)} numericValue={iv.overdue} tone={iv.overdue ? "alert" : "ok"} />
        <KpiCard label="Awaiting verification" value={num(v.awaiting_verification)} numericValue={v.awaiting_verification} hint="Not counted in rates" />
      </div>

      {/* Predicted vs Actual & Monthly Trend */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <ChartCard
          id="pred-vs-actual"
          tour="pred-vs-actual"
          title="Predicted vs actual readmission rate"
          subtitle="SIMULATED verified outcomes compared against calibrated model predictions"
          chart={
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ReBarChart
                  data={d.predicted_vs_actual.map((r) => ({
                    band: r.band,
                    predicted: r.mean_predicted != null ? Number((r.mean_predicted * 100).toFixed(1)) : 0,
                    observed: r.observed_rate != null ? Number((r.observed_rate * 100).toFixed(1)) : 0,
                  }))}
                  margin={{ top: 10, right: 12, left: -10, bottom: 0 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" vertical={false} />
                  <XAxis dataKey="band" tick={{ fontSize: 11, fill: "var(--ink-2)" }} />
                  <YAxis unit="%" tick={{ fontSize: 11, fill: "var(--ink-2)" }} />
                  <ReTooltip contentStyle={{ background: "var(--surface)", borderColor: "var(--line)", borderRadius: "12px", fontSize: "12px" }} />
                  <Legend wrapperStyle={{ fontSize: "12px" }} />
                  <Bar dataKey="predicted" name="Mean predicted %" fill="#243442" radius={[6, 6, 0, 0]} />
                  <Bar dataKey="observed" name="Observed % (SIMULATED)" fill="#0B9B6C" radius={[6, 6, 0, 0]} />
                </ReBarChart>
              </ResponsiveContainer>
            </div>
          }
          table={
            <table className="data">
              <thead><tr><th>Band</th><th className="num">Verified</th><th className="num">Predicted</th><th className="num">Observed</th></tr></thead>
              <tbody>
                {d.predicted_vs_actual.map((r) => (
                  <tr key={r.band}><td>{r.band}</td><td className="num">{r.n}</td><td className="num">{pct(r.mean_predicted)}</td><td className="num">{pct(r.observed_rate)}</td></tr>
                ))}
              </tbody>
            </table>
          }
        />

        <ChartCard
          title="Monthly discharge & verified readmission trend"
          subtitle="SIMULATED monthly rates over selected period"
          chart={
            !s.monthly_trend.length ? (
              <EmptyState title="No monthly data in selected range" />
            ) : (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart
                    data={s.monthly_trend.map((t) => ({
                      ...t,
                      ratePct: t.rate != null ? Number((t.rate * 100).toFixed(1)) : null,
                    }))}
                    margin={{ top: 10, right: 12, left: -10, bottom: 0 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" vertical={false} />
                    <XAxis dataKey="month" tick={{ fontSize: 11, fill: "var(--ink-2)" }} />
                    <YAxis unit="%" tick={{ fontSize: 11, fill: "var(--ink-2)" }} />
                    <ReTooltip contentStyle={{ background: "var(--surface)", borderColor: "var(--line)", borderRadius: "12px", fontSize: "12px" }} />
                    <Legend wrapperStyle={{ fontSize: "12px" }} />
                    <Line type="monotone" dataKey="ratePct" name="Verified readmission %" stroke="#0B9B6C" strokeWidth={3} dot={{ r: 4 }} connectNulls />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            )
          }
          table={
            <table className="data">
              <thead><tr><th>Month</th><th className="num">Discharges</th><th className="num">Verified</th><th className="num">Readmitted</th><th className="num">Rate</th></tr></thead>
              <tbody>
                {s.monthly_trend.map((t) => (
                  <tr key={t.month}><td>{t.month}</td><td className="num">{t.discharges}</td><td className="num">{t.verified}</td><td className="num">{t.readmitted}</td><td className="num">{pct(t.rate)}</td></tr>
                ))}
              </tbody>
            </table>
          }
        />
      </div>

      {/* Department rates & Messaging funnel */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <ChartCard
          id="dept-rates"
          tour="dept-rates"
          title="Verified readmission rate by department"
          subtitle="SIMULATED · Small samples (<30) flagged"
          chart={
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ReBarChart
                  data={d.departments.map((dep) => ({
                    department: dep.department,
                    ratePct: dep.rate != null ? Number((dep.rate * 100).toFixed(1)) : 0,
                  }))}
                  margin={{ top: 10, right: 12, left: -10, bottom: 0 }}
                >
                  <defs>
                    <linearGradient id="deptGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#0B9B6C" />
                      <stop offset="100%" stopColor="#14B8A6" />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" vertical={false} />
                  <XAxis dataKey="department" tick={{ fontSize: 11, fill: "var(--ink-2)" }} />
                  <YAxis unit="%" tick={{ fontSize: 11, fill: "var(--ink-2)" }} />
                  <ReTooltip contentStyle={{ background: "var(--surface)", borderColor: "var(--line)", borderRadius: "12px", fontSize: "12px" }} />
                  <Bar dataKey="ratePct" name="Readmission %" fill="url(#deptGrad)" radius={[8, 8, 0, 0]} />
                </ReBarChart>
              </ResponsiveContainer>
            </div>
          }
          table={
            <table className="data">
              <thead><tr><th>Department</th><th className="num">Readmitted</th><th className="num">Verified</th><th className="num">Rate</th></tr></thead>
              <tbody>
                {d.departments.map((dep) => (
                  <tr key={dep.department}>
                    <td>{dep.department}</td>
                    <td className="num">{dep.verified_readmissions}</td>
                    <td className="num">{dep.verified_total}</td>
                    <td className="num">{pct(dep.rate)}{dep.small_sample && dep.verified_total > 0 ? " (small)" : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          }
        />

        <ChartCard
          title="Messaging engagement funnel"
          subtitle="Sent → Delivered → Read → Replied (WhatsApp / simulator)"
          chart={
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ReBarChart data={s.messaging_funnel} margin={{ top: 10, right: 12, left: -10, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" vertical={false} />
                  <XAxis dataKey="step" tick={{ fontSize: 12, fill: "var(--ink-2)" }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "var(--ink-2)" }} />
                  <ReTooltip contentStyle={{ background: "var(--surface)", borderColor: "var(--line)", borderRadius: "12px", fontSize: "12px" }} />
                  <Bar dataKey="count" name="Messages" radius={[8, 8, 0, 0]}>
                    {s.messaging_funnel.map((entry, idx) => (
                      <Cell key={entry.step} fill={["#243442", "#0B9B6C", "#14B8A6", "#12B76A"][idx % 4]} />
                    ))}
                  </Bar>
                </ReBarChart>
              </ResponsiveContainer>
            </div>
          }
          table={
            <table className="data">
              <thead><tr><th>Stage</th><th className="num">Count</th></tr></thead>
              <tbody>
                {s.messaging_funnel.map((f) => (
                  <tr key={f.step}><td>{f.step}</td><td className="num">{f.count}</td></tr>
                ))}
              </tbody>
            </table>
          }
        />
      </div>

      {/* Threshold tuner & Offline model metrics + confusion matrix */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="space-y-3" tour="tuner">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <Sliders className="w-4 h-4 text-role" aria-hidden="true" />
              <h2 className="text-base font-bold m-0">Capacity-based threshold tuner</h2>
            </div>
            <SyntheticBadge label="Offline test metrics" />
          </div>
          <label className="block space-y-1.5 text-xs">
            <span className="font-semibold text-ink">
              Flag top <strong className="text-role tabular-nums">{topPct}%</strong> of discharges as High risk
            </span>
            <input
              type="range"
              min={1}
              max={50}
              step={1}
              value={topPct}
              onChange={(e) => setTopPct(Number(e.target.value))}
              className="w-full"
            />
          </label>
          {activeThreshold && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs" aria-live="polite">
              <div className="rounded-xl bg-surface-2 p-2.5">
                <div className="text-ink-2">Flagged / 100</div>
                <div className="font-bold text-base tabular-nums">{activeThreshold.flagged_per_100.toFixed(1)}</div>
              </div>
              <div className="rounded-xl bg-surface-2 p-2.5">
                <div className="text-ink-2">Precision</div>
                <div className="font-bold text-base tabular-nums">{pct(activeThreshold.precision, 1)}</div>
              </div>
              <div className="rounded-xl bg-surface-2 p-2.5">
                <div className="text-ink-2">Recall</div>
                <div className="font-bold text-base tabular-nums">{pct(activeThreshold.recall, 1)}</div>
              </div>
              <div className="rounded-xl bg-surface-2 p-2.5">
                <div className="text-ink-2">Cutoff prob.</div>
                <div className="font-bold text-base tabular-nums">{activeThreshold.cutoff.toFixed(3)}</div>
              </div>
            </div>
          )}
          {canSaveBands && (
            <div className="flex justify-end">
              <Button size="sm" variant="primary" loading={savingBands} onClick={saveThreshold}>
                Save High-risk threshold
              </Button>
            </div>
          )}
        </Card>

        {m && (
          <Card className="space-y-3" tour="confusion">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h2 className="text-base font-bold m-0">Model metrics & confusion matrix</h2>
              <SyntheticBadge label="Offline test metrics, not live performance" />
            </div>
            <div className="grid grid-cols-4 gap-2 text-xs">
              <div className="rounded-xl bg-surface-2 p-2.5"><div className="text-ink-2">ROC-AUC</div><div className="font-bold text-sm tabular-nums">{m.random_forest.roc_auc.toFixed(3)}</div></div>
              <div className="rounded-xl bg-surface-2 p-2.5"><div className="text-ink-2">PR-AUC</div><div className="font-bold text-sm tabular-nums">{m.random_forest.pr_auc.toFixed(3)}</div></div>
              <div className="rounded-xl bg-surface-2 p-2.5"><div className="text-ink-2">F1 (top 10%)</div><div className="font-bold text-sm tabular-nums">{m.at_top_10pct.f1.toFixed(3)}</div></div>
              <div className="rounded-xl bg-surface-2 p-2.5"><div className="text-ink-2">Brier</div><div className="font-bold text-sm tabular-nums">{m.random_forest.brier_sigmoid.toFixed(4)}</div></div>
            </div>
            <div className="table-wrap">
              <table className="data matrix">
                <thead><tr><th>Actual \ Pred</th><th>Not flagged</th><th>Flagged (top 10%)</th></tr></thead>
                <tbody>
                  <tr><th>Not readmitted</th><td>{num(m.at_top_10pct.tn)} (TN)</td><td>{num(m.at_top_10pct.fp)} (FP)</td></tr>
                  <tr><th>Readmitted</th><td>{num(m.at_top_10pct.fn)} (FN)</td><td>{num(m.at_top_10pct.tp)} (TP)</td></tr>
                </tbody>
              </table>
            </div>
          </Card>
        )}
      </div>

      {/* Drift (PSI) & Subgroup fairness */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <ChartCard
          title="Input drift monitor (PSI vs training reference)"
          subtitle="Population Stability Index: <0.10 Stable · 0.10–0.25 Moderate · ≥0.25 High drift"
          chart={
            !s.drift_psi.length ? (
              <EmptyState title="No scored cohort yet" />
            ) : (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ReBarChart data={s.drift_psi.slice(0, 8)} layout="vertical" margin={{ top: 6, right: 20, left: 25, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" horizontal={false} />
                    <XAxis type="number" tick={{ fontSize: 11, fill: "var(--ink-2)" }} />
                    <YAxis type="category" dataKey="feature" width={125} tick={{ fontSize: 11, fill: "var(--ink-2)" }} />
                    <ReTooltip contentStyle={{ background: "var(--surface)", borderColor: "var(--line)", borderRadius: "12px", fontSize: "12px" }} />
                    <Bar dataKey="psi" name="PSI" radius={[0, 8, 8, 0]}>
                      {s.drift_psi.slice(0, 8).map((entry) => (
                        <Cell
                          key={entry.feature}
                          fill={entry.status === "HIGH" ? "#D92D20" : entry.status === "MODERATE" ? "#F79009" : "#12B76A"}
                        />
                      ))}
                    </Bar>
                  </ReBarChart>
                </ResponsiveContainer>
              </div>
            )
          }
          table={
            <table className="data">
              <thead><tr><th>Feature</th><th className="num">PSI</th><th>Status</th></tr></thead>
              <tbody>
                {s.drift_psi.map((r) => (
                  <tr key={r.feature}><td>{r.feature}</td><td className="num">{r.psi.toFixed(3)}</td><td><StatusChip status={r.status === "HIGH" ? "OVERDUE" : r.status === "MODERATE" ? "PENDING" : "COMPLETED"} label={r.status} /></td></tr>
                ))}
              </tbody>
            </table>
          }
        />

        <Card className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Scale className="w-4 h-4 text-role" aria-hidden="true" />
              <h2 className="text-base font-bold m-0">Subgroup fairness & calibration parity</h2>
            </div>
            <SyntheticBadge label="AGGREGATE ONLY" />
          </div>
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Subgroup</th><th className="num">Scored</th><th className="num">High-risk %</th><th className="num">Mean pred.</th><th className="num">Observed (SIM)</th></tr></thead>
              <tbody>
                {s.subgroup_fairness.map((g) => (
                  <tr key={g.subgroup}>
                    <td>
                      <span className="font-semibold">{g.subgroup}</span>
                      {g.small_sample && <span className="cell-sub">small sample (&lt;30)</span>}
                    </td>
                    <td className="num">{g.n_scored}</td>
                    <td className="num">{pct(g.high_risk_rate)}</td>
                    <td className="num">{pct(g.mean_predicted)}</td>
                    <td className="num">{pct(g.observed_readmission_rate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      </div>

      {/* Bed & cost scenario calculator */}
      <Card id="impact" tour="lead-impact" className="space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <Calculator className="w-4 h-4 text-role" aria-hidden="true" />
            <h2 className="text-base font-bold m-0">Bed-capacity & cost scenario calculator</h2>
          </div>
          <SyntheticBadge label="Scenario estimate (not a measured effect)" />
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-center">
          <div className="space-y-3">
            <label className="block space-y-1 text-xs">
              <span className="font-semibold text-ink">Department cost assumption</span>
              <select
                value={calcDept}
                onChange={(e) => setCalcDept(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-[color:var(--line-strong)] bg-surface text-ink"
              >
                <option value="all">Hospital default ({inr(s.calculator_defaults.default_readmission_cost)} / {s.calculator_defaults.default_readmission_los} days)</option>
                {s.calculator_defaults.departments.map((dep) => (
                  <option key={dep.id} value={dep.id}>
                    {dep.name} ({inr(dep.readmission_cost)} / {dep.avg_readmission_los} days)
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1 text-xs">
              <span className="font-semibold text-ink">Assumed relative risk reduction: <strong className="text-role tabular-nums">{calcReduction}%</strong></span>
              <input type="range" min={5} max={50} step={5} value={calcReduction} onChange={(e) => setCalcReduction(Number(e.target.value))} className="w-full" />
            </label>
          </div>
          <div className="grid grid-cols-3 gap-3 text-center">
            <div className="rounded-2xl bg-surface-2 p-3">
              <div className="text-xs text-ink-2">Readmissions avoided</div>
              <div className="text-xl font-extrabold tabular-nums text-ink mt-1">{avoidedReadm.toFixed(1)}</div>
            </div>
            <div className="rounded-2xl bg-surface-2 p-3">
              <div className="text-xs text-ink-2">Bed-days saved</div>
              <div className="text-xl font-extrabold tabular-nums text-ink mt-1">{bedDaysSaved.toFixed(1)}</div>
            </div>
            <div className="rounded-2xl bg-surface-2 p-3">
              <div className="text-xs text-ink-2">Cost avoided</div>
              <div className="text-xl font-extrabold tabular-nums text-role mt-1">{inr(costAvoided)}</div>
            </div>
          </div>
        </div>
      </Card>
    </div>
  );
}
