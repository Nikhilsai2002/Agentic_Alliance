import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  Area,
  AreaChart,
  Bar,
  BarChart as ReBarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip as ReTooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  Activity,
  Clock,
  Eye,
  FileText,
  ShieldAlert,
  Stethoscope,
} from "lucide-react";
import { api, useApi } from "../../api";
import { useAuth } from "../../auth";
import { DashboardToolbar } from "../../components/DashboardToolbar";
import {
  Button,
  Card,
  ChartCard,
  DataTable,
  DashboardSkeleton,
  Drawer,
  EmptyState,
  ErrorState,
  KpiCard,
  RiskBadge,
  RiskRing,
  SeverityChip,
  StatusChip,
  SyntheticBadge,
  ThirtyDayRibbon,
  type Column,
  type DateRangeValue,
} from "../../components/ds";
import { ErrorBox, Loading, PageHeader, Section } from "../../components/ui";
import { dateTime, num, pct } from "../../format";
import { useDashboardData } from "../../hooks/useDashboardData";
import type { Band, Department, Driver, EncounterSummary, Escalation, Intervention, ReadinessItem } from "../../types";

const STATES: [string, string][] = [
  ["", "All"],
  ["AWAITING_EVALUATION", "Awaiting evaluation"],
  ["READY_FOR_REVIEW", "Ready for discharge review"],
  ["HELD", "Discharge held"],
  ["AWAITING_COORDINATOR", "Approved: with coordinator"],
  ["APPROVED", "Discharged"],
];
const LABEL: Record<string, string> = Object.fromEntries(STATES.filter(([k]) => k));

interface DoctorSummary {
  generated_at: string;
  pending_reviews: {
    encounter_id: number;
    encounter_code: string;
    patient_name: string;
    mrn: string;
    department: string;
    plan_id: number;
    is_readmission: boolean;
    hours_open: number;
    sla_hours: number;
    sla_pct: number;
    sla_breached: boolean;
    risk: { probability: number; band: Band; times_baseline: number } | null;
  }[];
  open_escalations: (Escalation & { remaining_minutes: number })[];
  patients_by_band: {
    band: Band;
    count: number;
    avg_probability: number | null;
    avg_times_baseline: number | null;
  }[];
  unscored_count: number;
  readiness_funnel: { stage: string; label: string; count: number }[];
  readiness_gaps_heatmap: {
    item_key: string;
    label: string;
    owner_role: string;
    open: number;
    done: number;
    total: number;
    gap_rate: number;
  }[];
  override_reasons: { reason: string; count: number }[];
  modified_plans_count: number;
  risk_trajectories: {
    encounter_id: number;
    encounter_code: string;
    patient_name: string;
    department: string;
    points: { stage: string; probability: number; band: Band; times_baseline: number; at: string }[];
  }[];
  patients: EncounterSummary[];
}

interface ClinicalBrief {
  id: number;
  encounter_code: string;
  patient: { full_name: string; mrn: string; sex: string | null; age_band: string | null; is_synthetic: boolean };
  department: { name: string };
  status: string;
  readiness: string;
  readiness_label: string;
  length_of_stay: number | null;
  prediction: { probability: number; band: Band; times_baseline: number; confidence?: { level: string; completeness: number } } | null;
  explanation: { increases: Driver[]; decreases: Driver[] } | null;
  plan: { version: number; status: string; interventions: Intervention[] } | null;
  readiness_items: ReadinessItem[];
  open_checklist_items: number;
  medication_flags: { key: string; text: string }[];
}

function QueueTable({ rows, empty }: { rows: EncounterSummary[]; empty: string }) {
  const nav = useNavigate();
  if (!rows.length) return <EmptyState title={empty} />;
  return (
    <div className="table-wrap">
      <table className="data">
        <thead>
          <tr><th>Patient</th><th>Department / bed</th><th>Risk</th><th>Status</th><th>Admitted</th></tr>
        </thead>
        <tbody>
          {rows.map((e) => (
            <tr
              key={e.id}
              className="clickable"
              tabIndex={0}
              onClick={() => nav(`/patients/${e.id}?tab=discharge`)}
              onKeyDown={(k) => k.key === "Enter" && nav(`/patients/${e.id}?tab=discharge`)}
            >
              <td>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="cell-strong">{e.patient.full_name}</span>
                  {e.is_synthetic && <SyntheticBadge />}
                </div>
                <span className="cell-sub">{e.patient.mrn} · {e.encounter_code}</span>
                {e.is_readmission && <span className="badge band-high mt-1">&lt;30-day readmission</span>}
              </td>
              <td>
                {e.department.name}
                <span className="cell-sub">{[e.ward, e.bed_number && `Bed ${e.bed_number}`].filter(Boolean).join(" · ")}</span>
              </td>
              <td><RiskBadge band={e.risk?.band} probability={e.risk?.probability} /></td>
              <td>{LABEL[e.doctor_status] ?? e.doctor_status}</td>
              <td className="text-xs">{dateTime(e.admitted_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const READINESS_OPTIONS: [string, string][] = [
  ["", "All"],
  ["NOT_ASSESSED", "Pending assessment"],
  ["FIT_FOR_DISCHARGE", "Fit for discharge"],
  ["DISCHARGE_POSTPONED,NOT_FIT_FOR_DISCHARGE", "Needs reassessment (postponed or not fit)"],
  ["DISCHARGE_POSTPONED", "Discharge postponed"],
  ["NOT_FIT_FOR_DISCHARGE", "Not fit for discharge"],
];
const PLAN_OPTIONS: [string, string][] = [
  ["", "All"], ["PENDING", "Awaiting review"], ["APPROVED", "Approved"], ["REJECTED", "Rejected"], ["NONE", "No plan yet"],
];
const QUEUE_FILTERS = ["search", "encounter_status", "band", "readiness", "plan_status"] as const;

/** "My patients": only the doctor's own patients, newest admission first. Filters live in
 *  the URL so dashboard KPI cards can link to a filtered view. */
export function DoctorQueue() {
  const [params, setParams] = useSearchParams();
  const get = (k: string) => params.get(k) ?? "";
  const status = get("status");
  const [search, setSearch] = useState(get("search"));
  const qs = new URLSearchParams();
  (["status", ...QUEUE_FILTERS] as const).forEach((k) => get(k) && qs.set(k, get(k)));
  const { data, error, loading, reload } = useApi<{ items: EncounterSummary[]; counts: Record<string, number> }>(
    `/api/doctor/queue${qs.toString() ? `?${qs}` : ""}`,
  );
  function setFilter(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  }
  const active = QUEUE_FILTERS.filter((k) => get(k));
  return (
    <>
      <PageHeader
        title="My patients"
        subtitle="Patients assigned to you, newest admission first. Open one to evaluate for discharge, review the plan, then approve or hold."
      />
      <div className="chip-row mb-3" role="group" aria-label="Filter by status" data-tour="doc-filters">
        {STATES.map(([k, l]) => (
          <button key={k} className="chip" aria-pressed={status === k} onClick={() => setFilter("status", k)}>
            {l}
            {k && data?.counts ? ` (${data.counts[k] ?? 0})` : ""}
          </button>
        ))}
      </div>
      <Section title={data ? `${data.items.length} patients` : "Patients"}
               actions={active.length > 0 && (
                 <button className="btn small" onClick={() => { setSearch(""); setParams(status ? { status } : {}, { replace: true }); }}>Clear filters</button>
               )}>
        <form className="filters" onSubmit={(e) => { e.preventDefault(); setFilter("search", search.trim()); }}>
          <label className="field"><span>Search</span>
            <input type="search" placeholder="Name, MRN or encounter" value={search}
                   onChange={(e) => { setSearch(e.target.value); if (!e.target.value) setFilter("search", ""); }} />
          </label>
          <label className="field"><span>Status</span>
            <select value={get("encounter_status")} onChange={(e) => setFilter("encounter_status", e.target.value)}>
              <option value="">All</option><option value="ADMITTED">Admitted</option><option value="DISCHARGED">Discharged</option>
            </select>
          </label>
          <label className="field"><span>Risk</span>
            <select value={get("band")} onChange={(e) => setFilter("band", e.target.value)}>
              <option value="">All</option><option value="HIGH">High</option><option value="MEDIUM">Medium</option><option value="LOW">Low</option>
            </select>
          </label>
          <label className="field"><span>Discharge readiness</span>
            <select value={get("readiness")} onChange={(e) => setFilter("readiness", e.target.value)}>
              {READINESS_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </label>
          <label className="field"><span>Plan</span>
            <select value={get("plan_status")} onChange={(e) => setFilter("plan_status", e.target.value)}>
              {PLAN_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </label>
          <button className="btn" type="submit">Search</button>
        </form>
        {loading && !data ? (
          <Loading />
        ) : error ? (
          <ErrorBox message={error} onRetry={reload} />
        ) : (
          <QueueTable rows={data!.items} empty={active.length || status ? "No patients match these filters." : "No patients assigned to you yet."} />
        )}
      </Section>
    </>
  );
}

function SlaRing({ pctValue, breached, hours }: { pctValue: number; breached: boolean; hours: number }) {
  const r = 18;
  const circ = 2 * Math.PI * r;
  const offset = circ * (1 - Math.min(1, pctValue / 100));
  const color = breached ? "#D92D20" : pctValue >= 75 ? "#F79009" : "#0B9B6C";
  return (
    <div className="inline-flex items-center gap-2">
      <svg width="44" height="44" viewBox="0 0 44 44" className="-rotate-90" aria-hidden="true">
        <circle cx="22" cy="22" r={r} fill="none" stroke="var(--surface-2)" strokeWidth="4" />
        <circle
          cx="22"
          cy="22"
          r={r}
          fill="none"
          stroke={color}
          strokeWidth="4"
          strokeLinecap="round"
          strokeDasharray={circ}
          strokeDashoffset={offset}
        />
      </svg>
      <div className="text-xs leading-tight">
        <div className={`font-bold tabular-nums ${breached ? "text-[var(--red-text)]" : "text-ink"}`}>{hours.toFixed(1)}h</div>
        <div className="text-[11px] text-ink-2">of 24h SLA</div>
      </div>
    </div>
  );
}

export function DoctorDashboard() {
  const { user } = useAuth();
  const nav = useNavigate();
  const [range, setRange] = useState<DateRangeValue>({ preset: "30d", startDate: "", endDate: "" });
  const [departmentId, setDepartmentId] = useState("");
  const [bandFilter, setBandFilter] = useState<Band | "">("");
  const [selectedTrajId, setSelectedTrajId] = useState<number | null>(null);

  // 30-second Clinical Brief Drawer
  const [briefOpen, setBriefOpen] = useState(false);
  const [briefData, setBriefData] = useState<ClinicalBrief | null>(null);
  const [briefLoading, setBriefLoading] = useState(false);

  const depts = useApi<Department[]>("/api/departments");
  const legacy = useApi<{
    kpis: {
      assigned_inpatients: number;
      awaiting_evaluation: number;
      ready_for_review: number;
      held: number;
      with_coordinator: number;
      approved: number;
      high_risk: number;
      readmissions: number;
      open_escalations: number;
    };
  }>("/api/dashboard/doctor");
  const summary = useDashboardData<DoctorSummary>("/api/analytics/doctor-summary", range, departmentId);

  async function openBrief(encounterId: number) {
    setBriefOpen(true);
    setBriefLoading(true);
    setBriefData(null);
    try {
      const b = await api<ClinicalBrief>(`/api/briefs/${encounterId}`);
      setBriefData(b);
    } catch {
      setBriefData(null);
    } finally {
      setBriefLoading(false);
    }
  }

  if (summary.loading && !summary.data) return <DashboardSkeleton />;
  if (summary.error && !summary.data) return <ErrorState message={summary.error} onRetry={summary.reload} />;

  const s = summary.data!;
  const k = legacy.data?.kpis;
  const filteredPatients = bandFilter ? s.patients.filter((p) => p.risk?.band === bandFilter) : s.patients;

  const activeTraj =
    s.risk_trajectories.find((t) => t.encounter_id === selectedTrajId) ?? s.risk_trajectories[0] ?? null;

  const patientColumns: Column<EncounterSummary>[] = [
    {
      key: "patient",
      header: "Patient",
      sortValue: (e) => e.patient.full_name,
      exportValue: (e) => `${e.patient.full_name} (${e.patient.mrn})`,
      render: (e) => (
        <div>
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="font-semibold text-ink">{e.patient.full_name}</span>
            {e.is_synthetic && <SyntheticBadge />}
          </div>
          <div className="text-xs text-ink-2">
            {e.patient.mrn} · {e.encounter_code} · {e.department.name}
          </div>
        </div>
      ),
    },
    {
      key: "risk",
      header: "30d Risk",
      sortValue: (e) => e.risk?.probability ?? -1,
      exportValue: (e) => (e.risk ? `${(e.risk.probability * 100).toFixed(1)}% (${e.risk.band})` : "Awaiting evaluation"),
      render: (e) => (
        <div>
          <RiskBadge band={e.risk?.band} probability={e.risk?.probability} />
          {e.risk && <div className="text-[11px] text-ink-2 mt-0.5 tabular-nums">{e.risk.times_baseline.toFixed(1)}× baseline</div>}
        </div>
      ),
    },
    {
      key: "readiness",
      header: "Readiness",
      sortValue: (e) => e.readiness_label,
      exportValue: (e) => e.readiness_label,
      render: (e) => <StatusChip status={e.readiness} label={e.readiness_label} />,
    },
    {
      key: "status",
      header: "Review state",
      sortValue: (e) => e.doctor_status,
      exportValue: (e) => LABEL[e.doctor_status] ?? e.doctor_status,
      render: (e) => <span className="text-xs font-medium text-ink">{LABEL[e.doctor_status] ?? e.doctor_status}</span>,
    },
    {
      key: "brief",
      header: "30s Brief",
      render: (e) => (
        <Button
          size="sm"
          variant="secondary"
          icon={<Eye className="w-3.5 h-3.5" />}
          onClick={(ev) => {
            ev.stopPropagation();
            openBrief(e.id);
          }}
        >
          Brief
        </Button>
      ),
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Doctor clinical cockpit"
        subtitle="Risk-stratified patients, pending review SLAs, open escalations, readiness gaps, and 30-second clinical briefs. Clinicians decide discharge."
        actions={
          <Link className="btn primary small" to="/doctor/queue">
            <Stethoscope className="w-3.5 h-3.5" /> Full patient queue
          </Link>
        }
      />

      <DashboardToolbar
        range={range}
        onRangeChange={setRange}
        departmentId={departmentId}
        onDepartmentChange={setDepartmentId}
        departments={user?.role === "admin" ? depts.data : undefined}
        lastUpdated={summary.lastUpdated}
        onRefresh={() => {
          summary.reload();
          legacy.reload();
        }}
      />

      {/* Top KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3" data-tour="kpis">
        <KpiCard hero label="Assigned inpatients" value={num(k?.assigned_inpatients)} numericValue={k?.assigned_inpatients} hint={`${k?.awaiting_evaluation ?? 0} awaiting eval`} icon={<Stethoscope className="w-4 h-4" />} to="/doctor/queue" />
        <KpiCard label="Pending reviews" value={s.pending_reviews.length} numericValue={s.pending_reviews.length} tone={s.pending_reviews.length ? "warn" : "ok"} hint="24h review SLA" icon={<Clock className="w-4 h-4" />} to="/doctor/queue?status=READY_FOR_REVIEW" />
        <KpiCard label="Open escalations" value={s.open_escalations.length} numericValue={s.open_escalations.length} tone={s.open_escalations.length ? "alert" : "ok"} hint="Click to respond" icon={<ShieldAlert className="w-4 h-4" />} to="/escalations" />
        <KpiCard label="Discharge held" value={num(k?.held)} numericValue={k?.held} hint="Needs reassessment" to="/doctor/queue?status=HELD" />
      </div>

      {/* Pending clinician reviews with SLA rings & Open escalations with countdown */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="space-y-3" tour="doc-awaiting">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-bold m-0">Pending clinician reviews (SLA rings)</h2>
            <span className="text-xs font-semibold text-role">{s.pending_reviews.length} waiting</span>
          </div>
          {!s.pending_reviews.length ? (
            <EmptyState title="No pending reviews" description="All evaluated care plans have been decided." />
          ) : (
            <div className="space-y-2.5">
              {s.pending_reviews.slice(0, 6).map((r) => (
                <div
                  key={r.encounter_id}
                  className="rounded-xl border border-[color:var(--line)] bg-surface-2/40 p-3 flex items-center justify-between gap-3 flex-wrap"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <Link className="font-bold text-sm text-ink no-underline hover:underline" to={`/patients/${r.encounter_id}?tab=discharge`}>
                        {r.patient_name}
                      </Link>
                      {r.is_readmission && <span className="badge band-high">30d readmission</span>}
                      {r.risk && <RiskBadge band={r.risk.band} probability={r.risk.probability} />}
                    </div>
                    <div className="text-xs text-ink-2 mt-0.5">
                      {r.mrn} · {r.encounter_code} · {r.department}
                      {r.risk && ` · ${r.risk.times_baseline.toFixed(1)}× baseline`}
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <SlaRing pctValue={r.sla_pct} breached={r.sla_breached} hours={r.hours_open} />
                    <Button size="sm" variant="secondary" icon={<Eye className="w-3.5 h-3.5" />} onClick={() => openBrief(r.encounter_id)}>
                      30s Brief
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-bold m-0">Open escalations by severity (SLA countdown)</h2>
            <Link className="btn small" to="/escalations">Open queue</Link>
          </div>
          {!s.open_escalations.length ? (
            <EmptyState title="No open escalations" description="Post-discharge patient concerns will appear here immediately." />
          ) : (
            <div className="space-y-2.5" aria-live="polite">
              {s.open_escalations.slice(0, 6).map((e) => (
                <div
                  key={e.id}
                  className={`rounded-xl border p-3 space-y-1.5 ${
                    e.sla_breached ? "border-[var(--red-border)] bg-[var(--red-soft)]/60" : "border-[color:var(--line)] bg-surface-2/40"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2">
                      <SeverityChip severity={e.severity} />
                      <Link className="font-bold text-sm text-ink no-underline hover:underline" to={`/patients/${e.encounter_id}?tab=followups`}>
                        {e.patient?.full_name ?? e.encounter_code}
                      </Link>
                    </div>
                    <span className={`text-xs font-bold tabular-nums ${e.sla_breached ? "text-[var(--red-text)]" : "text-ink-2"}`}>
                      {e.ack_at
                        ? `Acknowledged · ${e.display_status}`
                        : e.remaining_minutes >= 0
                        ? `${Math.round(e.remaining_minutes)} min left in SLA`
                        : `SLA passed by ${Math.abs(Math.round(e.remaining_minutes))} min`}
                    </span>
                  </div>
                  <p className="text-xs text-ink m-0">"{e.reported_concern}"</p>
                  <div className="text-[11px] text-ink-2">{e.department} · raised by {e.raised_by ?? e.source}</div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      {/* My patients by risk band (RiskRing + chips) */}
      <Card className="space-y-4">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div>
            <h2 className="text-base font-bold m-0">My patients by risk band</h2>
            <p className="text-xs text-ink-2 m-0">Filter by band or open the 30-second Clinical Brief drawer without leaving the dashboard.</p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            {(["", "HIGH", "MEDIUM", "LOW"] as const).map((b) => (
              <button
                key={b || "all"}
                type="button"
                aria-pressed={bandFilter === b}
                onClick={() => setBandFilter(b)}
                className="chip"
              >
                {b ? b.charAt(0) + b.slice(1).toLowerCase() : "All bands"}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {s.patients_by_band.map((b) => (
            <div
              key={b.band}
              className="rounded-2xl border border-[color:var(--line)] bg-surface-2/40 p-3.5 flex items-center justify-between gap-3"
            >
              <RiskRing
                probability={b.avg_probability ?? 0}
                band={b.band}
                timesBaseline={b.avg_times_baseline}
                size={84}
              />
              <div className="text-right">
                <div className="text-2xl font-extrabold tabular-nums text-ink">{b.count}</div>
                <div className="text-xs text-ink-2">patients</div>
              </div>
            </div>
          ))}
        </div>

        <DataTable
          rows={filteredPatients}
          columns={patientColumns}
          rowKey={(e) => e.id}
          searchable
          searchPlaceholder="Filter patients…"
          csvFilename="careguard_doctor_patients.csv"
          pageSize={6}
          onRowClick={(e) => nav(`/patients/${e.id}?tab=discharge`)}
        />
      </Card>

      {/* Readiness funnel & Override reasons */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <ChartCard
          title="Discharge-readiness funnel"
          subtitle="Current inpatient readiness breakdown (separate from ML risk score)"
          chart={
            <div className="h-60 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ReBarChart data={s.readiness_funnel} layout="vertical" margin={{ top: 6, right: 16, left: 4, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" horizontal={false} />
                  <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11, fill: "var(--ink-2)" }} />
                  <YAxis type="category" dataKey="label" width={116} tick={{ fontSize: 10.5, fill: "var(--ink-2)" }} />
                  <ReTooltip contentStyle={{ background: "var(--surface)", borderColor: "var(--line)", borderRadius: "12px", fontSize: "12px" }} />
                  <Bar dataKey="count" name="Inpatients" radius={[0, 8, 8, 0]}>
                    {s.readiness_funnel.map((entry) => {
                      const fill =
                        entry.stage === "FIT_FOR_DISCHARGE"
                          ? "#12B76A"
                          : entry.stage === "NOT_FIT_FOR_DISCHARGE"
                          ? "#D92D20"
                          : entry.stage === "DISCHARGE_POSTPONED"
                          ? "#F79009"
                          : "#334859";
                      return <Cell key={entry.stage} fill={fill} />;
                    })}
                  </Bar>
                </ReBarChart>
              </ResponsiveContainer>
            </div>
          }
          table={
            <table className="data">
              <thead><tr><th>Readiness state</th><th className="num">Inpatients</th></tr></thead>
              <tbody>
                {s.readiness_funnel.map((f) => (
                  <tr key={f.stage}><td>{f.label}</td><td className="num">{f.count}</td></tr>
                ))}
              </tbody>
            </table>
          }
        />

        <ChartCard
          title="Override & rejection reasons"
          subtitle={`Clinician modifications (${s.modified_plans_count} plans modified in range)`}
          chart={
            !s.override_reasons.length ? (
              <EmptyState title="No rejected plan overrides in range" description="Rejection reason codes appear here when a clinician rejects a draft." />
            ) : (
              <div className="h-60 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ReBarChart data={s.override_reasons} margin={{ top: 10, right: 12, left: -12, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" vertical={false} />
                    <XAxis dataKey="reason" tick={{ fontSize: 11, fill: "var(--ink-2)" }} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "var(--ink-2)" }} />
                    <ReTooltip contentStyle={{ background: "var(--surface)", borderColor: "var(--line)", borderRadius: "12px", fontSize: "12px" }} />
                    <Bar dataKey="count" name="Count" fill="#0B9B6C" radius={[8, 8, 0, 0]} />
                  </ReBarChart>
                </ResponsiveContainer>
              </div>
            )
          }
          table={
            <table className="data">
              <thead><tr><th>Reason code</th><th className="num">Count</th></tr></thead>
              <tbody>
                {s.override_reasons.map((r) => (
                  <tr key={r.reason}><td>{r.reason}</td><td className="num">{r.count}</td></tr>
                ))}
              </tbody>
            </table>
          }
        />
      </div>

      {/* Readiness gaps heatmap & Risk trajectory */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="space-y-3">
          <div>
            <h2 className="text-base font-bold m-0">Readiness checklist gaps heatmap</h2>
            <p className="text-xs text-ink-2 m-0">Open mandatory checklist items across current inpatients.</p>
          </div>
          <div className="space-y-2">
            {s.readiness_gaps_heatmap.map((item) => {
              const pctOpen = Math.round(item.gap_rate * 100);
              const tone = pctOpen >= 60 ? "bg-[#D92D20]" : pctOpen >= 30 ? "bg-[#F79009]" : "bg-[#12B76A]";
              return (
                <div key={item.item_key} className="rounded-xl border border-[color:var(--line)] p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-ink">{item.label}</span>
                    <span className="tabular-nums text-ink-2">
                      {item.open} open / {item.total} ({pctOpen}%)
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-surface-2 overflow-hidden">
                    <div className={`h-full rounded-full ${tone}`} style={{ width: `${Math.max(4, pctOpen)}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        </Card>

        <ChartCard
          title="Risk trajectory for selected patient"
          subtitle="Stage-by-stage score progression (Admission → Pre-discharge)"
          actions={
            s.risk_trajectories.length > 0 && (
              <select
                aria-label="Select patient for risk trajectory"
                value={activeTraj?.encounter_id ?? ""}
                onChange={(e) => setSelectedTrajId(Number(e.target.value))}
                className="px-2.5 py-1 text-xs font-semibold rounded-xl border border-[color:var(--line-strong)] bg-surface text-ink max-w-[200px]"
              >
                {s.risk_trajectories.map((t) => (
                  <option key={t.encounter_id} value={t.encounter_id}>
                    {t.patient_name} ({t.encounter_code})
                  </option>
                ))}
              </select>
            )
          }
          chart={
            !activeTraj ? (
              <EmptyState title="No scored trajectories yet" description="Evaluate a patient to plot their risk trajectory." />
            ) : (
              <div className="space-y-3">
                <div className="h-52 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart
                      data={activeTraj.points.map((p) => ({ ...p, pct: Number((p.probability * 100).toFixed(1)) }))}
                      margin={{ top: 10, right: 12, left: -12, bottom: 0 }}
                    >
                      <defs>
                        <linearGradient id="trajGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="#0B9B6C" stopOpacity={0.42} />
                          <stop offset="100%" stopColor="#14B8A6" stopOpacity={0.04} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" vertical={false} />
                      <XAxis dataKey="stage" tick={{ fontSize: 11, fill: "var(--ink-2)" }} />
                      <YAxis domain={[0, 50]} unit="%" tick={{ fontSize: 11, fill: "var(--ink-2)" }} />
                      <ReTooltip contentStyle={{ background: "var(--surface)", borderColor: "var(--line)", borderRadius: "12px", fontSize: "12px" }} />
                      <Area type="monotone" dataKey="pct" name="Risk %" stroke="#0B9B6C" strokeWidth={2.5} fill="url(#trajGrad)" />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
                <ThirtyDayRibbon daysElapsed={4} title="Post-discharge 30-day window preview" />
              </div>
            )
          }
          table={
            activeTraj ? (
              <table className="data">
                <thead><tr><th>Stage</th><th className="num">Probability</th><th>Band</th><th>Time</th></tr></thead>
                <tbody>
                  {activeTraj.points.map((p, idx) => (
                    <tr key={idx}><td>{p.stage}</td><td className="num">{pct(p.probability)}</td><td><RiskBadge band={p.band} /></td><td className="text-xs">{dateTime(p.at)}</td></tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <EmptyState title="No trajectory points" />
            )
          }
        />
      </div>

      {/* 30-second Clinical Brief Drawer (NO keyboard shortcuts for approve/reject/discharge) */}
      <Drawer
        open={briefOpen}
        onClose={() => setBriefOpen(false)}
        title={briefData ? `${briefData.patient.full_name} — 30-Second Clinical Brief` : "30-Second Clinical Brief"}
        subtitle={briefData ? `${briefData.patient.mrn} · ${briefData.encounter_code} · ${briefData.department.name}` : undefined}
        footer={
          briefData && (
            <>
              <Button variant="secondary" onClick={() => setBriefOpen(false)}>Close</Button>
              <Link className="btn primary" to={`/patients/${briefData.id}?tab=discharge`} onClick={() => setBriefOpen(false)}>
                <FileText className="w-4 h-4" /> Open Discharge Review
              </Link>
            </>
          )
        }
      >
        {briefLoading ? (
          <DashboardSkeleton />
        ) : !briefData ? (
          <ErrorState message="Could not load clinical brief." />
        ) : (
          <div className="space-y-4">
            <div className="flex items-center gap-2 flex-wrap">
              <StatusChip status={briefData.readiness} label={briefData.readiness_label} />
              <StatusChip status={briefData.status} />
              {briefData.patient.is_synthetic && <SyntheticBadge />}
            </div>

            {briefData.prediction ? (
              <Card className="bg-surface-2/40">
                <RiskRing
                  probability={briefData.prediction.probability}
                  band={briefData.prediction.band}
                  timesBaseline={briefData.prediction.times_baseline}
                />
                {briefData.prediction.confidence && (
                  <p className="text-xs text-ink-2 mt-2 m-0">
                    Confidence: <strong>{briefData.prediction.confidence.level}</strong> · inputs{" "}
                    {pct(briefData.prediction.confidence.completeness, 0)} complete
                  </p>
                )}
              </Card>
            ) : (
              <EmptyState title="Not evaluated yet" description="Open Discharge Review to evaluate and score this patient." />
            )}

            {briefData.explanation && (
              <div className="space-y-2">
                <h3 className="text-sm font-bold text-ink m-0 flex items-center gap-1.5">
                  <Activity className="w-4 h-4 text-role" /> Top risk drivers
                </h3>
                <ul className="space-y-1.5 list-none p-0 m-0 text-xs">
                  {[...briefData.explanation.increases.slice(0, 4), ...briefData.explanation.decreases.slice(0, 2)].map((d) => (
                    <li key={d.feature} className="rounded-xl bg-surface-2/60 px-3 py-2 flex items-center justify-between gap-2">
                      <span>{d.sentence}</span>
                      <span className={`font-bold tabular-nums ${d.contribution > 0 ? "text-[var(--red-text)]" : "text-[var(--green-text)]"}`}>
                        {d.contribution > 0 ? "+" : ""}
                        {(d.contribution * 100).toFixed(1)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {briefData.medication_flags.length > 0 && (
              <div className="space-y-1.5">
                <h3 className="text-sm font-bold text-ink m-0">Medication flags</h3>
                <ul className="list-disc pl-5 text-xs space-y-1 m-0">
                  {briefData.medication_flags.map((f) => (
                    <li key={f.key}>{f.text}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="space-y-1.5">
              <h3 className="text-sm font-bold text-ink m-0">
                Open checklist items ({briefData.open_checklist_items})
              </h3>
              <ul className="list-none p-0 m-0 space-y-1 text-xs">
                {briefData.readiness_items
                  .filter((i) => i.status !== "DONE" && i.status !== "NA")
                  .map((i) => (
                    <li key={i.item_key} className="flex items-center justify-between gap-2 py-1 border-b border-[color:var(--line)]">
                      <span>{i.label}</span>
                      <StatusChip status={i.status} />
                    </li>
                  ))}
              </ul>
            </div>
          </div>
        )}
      </Drawer>
    </div>
  );
}
