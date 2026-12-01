import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Bar, BarChart as ReBarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip as ReTooltip, XAxis, YAxis } from "recharts";
import { AlertTriangle, CalendarCheck2, CheckCircle2, ClipboardCheck, Clock, MessageCircle, Users } from "lucide-react";
import { RemindersDialog } from "../../components/RemindersDialog";
import { useApi } from "../../api";
import { useAuth } from "../../auth";
import { DashboardToolbar } from "../../components/DashboardToolbar";
import {
  Card,
  ChartCard,
  DashboardSkeleton,
  EmptyState,
  ErrorState,
  KpiCard,
  StatusChip,
  ThirtyDayRibbon,
  type DateRangeValue,
} from "../../components/ds";
import { PageHeader, Section } from "../../components/ui";
import { dateTime } from "../../format";
import { useDashboardData } from "../../hooks/useDashboardData";
import type { Department, EncounterSummary, Intervention, WorklistRow } from "../../types";
import { IntakeTable } from "../frontdesk/FrontDeskDashboard";
import { WorklistTable } from "./Worklist";
import { HandoverTable, type HandoverRow } from "./Handovers";

type Due = Intervention & { patient: { mrn: string; full_name: string } };
interface Dash {
  scope: string;
  kpis: {
    assigned_patients: number;
    pending_activities: number;
    overdue_activities: number;
    completed_activities: number;
    escalated_cases: number;
  };
  patients: { pending: number; overdue: number; completed: number };
  priority: WorklistRow[];
  upcoming: Due[];
  overdue: Due[];
}

function DueList({ items, empty }: { items: Due[]; empty: string }) {
  if (!items.length) return <EmptyState title={empty} />;
  return (
    <ul className="checklist">
      {items.map((i) => (
        <li key={i.id}>
          <StatusChip status={i.display_status} label={i.display_label} />
          <Link to={`/care/${i.encounter_id}`} className="font-semibold text-sm text-ink no-underline hover:underline">
            {i.patient.full_name}
          </Link>
          <span className="text-xs text-ink-2">{i.description}</span>
          <span className="spacer" />
          <span className={`text-xs ${i.overdue ? "overdue-flag" : "text-ink-2"}`}>Due {dateTime(i.due_at)}</span>
        </li>
      ))}
    </ul>
  );
}

export function CoordinatorDashboard() {
  const { user } = useAuth();
  const nav = useNavigate();
  const [range, setRange] = useState<DateRangeValue>({ preset: "30d", startDate: "", endDate: "" });
  const [departmentId, setDepartmentId] = useState("");
  const depts = useApi<Department[]>("/api/departments");
  const { data, error, loading, lastUpdated, reload } = useDashboardData<Dash>("/api/dashboard/coordinator", range, departmentId);
  const handovers = useApi<{ items: HandoverRow[] }>("/api/handovers");
  const intake = useApi<{ scope: string; readmissions: EncounterSummary[]; unassigned: EncounterSummary[] }>("/api/dashboard/coordinator/intake");
  const [remindersOpen, setRemindersOpen] = useState(false);

  if (loading && !data) return <DashboardSkeleton />;
  if (error || !data) return <ErrorState message={error ?? "No data"} onRetry={reload} />;

  const k = data.kpis;
  const waiting = handovers.data?.items ?? [];
  const activityChart = [
    { name: "Pending", value: k.pending_activities, fill: "#0B9B6C" },
    { name: "Overdue", value: k.overdue_activities, fill: "#D92D20" },
    { name: "Completed", value: k.completed_activities, fill: "#12B76A" },
    { name: "Escalated", value: k.escalated_cases, fill: "#F79009" },
  ];

  return (
    <div className="space-y-5">
      <RemindersDialog open={remindersOpen} onClose={() => setRemindersOpen(false)} />
      <PageHeader
        title="Care coordination dashboard"
        subtitle={`Discharged patients with approved care plans (${data.scope}). You carry out doctor-approved plans and front-desk outreach; no clinical approvals.`}
        actions={
          <div className="flex items-center gap-2">
            {user?.role === "coordinator" && (
              <button type="button" className="btn small inline-flex items-center gap-1.5" onClick={() => setRemindersOpen(true)} data-tour="co-reminders">
                <MessageCircle className="w-3.5 h-3.5" /> Send follow-up reminders
              </button>
            )}
            <Link className="btn small" to="/front-desk">Front desk intake</Link>
            <Link className="btn primary small" to="/worklist">Open worklist</Link>
          </div>
        }
      />

      <DashboardToolbar
        range={range}
        onRangeChange={setRange}
        departmentId={departmentId}
        onDepartmentChange={setDepartmentId}
        departments={user?.role === "admin" ? depts.data : undefined}
        lastUpdated={lastUpdated}
        onRefresh={() => {
          reload();
          handovers.reload();
          intake.reload();
        }}
      />

      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3" data-tour="kpis">
        <KpiCard hero label="Discharge handovers" value={waiting.length} numericValue={waiting.length} tone={waiting.length ? "warn" : "ok"} hint="Doctor approved" icon={<ClipboardCheck className="w-4 h-4" />} to="/handovers" />
        <KpiCard label="Assigned patients" value={k.assigned_patients} numericValue={k.assigned_patients} icon={<Users className="w-4 h-4" />} to="/worklist" />
        <KpiCard label="Pending activities" value={k.pending_activities} numericValue={k.pending_activities} tone="warn" hint={`across ${data.patients.pending} patients`} icon={<Clock className="w-4 h-4" />} to="/worklist?activity=pending" />
        <KpiCard label="Overdue activities" value={k.overdue_activities} numericValue={k.overdue_activities} tone={k.overdue_activities ? "alert" : "ok"} hint={`across ${data.patients.overdue} patients`} icon={<AlertTriangle className="w-4 h-4" />} to="/worklist?activity=overdue" />
        <KpiCard label="Completed activities" value={k.completed_activities} numericValue={k.completed_activities} tone="ok" hint={`across ${data.patients.completed} patients`} icon={<CheckCircle2 className="w-4 h-4" />} to="/worklist?activity=completed" />
        <KpiCard label="Escalated cases" value={k.escalated_cases} numericValue={k.escalated_cases} tone={k.escalated_cases ? "alert" : "ok"} icon={<CalendarCheck2 className="w-4 h-4" />} to="/escalations" />
      </div>

      <Card className="space-y-2">
        <ThirtyDayRibbon daysElapsed={7} title="Cohort 30-day follow-up window" />
      </Card>

      {waiting.length > 0 && (
        <Section title="Waiting for your discharge checklist" tour="co-handovers" actions={<Link className="btn small" to="/handovers">All handovers</Link>}>
          <HandoverTable rows={waiting.slice(0, 6)} />
        </Section>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <ChartCard
          title="Activity status breakdown"
          subtitle="Live task counts across your assigned cohort"
          chart={
            <div className="h-56 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ReBarChart data={activityChart} margin={{ top: 10, right: 12, left: -12, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" vertical={false} />
                  <XAxis dataKey="name" tick={{ fontSize: 12, fill: "var(--ink-2)" }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "var(--ink-2)" }} />
                  <ReTooltip contentStyle={{ background: "var(--surface)", borderColor: "var(--line)", borderRadius: "12px", fontSize: "12px" }} />
                  <Bar dataKey="value" name="Activities" radius={[8, 8, 0, 0]}>
                    {activityChart.map((entry) => (
                      <Cell key={entry.name} fill={entry.fill} />
                    ))}
                  </Bar>
                </ReBarChart>
              </ResponsiveContainer>
            </div>
          }
          table={
            <table className="data">
              <thead><tr><th>Status</th><th className="num">Count</th></tr></thead>
              <tbody>{activityChart.map((a) => <tr key={a.name}><td>{a.name}</td><td className="num">{a.value}</td></tr>)}</tbody>
            </table>
          }
        />

        <Section title="Overdue" tour="overdue">
          <DueList items={data.overdue} empty="Nothing overdue." />
        </Section>
      </div>

      {intake.data && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Section title="Your 30-day readmissions" tour="co-readmissions">
            <p className="muted" style={{ marginTop: 0 }}>Your patients who came back within 30 days of discharge ({intake.data.scope}).</p>
            <IntakeTable rows={intake.data.readmissions} empty="None of your patients were readmitted in the last 30 days." />
          </Section>
          <Section title="Unassigned intake">
            <p className="muted" style={{ marginTop: 0 }}>Admitted patients in your department still waiting for a care coordinator, or your patients without a doctor.</p>
            <IntakeTable rows={intake.data.unassigned} empty="Every admitted patient has a coordinator and a doctor." />
          </Section>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Section title="Due next">
          <DueList items={data.upcoming} empty="Nothing scheduled." />
        </Section>
        <Section title="Top of the worklist" actions={<button type="button" className="btn small" onClick={() => nav("/worklist")}>Full worklist</button>}>
          <WorklistTable rows={data.priority} />
        </Section>
      </div>
    </div>
  );
}
