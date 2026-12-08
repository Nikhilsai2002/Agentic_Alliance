import { useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, CalendarCheck2, ClipboardCheck, Clock, Hourglass, MessageCircle, Users } from "lucide-react";
import { RemindersDialog } from "../../components/RemindersDialog";
import { useApi } from "../../api";
import { useAuth } from "../../auth";
import { DashboardSkeleton, EmptyState, ErrorState, KpiCard } from "../../components/ds";
import { PageHeader, RiskBadge, Section } from "../../components/ui";
import { dateTime } from "../../format";
import type { TodayActivity, TodayBase, TodayEscalation, TodayQueue, TodayReadmit } from "../../types";
import { HandoverTable, type HandoverRow } from "./Handovers";
import { dueText } from "./CarePlan";

/** The coordinator's home: one queue in the order the work should be done. */
export function CoordinatorDashboard() {
  const { user } = useAuth();
  const [mine, setMine] = useState(user?.role === "coordinator");
  const { data, error, loading, reload } = useApi<TodayQueue>(`/api/coordination/today${mine ? "?mine=true" : ""}`);
  const handovers = useApi<{ items: HandoverRow[] }>("/api/handovers");
  const [remindersOpen, setRemindersOpen] = useState(false);

  if (loading && !data) return <DashboardSkeleton />;
  if (error || !data) return <ErrorState message={error ?? "No data"} onRetry={reload} />;

  const c = data.counts;
  const waiting = handovers.data?.items ?? [];
  const nothing = !waiting.length && !c.overdue && !c.due_today && !c.readmit && !c.waiting_on_doctor && !c.ready_to_close;

  return (
    <div className="space-y-5">
      <RemindersDialog open={remindersOpen} onClose={() => setRemindersOpen(false)} />
      <PageHeader
        title="Today"
        subtitle={`${new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })} · ${data.patients} patient${data.patients === 1 ? "" : "s"} in 30-day follow-up. Work from the top down.`}
        actions={
          <div className="flex items-center gap-2">
            <label className="check" style={{ margin: 0 }}>
              <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> Only my patients
            </label>
            {user?.role === "coordinator" && (
              <button type="button" className="btn small inline-flex items-center gap-1.5" onClick={() => setRemindersOpen(true)} data-tour="co-reminders">
                <MessageCircle className="w-3.5 h-3.5" /> Send reminders
              </button>
            )}
            <button type="button" className="btn small" onClick={() => { reload(); handovers.reload(); }}>Refresh</button>
          </div>
        }
      />

      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3" data-tour="kpis">
        <KpiCard hero label="Discharges waiting" value={waiting.length} numericValue={waiting.length} tone={waiting.length ? "warn" : "ok"} hint="Doctor approved" icon={<ClipboardCheck className="w-4 h-4" />} to="/handovers" />
        <KpiCard label="Overdue" value={c.overdue} numericValue={c.overdue} tone={c.overdue ? "alert" : "ok"} icon={<AlertTriangle className="w-4 h-4" />} />
        <KpiCard label="Due today" value={c.due_today} numericValue={c.due_today} tone={c.due_today ? "warn" : "ok"} icon={<Clock className="w-4 h-4" />} />
        <KpiCard label="With the doctor" value={c.waiting_on_doctor + c.readmit} numericValue={c.waiting_on_doctor + c.readmit} tone={c.readmit ? "alert" : "ok"} hint={c.readmit ? `${c.readmit} readmit recommended` : "Escalations"} icon={<Hourglass className="w-4 h-4" />} to="/escalations" />
        <KpiCard label="Ready to close" value={c.ready_to_close} numericValue={c.ready_to_close} hint="Day 30 passed" icon={<CalendarCheck2 className="w-4 h-4" />} />
        <KpiCard label="In follow-up" value={data.patients} numericValue={data.patients} icon={<Users className="w-4 h-4" />} to="/worklist" />
      </div>

      {nothing && <EmptyState title="You're up to date" description="Nothing overdue or due today. Upcoming work is listed below." />}

      {waiting.length > 0 && (
        <Section title={`1 · Discharges waiting for you (${waiting.length})`} tour="co-handovers" actions={<Link className="btn small" to="/handovers">All discharges</Link>}>
          <p className="muted" style={{ marginTop: 0 }}>The doctor approved these discharges. Open one to work through the 4-step handover.</p>
          <HandoverTable rows={waiting.slice(0, 5)} />
        </Section>
      )}

      <Group title="Overdue" tone="alert" items={data.overdue} empty="Nothing overdue." render={(r) => <ActivityRow r={r} />} />
      <Group title="Due today" tone="warn" items={data.due_today} empty="Nothing else due today." render={(r) => <ActivityRow r={r} />} />
      <Group title="Doctor recommends readmission" tone="alert" items={data.readmit} hideEmpty render={(r) => <ReadmitRow r={r} />}
             hint="Call the patient, record whether they agree, then readmit." />
      <Group title="Waiting on the doctor" items={data.waiting_on_doctor} hideEmpty render={(r) => <EscalationRow r={r} />}
             hint="Escalated. You are notified with the doctor's decision and your next step." />
      <Group title="Ready to close (day 30 passed)" items={data.ready_to_close} hideEmpty render={(r) => <Row r={r} detail="Close the follow-up as completed" />} />
      <Group title="Coming up (next 7 days)" items={data.upcoming} empty="Nothing scheduled in the next 7 days." render={(r) => <ActivityRow r={r} />} />
    </div>
  );
}

function Group<T extends TodayBase>({ title, items, render, empty, hint, tone, hideEmpty = false }: {
  title: string; items: T[]; render: (r: T) => React.ReactNode; empty?: string; hint?: string; tone?: "alert" | "warn"; hideEmpty?: boolean;
}) {
  if (hideEmpty && !items.length) return null;
  return (
    <Section title={`${title} (${items.length})`}>
      {hint && <p className="muted" style={{ marginTop: 0 }}>{hint}</p>}
      {tone && items.length > 0 && <p className={tone === "alert" ? "overdue-flag" : "muted"} style={{ marginTop: 0 }}>{tone === "alert" ? "Needs action first" : "Do these today"}</p>}
      <div className="today-group">
        {items.length ? items.map((r, i) => <div key={`${r.encounter_id}-${i}`}>{render(r)}</div>) : <p className="muted">{empty}</p>}
      </div>
    </Section>
  );
}

function Row({ r, detail, right }: { r: TodayBase; detail: React.ReactNode; right?: React.ReactNode }) {
  return (
    <Link className="today-row" to={`/care/${r.encounter_id}`}>
      <span className="grow">
        <strong>{r.patient.full_name}</strong> <span className="muted">· {r.patient.mrn} · {r.department}</span>
        <span className="cell-sub">{detail}</span>
      </span>
      <RiskBadge band={r.risk?.band} probability={r.risk?.probability} />
      {right}
      <span className="today-day">Day {r.day} of 30</span>
    </Link>
  );
}

function ActivityRow({ r }: { r: TodayActivity }) {
  return <Row r={r} detail={r.activity}
              right={<span className={r.hours_to_due < 0 ? "overdue-flag" : "muted"} style={{ fontSize: "0.82rem", whiteSpace: "nowrap" }}>{dueText(r.hours_to_due, r.due_at)}</span>} />;
}

function EscalationRow({ r }: { r: TodayEscalation }) {
  return <Row r={r} detail={<>{r.severity} · {r.status} since {dateTime(r.opened_at)}{r.concern ? ` · "${r.concern}"` : ""}</>} />;
}

function ReadmitRow({ r }: { r: TodayReadmit }) {
  const c = r.recommendation.consent;
  return <Row r={r} detail={<>{r.recommendation.by ?? "Doctor"} recommends readmission · <strong>{c?.agreed ? "Patient agreed: readmit now" : "Call the patient for their agreement"}</strong></>} />;
}
