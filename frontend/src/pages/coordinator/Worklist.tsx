import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useApi } from "../../api";
import { useAuth } from "../../auth";
import { PatientCell } from "../../components/tables";
import { Empty, ErrorBox, Loading, PageHeader, RiskBadge, Section, StatusChip } from "../../components/ui";
import { date } from "../../format";
import type { Department, StaffUser, WorklistRow } from "../../types";

export function WorklistTable({ rows }: { rows: WorklistRow[] }) {
  const nav = useNavigate();
  if (!rows.length) return <Empty title="No patients match these filters" />;
  return (
    <div className="table-wrap">
      <table className="data">
        <thead>
          <tr><th>Patient</th><th>Risk</th><th>Department</th><th>Discharged</th><th>Next due</th>
            <th className="num">Pending</th><th>Task status</th><th>Coordinator</th></tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="clickable" tabIndex={0} onClick={() => nav(`/care/${r.id}`)}
                onKeyDown={(k) => k.key === "Enter" && nav(`/care/${r.id}`)}>
              <td><PatientCell e={r} /></td>
              <td><RiskBadge band={r.risk?.band} /></td>
              <td>{r.department.name}</td>
              <td>{date(r.discharged_at)}</td>
              <td className={r.overdue_tasks ? "overdue-flag" : ""}>{date(r.next_due)}{r.overdue_tasks > 0 && <span className="cell-sub overdue-flag">{r.overdue_tasks} overdue</span>}</td>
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

export function WorklistPage() {
  const { user } = useAuth();
  const [band, setBand] = useState("");
  const [dept, setDept] = useState("");
  const [taskStatus, setTaskStatus] = useState("");
  const [coord, setCoord] = useState(user?.role === "coordinator" ? "mine" : "");
  const qs = new URLSearchParams({
    ...(band && { band }), ...(dept && { department_id: dept }), ...(taskStatus && { task_status: taskStatus }),
    ...(coord === "mine" ? { mine: "true" } : coord ? { coordinator_id: coord } : {}),
  });
  const { data, error, loading, reload } = useApi<{ items: WorklistRow[]; total: number }>(`/api/worklist?${qs}`);
  const depts = useApi<Department[]>("/api/departments");
  const coords = useApi<StaffUser[]>("/api/users?role=coordinator");

  return (
    <>
      <PageHeader title="Care coordination worklist"
                  subtitle="Discharged patients with approved activities. Ordered by open escalation, then overdue work, then predicted risk, then next due date." />
      <Section title={data ? `${data.total} patients` : "Patients"}>
        <div className="filters">
          <label className="field"><span>Risk</span>
            <select value={band} onChange={(e) => setBand(e.target.value)}>
              <option value="">All</option><option value="HIGH">High</option><option value="MEDIUM">Medium</option><option value="LOW">Low</option>
            </select></label>
          <label className="field"><span>Department</span>
            <select value={dept} onChange={(e) => setDept(e.target.value)}>
              <option value="">All</option>{depts.data?.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select></label>
          <label className="field"><span>Task status</span>
            <select value={taskStatus} onChange={(e) => setTaskStatus(e.target.value)}>
              <option value="">All</option><option value="OVERDUE">Overdue</option><option value="PENDING">Pending</option>
              <option value="ESCALATED">Escalated</option><option value="COMPLETED">Completed</option>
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
