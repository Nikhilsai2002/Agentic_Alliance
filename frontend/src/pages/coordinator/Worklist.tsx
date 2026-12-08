import { useNavigate, useSearchParams } from "react-router-dom";
import { useApi } from "../../api";
import { useAuth } from "../../auth";
import { PatientCell } from "../../components/tables";
import { Empty, ErrorBox, Loading, PageHeader, RiskBadge, Section, StatusChip } from "../../components/ui";
import { date } from "../../format";
import type { Department, StaffUser, WorklistRow } from "../../types";
import { dueText } from "./CarePlan";

export function WorklistTable({ rows }: { rows: WorklistRow[] }) {
  const nav = useNavigate();
  if (!rows.length) return <Empty title="No patients match these filters" />;
  return (
    <div className="table-wrap">
      <table className="data">
        <thead>
          <tr><th>Patient</th><th>Risk</th><th>Department</th><th>Follow-up</th><th>Next activity</th><th>Next due</th>
            <th className="num">Pending</th><th>Task status</th><th>Coordinator</th></tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="clickable" tabIndex={0} onClick={() => nav(`/care/${r.id}`)}
                onKeyDown={(k) => k.key === "Enter" && nav(`/care/${r.id}`)}>
              <td><PatientCell e={r} /></td>
              <td><RiskBadge band={r.risk?.band} probability={r.risk?.probability} /></td>
              <td>{r.department.name}</td>
              <td>{r.task_status === "READMITTED" || r.task_status === "CLOSED" || !r.follow_up_day ? date(r.discharged_at)
                : r.follow_up_day > 30 ? <span className="overdue-flag">Day {r.follow_up_day}: close it</span> : `Day ${r.follow_up_day} of 30`}
                <span className="cell-sub">Discharged {date(r.discharged_at)}</span></td>
              <td>{r.next_activity ?? (r.task_status === "READMITTED" ? "Readmitted" : "—")}
                {(r.activities?.length ?? 0) > 1 && <span className="cell-sub" title={r.activities!.slice(1).join(" · ")}>+{r.activities!.length - 1} more: {r.activities!.slice(1).join(", ")}</span>}</td>
              <td className={r.overdue_tasks || (r.next_due_hours != null && r.next_due_hours < 24) ? "overdue-flag" : ""}>
                {r.next_due ? dueText(r.next_due_hours, r.next_due) : "—"}
                {r.overdue_tasks > 0 && <span className="cell-sub overdue-flag">{r.overdue_tasks} overdue</span>}
                {r.escalated && <span className="cell-sub overdue-flag">Escalated</span>}</td>
              <td className="num">{r.pending_tasks}</td>
              <td><StatusChip status={r.task_status} /></td>
              <td>{r.assigned_coordinators.join(", ") || "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const ACTIVITY_LABEL: Record<string, string> = {
  overdue: "overdue activities", pending: "pending activities",
  completed: "completed activities", escalated: "an open escalation",
};

/** Filters live in the URL so dashboard KPI cards can deep-link (e.g. ?activity=overdue). */
export function WorklistPage() {
  const { user } = useAuth();
  const showDeptFilter = user?.role !== "coordinator" && user?.role !== "clinician";
  const [params, setParams] = useSearchParams();
  const band = params.get("band") ?? "";
  const dept = params.get("department_id") ?? "";
  const activity = params.get("activity") ?? "";
  // Coordinators see their own patients by default; "any" shows everyone in scope.
  const coordParam = params.get("coordinator") ?? (user?.role === "coordinator" ? "mine" : "any");
  const coord = coordParam === "any" ? "" : coordParam;
  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };
  const setBand = (v: string) => set("band", v);
  const setDept = (v: string) => set("department_id", v);
  const setActivity = (v: string) => set("activity", v);
  const setCoord = (v: string) => set("coordinator", v || "any");
  const qs = new URLSearchParams({
    ...(band && { band }), ...(dept && { department_id: dept }), ...(activity && { activity }),
    ...(coord === "mine" ? { mine: "true" } : coord ? { coordinator_id: coord } : {}),
  });
  const { data, error, loading, reload } = useApi<{ items: WorklistRow[]; total: number }>(`/api/worklist?${qs}`);
  const depts = useApi<Department[]>("/api/departments");
  const coords = useApi<StaffUser[]>("/api/users?role=coordinator");

  return (
    <>
      <PageHeader title="My patients"
                  subtitle="Everyone discharged into 30-day follow-up: open work first, highest predicted risk first within that. Red shows anything overdue, escalated or due within 24 hours." />
      <Section title={data ? `${data.total} patients${activity ? ` with ${ACTIVITY_LABEL[activity] ?? activity}` : ""}` : "Patients"}
               actions={(band || dept || activity) && <button className="btn small" onClick={() => setParams(coordParam === "mine" ? {} : { coordinator: coordParam }, { replace: true })}>Clear filters</button>}>
        <div className="filters" data-tour="worklist">
          <label className="field"><span>Risk</span>
            <select value={band} onChange={(e) => setBand(e.target.value)}>
              <option value="">All</option><option value="HIGH">High</option><option value="MEDIUM">Medium</option><option value="LOW">Low</option>
            </select></label>
          {showDeptFilter && (
            <label className="field"><span>Department</span>
              <select value={dept} onChange={(e) => setDept(e.target.value)}>
                <option value="">All</option>{depts.data?.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select></label>
          )}
          <label className="field"><span>Activities</span>
            <select value={activity} onChange={(e) => setActivity(e.target.value)}>
              <option value="">All patients</option>
              {Object.entries(ACTIVITY_LABEL).map(([k, v]) => <option key={k} value={k}>Has {v}</option>)}
            </select></label>
          <label className="field"><span>Assigned coordinator</span>
            <select value={coord} onChange={(e) => setCoord(e.target.value)}>
              <option value="">Anyone</option>
              {user?.role === "coordinator" && <option value="mine">Me</option>}
              {coords.data?.map((c) => <option key={c.id} value={c.id}>{c.full_name}</option>)}
            </select></label>
        </div>
        {loading && !data ? <Loading /> : error ? <ErrorBox message={error} onRetry={reload} /> : <WorklistTable rows={data!.items} />}
      </Section>
    </>
  );
}
