import { useNavigate } from "react-router-dom";
import { useApi } from "../../api";
import { PatientCell } from "../../components/tables";
import { Empty, ErrorBox, Loading, PageHeader, RiskBadge, Section } from "../../components/ui";
import { dateTime } from "../../format";
import type { EncounterSummary } from "../../types";

export interface HandoverRow extends EncounterSummary {
  approved_by: string | null; approved_at: string | null;
  coordinator_items_open: number; coordinator_items_total: number; assigned_to_me: boolean;
  activities_to_set_up?: number;
}

export function HandoverTable({ rows }: { rows: HandoverRow[] }) {
  const nav = useNavigate();
  if (!rows.length) return <Empty title="No patients waiting for discharge">When a doctor approves a discharge, the patient appears here and you are notified.</Empty>;
  return (
    <div className="table-wrap">
      <table className="data">
        <thead><tr><th>Patient</th><th>Ward / bed</th><th>Risk</th><th>Approved by</th><th>Handover</th></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.id} className="clickable" tabIndex={0} onClick={() => nav(`/care/${r.id}`)} onKeyDown={(k) => k.key === "Enter" && nav(`/care/${r.id}`)}>
            <td><PatientCell e={r} />{r.assigned_to_me && <span className="cell-sub">Assigned to you</span>}</td>
            <td>{r.department.name}<span className="cell-sub">{[r.ward, r.bed_number && `Bed ${r.bed_number}`].filter(Boolean).join(" · ")}</span></td>
            <td><RiskBadge band={r.risk?.band} probability={r.risk?.probability} /></td>
            <td>{r.approved_by ?? "—"}<span className="cell-sub">{dateTime(r.approved_at)}</span></td>
            <td className={r.coordinator_items_open || r.activities_to_set_up ? "overdue-flag" : "success-text"}>
              {r.activities_to_set_up ? `${r.activities_to_set_up} follow-up${r.activities_to_set_up === 1 ? "" : "s"} to schedule`
                : r.coordinator_items_open ? `${r.coordinator_items_open} of ${r.coordinator_items_total} checklist items open` : "Ready to discharge"}
              {!!r.activities_to_set_up && !!r.coordinator_items_open && <span className="cell-sub">{r.coordinator_items_open} checklist items open</span>}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

/** Coordinator: patients the doctor approved for discharge, waiting for the coordinator. */
export function HandoversPage() {
  const { data, error, loading, reload } = useApi<{ items: HandoverRow[] }>("/api/handovers");
  return (
    <>
      <PageHeader title="Discharges" subtitle="The doctor has approved these discharges. Open a patient and work through 4 steps: review the plan, prepare the patient, schedule follow-ups, discharge." />
      {loading && !data ? <Loading /> : error ? <ErrorBox message={error} onRetry={reload} /> : (
        <Section title={`${data!.items.length} waiting`}><HandoverTable rows={data!.items} /></Section>
      )}
    </>
  );
}
