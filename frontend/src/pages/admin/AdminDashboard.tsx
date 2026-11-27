import { useState } from "react";
import { Link } from "react-router-dom";
import {
  Area,
  AreaChart,
  Bar,
  BarChart as ReBarChart,
  CartesianGrid,
  Legend,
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
  Layers,
  RotateCcw,
  ShieldCheck,
  Users,
} from "lucide-react";
import { api, errorText, post, useApi } from "../../api";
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

interface AdminSummary {
  generated_at: string;
  kpis: {
    total_patients: number;
    admitted_now: number;
    discharged_total: number;
    admissions_in_window: number;
    active_users: number;
    total_users: number;
    ai_evaluations: number;
    ai_drafted_plans: number;
    follow_up_completion: number | null;
    overdue_now: number;
    open_escalations: number;
  };
  sparklines: {
    patients: number[];
    logins: number[];
    evaluations: number[];
    completions: number[];
    escalations: number[];
  };
  activity_trend: {
    date: string;
    admissions: number;
    discharges: number;
    evaluations: number;
    logins: number;
  }[];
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
  demo: {
    demo_mode: boolean;
    clock_offset_seconds: number;
    simulated_now: string;
    real_now: string;
  };
}

export function AdminDashboard() {
  const [range, setRange] = useState<DateRangeValue>({ preset: "30d", startDate: "", endDate: "" });
  const [departmentId, setDepartmentId] = useState("");
  const toast = useToast();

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
        "/api/audit-logs/verify"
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
    } catch (e) {
      toast("error", errorText(e));
    } finally {
      setClockBusy(false);
    }
  }

  if (summary.loading && !summary.data) return <DashboardSkeleton />;
  if (summary.error && !summary.data) return <ErrorState message={summary.error} onRetry={summary.reload} />;

  const s = summary.data!;
  const k = s.kpis;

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
      render: (d) => (
        <StatusChip status={d.is_active ? "COMPLETED" : "CANCELLED"} label={d.is_active ? "Active" : "Inactive"} />
      ),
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

  const showSetup =
    s.departments.length === 0 ||
    k.total_users <= 5 ||
    k.total_patients === 0 ||
    (guides.data?.length ?? 0) === 0;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Hospital operations & governance"
        subtitle="Live hospital volumes, staff accounts, department occupancy, and tamper-evident audit receipts."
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
        onRefresh={summary.reload}
      />

      {/* Live KPI Row (dynamic data & live window sparklines) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3" data-tour="kpis">
        <KpiCard
          hero
          label="Total patients"
          value={num(k.total_patients)}
          numericValue={k.total_patients}
          hint={`${num(k.admitted_now)} admitted · ${num(k.discharged_total)} discharged`}
          sparkline={s.sparklines.patients}
          icon={<Users className="w-4 h-4" />}
          to="/patients"
        />
        <KpiCard
          label="Active users"
          value={`${k.active_users}/${k.total_users}`}
          hint="Across 5 roles"
          sparkline={s.sparklines.logins}
          icon={<ShieldCheck className="w-4 h-4" />}
          to="/admin/users"
        />
        <KpiCard
          label="AI evaluations"
          value={num(k.ai_evaluations)}
          numericValue={k.ai_evaluations}
          hint={`${k.ai_drafted_plans} AI-drafted plans`}
          sparkline={s.sparklines.evaluations}
          icon={<Cpu className="w-4 h-4" />}
          to="/admin/ai?tab=activity"
        />
        <KpiCard
          label="Follow-ups completed"
          value={pct(k.follow_up_completion, 0)}
          hint={`${k.overdue_now} overdue`}
          sparkline={s.sparklines.completions}
          tone="ok"
          icon={<Activity className="w-4 h-4" />}
          to="/admin/performance"
        />
        <KpiCard
          label="Open escalations"
          value={num(k.open_escalations)}
          numericValue={k.open_escalations}
          hint="Post-discharge SLA"
          sparkline={s.sparklines.escalations}
          tone={k.open_escalations ? "alert" : undefined}
          icon={<AlertTriangle className="w-4 h-4" />}
          to="/escalations"
        />
      </div>

      {/* Primary Graphs First: Dynamic Department Volume & Hospital Activity Trend */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <ChartCard
          title="Department volume & bed occupancy"
          subtitle="Live admitted and discharged patients by department"
          chart={
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ReBarChart data={s.departments} margin={{ top: 10, right: 16, left: -12, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" vertical={false} />
                  <XAxis dataKey="name" interval={0} tick={{ fontSize: 11, fill: "var(--ink-2)" }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "var(--ink-2)" }} />
                  <ReTooltip
                    contentStyle={{
                      background: "var(--surface)",
                      borderColor: "var(--line)",
                      borderRadius: "12px",
                      fontSize: "12px",
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: "12px" }} />
                  <Bar dataKey="admitted" name="Admitted" fill="#0B9B6C" radius={[6, 6, 0, 0]} />
                  <Bar dataKey="discharged" name="Discharged" fill="#64748B" radius={[6, 6, 0, 0]} />
                </ReBarChart>
              </ResponsiveContainer>
            </div>
          }
          table={
            <table className="data">
              <thead>
                <tr>
                  <th>Department</th>
                  <th className="num">Admitted</th>
                  <th className="num">Discharged</th>
                  <th className="num">Patients</th>
                </tr>
              </thead>
              <tbody>
                {s.departments.map((d) => (
                  <tr key={d.id}>
                    <td>{d.name}</td>
                    <td className="num">{d.admitted}</td>
                    <td className="num">{d.discharged}</td>
                    <td className="num">{d.patients}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          }
        />

        <ChartCard
          title="Hospital activity & evaluations trend"
          subtitle="Live daily admissions, discharges, and AI evaluations in selected range"
          chart={
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={s.activity_trend} margin={{ top: 10, right: 16, left: -12, bottom: 4 }}>
                  <defs>
                    <linearGradient id="admAreaGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#0B9B6C" stopOpacity={0.35} />
                      <stop offset="100%" stopColor="#0B9B6C" stopOpacity={0.02} />
                    </linearGradient>
                    <linearGradient id="evalAreaGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#64748B" stopOpacity={0.28} />
                      <stop offset="100%" stopColor="#64748B" stopOpacity={0.02} />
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
                  <Legend wrapperStyle={{ fontSize: "12px" }} />
                  <Area type="monotone" dataKey="admissions" name="Admissions" stroke="#0B9B6C" strokeWidth={2.4} fill="url(#admAreaGrad)" />
                  <Area type="monotone" dataKey="evaluations" name="AI evaluations" stroke="#14B8A6" strokeWidth={2} fill="none" />
                  <Area type="monotone" dataKey="discharges" name="Discharges" stroke="#64748B" strokeWidth={2} fill="url(#evalAreaGrad)" />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          }
          table={
            <table className="data">
              <thead>
                <tr>
                  <th>Date</th>
                  <th className="num">Admissions</th>
                  <th className="num">AI evals</th>
                  <th className="num">Discharges</th>
                </tr>
              </thead>
              <tbody>
                {s.activity_trend.slice(-14).map((d) => (
                  <tr key={d.date}>
                    <td>{d.date}</td>
                    <td className="num">{d.admissions}</td>
                    <td className="num">{d.evaluations}</td>
                    <td className="num">{d.discharges}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          }
        />
      </div>

      {/* Secondary Graphs: Users by role & Login activity */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <ChartCard
          title="Users by role (active vs inactive)"
          subtitle="Live account distribution across all 5 clinical and operational roles"
          chart={
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ReBarChart data={s.users_by_role} margin={{ top: 10, right: 16, left: -12, bottom: 4 }}>
                  <defs>
                    <linearGradient id="adminBarGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#0B9B6C" stopOpacity={0.95} />
                      <stop offset="100%" stopColor="#14B8A6" stopOpacity={0.78} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" vertical={false} />
                  <XAxis dataKey="label" interval={0} tick={{ fontSize: 11, fill: "var(--ink-2)" }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "var(--ink-2)" }} />
                  <ReTooltip
                    contentStyle={{
                      background: "var(--surface)",
                      borderColor: "var(--line)",
                      borderRadius: "12px",
                      fontSize: "12px",
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: "12px" }} />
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
                <AreaChart data={s.login_trend} margin={{ top: 10, right: 16, left: -12, bottom: 4 }}>
                  <defs>
                    <linearGradient id="loginAreaGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#0B9B6C" stopOpacity={0.42} />
                      <stop offset="100%" stopColor="#0B9B6C" stopOpacity={0.03} />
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
                  <Legend wrapperStyle={{ fontSize: "12px" }} />
                  <Area type="monotone" dataKey="logins" name="Sign-ins" stroke="#0B9B6C" strokeWidth={2.5} fill="url(#loginAreaGrad)" />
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

      {/* Getting started placed below the graphs */}
      {showSetup && (
        <Section title="Getting started" tour="getting-started">
          <ol className="checklist">
            {[
              { done: s.departments.length > 0, text: "Add departments with bed counts", to: "/admin/departments", detail: `${s.departments.length} configured` },
              { done: k.total_users > 5, text: "Create staff accounts across all roles", to: "/admin/users", detail: `${k.total_users} accounts` },
              { done: (guides.data?.length ?? 0) > 0, text: "Upload hospital guidelines for AI grounding", to: "/admin/ai?tab=knowledge", detail: `${guides.data?.length ?? 0} docs` },
              { done: k.total_patients > 0, text: "Front Desk admits the first patient", to: "/patients", detail: `${k.total_patients} patients` },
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

      {/* Departments table + Demo-mode controls */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <Card className="lg:col-span-2 space-y-3" tour="departments-chart">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-role" aria-hidden="true" />
              <h2 className="text-base font-bold m-0">Departments &amp; patient counts</h2>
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
