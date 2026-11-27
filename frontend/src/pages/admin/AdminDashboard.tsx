import { useState } from "react";
import { Link } from "react-router-dom";
import {
  Area,
  AreaChart,
  Bar,
  BarChart as ReBarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip as ReTooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  Activity,
  AlertTriangle,
  Clock,
  Cpu,
  Database,
  Layers,
  MessageSquareWarning,
  RotateCcw,
  Server,
  ShieldCheck,
  Users,
} from "lucide-react";
import { api, errorText, post, useApi, type Health } from "../../api";
import { DashboardToolbar } from "../../components/DashboardToolbar";
import {
  Button,
  Card,
  ChartCard,
  DataTable,
  DashboardSkeleton,
  ErrorState,
  KpiCard,
  Modal,
  StatusChip,
  SyntheticBadge,
  useToast,
  type Column,
  type DateRangeValue,
} from "../../components/ds";
import { PageHeader, Section } from "../../components/ui";
import { dateTime, num, pct } from "../../format";
import { useDashboardData } from "../../hooks/useDashboardData";
import type { Department } from "../../types";

interface Overview {
  total_patients: number;
  current_admissions: number;
  discharges: number;
  departments: { id: number; name: string; is_active: boolean; patients: number; admitted: number; discharged: number }[];
  readmissions: { verified_readmitted: number; verified_not_readmitted: number; unknown: number; note: string };
  interventions: { total: number; by_status: Record<string, number> };
  users: { total: number; active: number };
}

interface AdminSummary {
  generated_at: string;
  users_by_role: { role: string; label: string; total: number; active: number; inactive: number }[];
  departments: {
    id: number;
    name: string;
    is_active: boolean;
    bed_count: number | null;
    occupied_beds: number;
    patients: number;
    admitted: number;
    discharged: number;
  }[];
  recent_audit: {
    id: number;
    at: string;
    user: string;
    role: string;
    action: string;
    activity: string;
    entity: string;
    entity_id: string | null;
    hash: string;
  }[];
  login_trend: { date: string; logins: number }[];
  messaging: {
    channel_mode: string;
    total_scheduled: number;
    pending: number;
    sent: number;
    failed: number;
    simulated_events: number;
    recent_failed: { id: number; channel: string; template_key: string; error: string; at: string }[];
  };
  demo: {
    demo_mode: boolean;
    clock_offset_seconds: number;
    simulated_now: string;
    real_now: string;
  };
}

interface Analytics {
  funnel: { step: string; count: number }[];
  kpis: {
    ai_evaluations: number;
    ai_drafted_plans: number;
    clinician_agreement_rate: number | null;
    follow_up_completion: number | null;
    overdue_now: number;
    verified_readmission_rate: number | null;
    open_escalations: number;
  };
}

export function AdminDashboard() {
  const [range, setRange] = useState<DateRangeValue>({ preset: "30d", startDate: "", endDate: "" });
  const [departmentId, setDepartmentId] = useState("");
  const toast = useToast();

  const overview = useApi<Overview>("/api/admin/overview");
  const analytics = useApi<Analytics>("/api/admin/analytics");
  const health = useApi<Health>("/api/health");
  const depts = useApi<Department[]>("/api/departments");
  const guides = useApi<unknown[]>("/api/guidelines");
  const summary = useDashboardData<AdminSummary>("/api/analytics/admin-summary", range, departmentId);

  const [verifyMsg, setVerifyMsg] = useState<{ valid: boolean; text: string } | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [clockBusy, setClockBusy] = useState(false);

  async function verifyChain() {
    setVerifying(true);
    try {
      const v = await api<{ valid: boolean; checked: number; broken_at_id: number | null; limitation: string }>(
        "/api/audit-logs/verify",
      );
      const text = v.valid
        ? `Chain verified: ${v.checked} entries intact.`
        : `Chain broken at entry #${v.broken_at_id}.`;
      setVerifyMsg({ valid: v.valid, text: `${text} ${v.limitation}` });
      toast(v.valid ? "ok" : "error", text);
    } catch (e) {
      toast("error", errorText(e));
    } finally {
      setVerifying(false);
    }
  }

  async function advanceClock(hours: number, label: string) {
    setClockBusy(true);
    try {
      await post("/api/demo/advance", { hours });
      window.dispatchEvent(new Event("careguard:clock"));
      toast("ok", `Simulated clock moved forward ${label}`);
      summary.reload();
      health.reload();
    } catch (e) {
      toast("error", errorText(e));
    } finally {
      setClockBusy(false);
    }
  }

  async function resetClock() {
    setClockBusy(true);
    try {
      await post("/api/demo/clock/reset");
      window.dispatchEvent(new Event("careguard:clock"));
      toast("ok", "Clock reset to real time");
      setConfirmReset(false);
      summary.reload();
      health.reload();
    } catch (e) {
      toast("error", errorText(e));
    } finally {
      setClockBusy(false);
    }
  }

  if (summary.loading && !summary.data) return <DashboardSkeleton />;
  if (summary.error && !summary.data) return <ErrorState message={summary.error} onRetry={summary.reload} />;

  const s = summary.data!;
  const ov = overview.data;
  const an = analytics.data;
  const h = health.data;

  const deptColumns: Column<AdminSummary["departments"][number]>[] = [
    {
      key: "name",
      header: "Department",
      sortValue: (d) => d.name,
      exportValue: (d) => d.name,
      render: (d) => <span className="font-semibold text-ink">{d.name}</span>,
    },
    {
      key: "patients",
      header: "Patients",
      align: "right",
      sortValue: (d) => d.patients,
      exportValue: (d) => d.patients,
      render: (d) => <span className="tabular-nums">{num(d.patients)}</span>,
    },
    {
      key: "admitted",
      header: "Admitted",
      align: "right",
      sortValue: (d) => d.admitted,
      exportValue: (d) => d.admitted,
      render: (d) => <span className="tabular-nums">{num(d.admitted)}</span>,
    },
    {
      key: "discharged",
      header: "Discharged",
      align: "right",
      sortValue: (d) => d.discharged,
      exportValue: (d) => d.discharged,
      render: (d) => <span className="tabular-nums">{num(d.discharged)}</span>,
    },
    {
      key: "beds",
      header: "Beds",
      align: "right",
      sortValue: (d) => d.occupied_beds,
      exportValue: (d) => `${d.occupied_beds}/${d.bed_count ?? "-"}`,
      render: (d) => (
        <span className="tabular-nums">
          {d.occupied_beds} / {d.bed_count ?? "—"}
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      sortValue: (d) => (d.is_active ? "Active" : "Inactive"),
      exportValue: (d) => (d.is_active ? "Active" : "Inactive"),
      render: (d) => <StatusChip status={d.is_active ? "COMPLETED" : "CANCELLED"} label={d.is_active ? "Active" : "Inactive"} />,
    },
  ];

  const auditColumns: Column<AdminSummary["recent_audit"][number]>[] = [
    {
      key: "at",
      header: "Time",
      sortValue: (r) => r.at,
      exportValue: (r) => r.at,
      render: (r) => <span className="text-xs whitespace-nowrap">{dateTime(r.at)}</span>,
    },
    {
      key: "user",
      header: "Actor",
      sortValue: (r) => r.user,
      exportValue: (r) => `${r.user} (${r.role})`,
      render: (r) => (
        <div>
          <div className="font-semibold text-xs text-ink">{r.user}</div>
          <div className="text-[11px] text-ink-2">{r.role}</div>
        </div>
      ),
    },
    {
      key: "activity",
      header: "Activity",
      sortValue: (r) => r.activity,
      exportValue: (r) => r.activity,
      render: (r) => (
        <div>
          <div className="text-xs font-medium text-ink">{r.activity}</div>
          <div className="text-[11px] text-ink-2">
            {r.entity}
            {r.entity_id ? ` #${r.entity_id}` : ""}
          </div>
        </div>
      ),
    },
    {
      key: "hash",
      header: "Receipt",
      sortValue: (r) => r.hash,
      exportValue: (r) => r.hash,
      render: (r) => <span className="mono text-xs">{r.hash}</span>,
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Hospital operations & governance"
        subtitle="Live system health, staff accounts, department volumes, messaging delivery, and tamper-evident audit receipts."
        actions={
          <>
            <Link className="btn small" to="/admin/users">Manage users</Link>
            <Link className="btn primary small" to="/admin/ai">AI Governance</Link>
          </>
        }
      />

      <DashboardToolbar
        range={range}
        onRangeChange={setRange}
        departmentId={departmentId}
        onDepartmentChange={setDepartmentId}
        departments={depts.data}
        lastUpdated={summary.lastUpdated}
        onRefresh={() => {
          summary.reload();
          overview.reload();
          health.reload();
        }}
      />

      {/* Setup guide if fresh DB */}
      {ov && (ov.departments.length === 0 || ov.users.total <= 5 || ov.total_patients === 0 || (guides.data?.length ?? 0) === 0) && (
        <Section title="Getting started" tour="getting-started">
          <ol className="checklist">
            {[
              { done: ov.departments.length > 0, text: "Add departments with bed counts", to: "/admin/departments", detail: `${ov.departments.length} configured` },
              { done: ov.users.total > 5, text: "Create staff accounts across all roles", to: "/admin/users", detail: `${ov.users.total} accounts` },
              { done: (guides.data?.length ?? 0) > 0, text: "Upload hospital guidelines for AI grounding", to: "/admin/ai?tab=knowledge", detail: `${guides.data?.length ?? 0} docs` },
              { done: ov.total_patients > 0, text: "Front Desk admits the first patient", to: "/patients", detail: `${ov.total_patients} patients` },
            ].map((step, i) => (
              <li key={step.text}>
                <StatusChip status={step.done ? "COMPLETED" : "PENDING"} label={step.done ? "Done" : `Step ${i + 1}`} />
                <span className="grow text-sm">
                  {step.text} <span className="cell-sub">{step.detail}</span>
                </span>
                <Link className={`btn small ${step.done ? "" : "primary"}`} to={step.to}>
                  {step.done ? "Open" : "Start"}
                </Link>
              </li>
            ))}
          </ol>
        </Section>
      )}

      {/* Top KPI row */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3" data-tour="kpis">
        <KpiCard
          hero
          label="Total patients"
          value={num(ov?.total_patients)}
          numericValue={ov?.total_patients}
          hint={`${num(ov?.current_admissions)} admitted · ${num(ov?.discharges)} discharged`}
          icon={<Users className="w-4 h-4" />}
          to="/patients"
        />
        <KpiCard
          label="Active users"
          value={`${ov?.users.active ?? 0}/${ov?.users.total ?? 0}`}
          hint="Across 5 roles"
          icon={<ShieldCheck className="w-4 h-4" />}
          to="/admin/users"
        />
        <KpiCard
          label="AI evaluations"
          value={num(an?.kpis.ai_evaluations)}
          numericValue={an?.kpis.ai_evaluations}
          hint={`${an?.kpis.ai_drafted_plans ?? 0} AI-drafted plans`}
          icon={<Cpu className="w-4 h-4" />}
          to="/admin/ai?tab=activity"
        />
        <KpiCard
          label="Follow-ups completed"
          value={pct(an?.kpis.follow_up_completion, 0)}
          hint={`${an?.kpis.overdue_now ?? 0} overdue`}
          tone="ok"
          icon={<Activity className="w-4 h-4" />}
          to="/admin/performance"
        />
        <KpiCard
          label="Failed messages"
          value={s.messaging.failed}
          numericValue={s.messaging.failed}
          hint={`Channel: ${s.messaging.channel_mode}`}
          tone={s.messaging.failed ? "alert" : "ok"}
          icon={<MessageSquareWarning className="w-4 h-4" />}
        />
        <KpiCard
          label="Open escalations"
          value={num(an?.kpis.open_escalations)}
          numericValue={an?.kpis.open_escalations}
          hint="Post-discharge SLA"
          tone={an?.kpis.open_escalations ? "alert" : undefined}
          icon={<AlertTriangle className="w-4 h-4" />}
          to="/escalations"
        />
      </div>

      {/* System Health + Demo Controls */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <Card className="lg:col-span-2 space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <Server className="w-4 h-4 text-role" aria-hidden="true" />
              <h2 className="text-base font-bold m-0">System health</h2>
            </div>
            {h && (
              <StatusChip
                status={h.status === "ok" ? "COMPLETED" : "OVERDUE"}
                label={h.status === "ok" ? "All services healthy" : "Degraded"}
              />
            )}
          </div>
          {h ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
              <div className="rounded-xl bg-surface-2 p-3">
                <div className="text-ink-2">API & Model</div>
                <div className="font-bold text-sm text-ink mt-0.5 tabular-nums">v{h.version}</div>
                <div className="text-[11px] text-ink-2 truncate">{h.model_version ?? "Model missing"}</div>
              </div>
              <div className="rounded-xl bg-surface-2 p-3">
                <div className="text-ink-2 inline-flex items-center gap-1"><Database className="w-3 h-3" /> Database</div>
                <div className="font-bold text-sm text-ink mt-0.5">{h.database.status}</div>
                <div className="text-[11px] text-ink-2 uppercase">{h.database.dialect}</div>
              </div>
              <div className="rounded-xl bg-surface-2 p-3">
                <div className="text-ink-2">Memory (RSS)</div>
                <div className="font-bold text-sm text-ink mt-0.5 tabular-nums">{h.memory_rss_mb} MB</div>
                <div className="text-[11px] text-ink-2">After load: {h.memory_rss_mb_after_model_load ?? "—"} MB</div>
              </div>
              <div className="rounded-xl bg-surface-2 p-3">
                <div className="text-ink-2">Queue depth</div>
                <div className="font-bold text-sm text-ink mt-0.5 tabular-nums">{h.queue_depth ?? 0}</div>
                <div className="text-[11px] text-ink-2">Explainer: {h.explainer}</div>
              </div>
              <div className="rounded-xl bg-surface-2 p-3">
                <div className="text-ink-2">Last cron tick</div>
                <div className="font-bold text-sm text-ink mt-0.5">{h.last_tick_at ? dateTime(h.last_tick_at) : "Never"}</div>
                <div className="text-[11px] text-ink-2">Channel: {h.channel_mode}</div>
              </div>
              <div className="rounded-xl bg-surface-2 p-3">
                <div className="text-ink-2">Clock offset</div>
                <div className="font-bold text-sm text-ink mt-0.5 tabular-nums">
                  {h.clock_offset_seconds ? `${(h.clock_offset_seconds / 3600).toFixed(1)}h ahead` : "0h (Real time)"}
                </div>
                <div className="text-[11px] text-ink-2">Email: {h.email_delivery}</div>
              </div>
            </div>
          ) : (
            <p className="text-xs text-ink-2">Loading health…</p>
          )}
        </Card>

        {/* Clearly marked Demo-mode controls card */}
        <Card className="border-amber-400/50 bg-[var(--amber-soft)]/30 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-[var(--amber-text)]" aria-hidden="true" />
              <h2 className="text-base font-bold m-0">Demo-mode controls</h2>
            </div>
            <SyntheticBadge label={s.demo.demo_mode ? "DEMO ON" : "DEMO OFF"} />
          </div>
          <p className="text-xs text-ink-2 m-0">
            Move the simulated application clock forward to test overdue SLAs and 30-day outcomes without waiting. Sessions use real time.
          </p>
          <div className="text-xs rounded-xl bg-surface p-2.5 border border-[color:var(--line)]">
            <div className="text-ink-2">Application time</div>
            <div className="font-bold text-ink tabular-nums">{dateTime(s.demo.simulated_now)}</div>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" disabled={clockBusy || !s.demo.demo_mode} onClick={() => advanceClock(1, "1 hour")}>+1h</Button>
            <Button size="sm" disabled={clockBusy || !s.demo.demo_mode} onClick={() => advanceClock(24, "1 day")}>+1d</Button>
            <Button size="sm" disabled={clockBusy || !s.demo.demo_mode} onClick={() => advanceClock(24 * 7, "7 days")}>+7d</Button>
            <Button
              size="sm"
              variant="danger"
              disabled={clockBusy || !s.demo.clock_offset_seconds}
              icon={<RotateCcw className="w-3 h-3" />}
              onClick={() => setConfirmReset(true)}
            >
              Reset
            </Button>
            <Link className="btn small ghost" to="/admin/time-machine">Full Time Machine</Link>
          </div>
        </Card>
      </div>

      {/* Charts: Users by role & Login activity trend */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <ChartCard
          title="Users by role (active vs inactive)"
          subtitle="Live account distribution across all 5 clinical and operational roles"
          chart={
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ReBarChart data={s.users_by_role} margin={{ top: 10, right: 12, left: -12, bottom: 0 }}>
                  <defs>
                    <linearGradient id="adminBarGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#4F46E5" stopOpacity={0.95} />
                      <stop offset="100%" stopColor="#8B5CF6" stopOpacity={0.75} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: "var(--ink-2)" }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "var(--ink-2)" }} />
                  <ReTooltip
                    contentStyle={{
                      background: "var(--surface)",
                      borderColor: "var(--line)",
                      borderRadius: "12px",
                      fontSize: "12px",
                    }}
                  />
                  <Bar dataKey="active" name="Active" stackId="a" fill="url(#adminBarGrad)" radius={[6, 6, 0, 0]} />
                  <Bar dataKey="inactive" name="Inactive" stackId="a" fill="#94A3B8" radius={[6, 6, 0, 0]} />
                </ReBarChart>
              </ResponsiveContainer>
            </div>
          }
          table={
            <table className="data">
              <thead><tr><th>Role</th><th className="num">Active</th><th className="num">Inactive</th><th className="num">Total</th></tr></thead>
              <tbody>
                {s.users_by_role.map((u) => (
                  <tr key={u.role}><td>{u.label}</td><td className="num">{u.active}</td><td className="num">{u.inactive}</td><td className="num">{u.total}</td></tr>
                ))}
              </tbody>
            </table>
          }
        />

        <ChartCard
          title="Login activity trend"
          subtitle="Daily authenticated sessions within the selected date range"
          chart={
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={s.login_trend} margin={{ top: 10, right: 12, left: -12, bottom: 0 }}>
                  <defs>
                    <linearGradient id="loginAreaGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#0FB5AE" stopOpacity={0.45} />
                      <stop offset="100%" stopColor="#4F46E5" stopOpacity={0.04} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" vertical={false} />
                  <XAxis dataKey="date" tickFormatter={(d) => String(d).slice(5)} tick={{ fontSize: 11, fill: "var(--ink-2)" }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "var(--ink-2)" }} />
                  <ReTooltip
                    contentStyle={{
                      background: "var(--surface)",
                      borderColor: "var(--line)",
                      borderRadius: "12px",
                      fontSize: "12px",
                    }}
                  />
                  <Area type="monotone" dataKey="logins" name="Sign-ins" stroke="#0FB5AE" strokeWidth={2.5} fill="url(#loginAreaGrad)" />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          }
          table={
            <table className="data">
              <thead><tr><th>Date</th><th className="num">Sign-ins</th></tr></thead>
              <tbody>
                {s.login_trend.slice(-14).map((d) => (
                  <tr key={d.date}><td>{d.date}</td><td className="num">{d.logins}</td></tr>
                ))}
              </tbody>
            </table>
          }
        />
      </div>

      {/* Departments & Messaging channel status */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <Card className="lg:col-span-2 space-y-3" tour="departments-chart">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-role" aria-hidden="true" />
              <h2 className="text-base font-bold m-0">Departments & patient counts</h2>
            </div>
            <Link className="btn small" to="/admin/departments">Manage departments</Link>
          </div>
          <DataTable
            rows={s.departments}
            columns={deptColumns}
            rowKey={(d) => d.id}
            searchable
            searchPlaceholder="Filter departments…"
            csvFilename="careguard_departments.csv"
            pageSize={8}
          />
        </Card>

        <Card className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-bold m-0">Messaging channel</h2>
            <StatusChip status={s.messaging.failed > 0 ? "OVERDUE" : "COMPLETED"} label={s.messaging.channel_mode} />
          </div>
          <dl className="kv text-xs">
            <dt>Total scheduled</dt><dd>{s.messaging.total_scheduled}</dd>
            <dt>Sent / delivered</dt><dd>{s.messaging.sent}</dd>
            <dt>Pending</dt><dd>{s.messaging.pending}</dd>
            <dt>Failed</dt><dd className={s.messaging.failed ? "overdue-flag" : ""}>{s.messaging.failed}</dd>
            <dt>Simulated events</dt><dd>{s.messaging.simulated_events}</dd>
          </dl>
          {s.messaging.recent_failed.length > 0 ? (
            <div className="space-y-1.5 pt-2 border-t border-[color:var(--line)]">
              <div className="text-xs font-semibold text-[var(--red-text)]">Recent failures</div>
              {s.messaging.recent_failed.slice(0, 4).map((m) => (
                <div key={m.id} className="text-xs rounded-xl bg-[var(--red-soft)] p-2">
                  <div className="font-semibold">{m.channel} · {m.template_key}</div>
                  <div className="text-[11px] opacity-80">{m.error}</div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-ink-2 m-0 pt-2 border-t border-[color:var(--line)]">No failed messages in this window.</p>
          )}
        </Card>
      </div>

      {/* Recent Audit Events with Chain-Verify */}
      <Card className="space-y-3" tour="verify-chain">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div>
            <h2 className="text-base font-bold m-0">Recent audit events</h2>
            <p className="text-xs text-ink-2 m-0">SHA-256 hash-chained log across all clinical and operational actions.</p>
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="primary" loading={verifying} icon={<ShieldCheck className="w-3.5 h-3.5" />} onClick={verifyChain}>
              Verify chain
            </Button>
            <Link className="btn small" to="/admin/audit">Full audit log</Link>
          </div>
        </div>
        {verifyMsg && (
          <div role="status" className={`notice ${verifyMsg.valid ? "" : "alert"}`}>
            {verifyMsg.text}
          </div>
        )}
        <DataTable
          rows={s.recent_audit}
          columns={auditColumns}
          rowKey={(r) => r.id}
          csvFilename="careguard_recent_audit.csv"
          pageSize={8}
        />
      </Card>

      <Modal
        title="Reset simulated clock?"
        open={confirmReset}
        onClose={() => setConfirmReset(false)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmReset(false)}>Cancel</Button>
            <Button variant="danger" loading={clockBusy} onClick={resetClock}>Confirm reset</Button>
          </>
        }
      >
        <p className="text-sm text-ink-2 m-0">
          This returns the CareGuard application clock to real UTC time and records an entry in the audit log.
        </p>
      </Modal>
    </div>
  );
}
