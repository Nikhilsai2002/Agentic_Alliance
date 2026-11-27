import { useNavigate } from "react-router-dom";
import { date } from "../format";
import type { EncounterSummary } from "../types";
import { Empty, RiskBadge, StatusChip, Synthetic } from "./ui";

export function PatientCell({ e }: { e: EncounterSummary }) {
  return (
    <>
      <span className="cell-strong">{e.patient.full_name}</span> {e.is_synthetic && <Synthetic />}
      <span className="cell-sub">{e.patient.mrn} · {e.encounter_code ?? `#${e.id}`} · {e.patient.sex ?? "—"}, {e.patient.age_band ?? "—"}</span>
    </>
  );
}

/** Clinical list: risk, readiness, plan, status. Row click opens the patient record unless readOnly. */
export function EncounterTable({
  rows,
  empty = "No patients match.",
  showPlan = true,
  readOnly = false,
}: {
  rows: EncounterSummary[];
  empty?: string;
  showPlan?: boolean;
  readOnly?: boolean;
}) {
  const nav = useNavigate();
  if (!rows.length) return <Empty title={empty} />;
  return (
    <div className="table-wrap">
      <table className="data">
        <thead>
          <tr>
            <th>Patient</th><th>Department</th><th>Risk</th><th>Discharge readiness</th>
            {showPlan && <th>Plan</th>}<th>Status</th><th>Admitted</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((e) => (
            <tr
              key={e.id}
              className={readOnly ? undefined : "clickable"}
              onClick={readOnly ? undefined : () => nav(`/patients/${e.id}`)}
              onKeyDown={readOnly ? undefined : (k) => k.key === "Enter" && nav(`/patients/${e.id}`)}
              tabIndex={readOnly ? undefined : 0}
            >
              <td><PatientCell e={e} /></td>
              <td>{e.department.name}</td>
              <td><RiskBadge band={e.risk?.band} probability={e.risk?.probability} /></td>
              <td><StatusChip status={e.readiness} label={e.readiness_label} /></td>
              {showPlan && <td>{e.plan_status ? <StatusChip status={e.plan_status} /> : <span className="muted">No plan</span>}</td>}
              <td><StatusChip status={e.status} /></td>
              <td>{date(e.admitted_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
