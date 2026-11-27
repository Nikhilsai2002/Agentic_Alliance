import { useNavigate } from "react-router-dom";
import { useApi } from "../../api";
import { PatientCell } from "../../components/tables";
import { Empty, ErrorBox, Loading, PageHeader, RiskBadge, Section, StatusChip } from "../../components/ui";
import { dateTime } from "../../format";
import type { EncounterSummary } from "../../types";

type Row = EncounterSummary & { plan_id: number; plan_created_at: string; actions: number };

export function ReviewQueue() {
  const { data, error, loading, reload } = useApi<{ items: Row[]; total: number }>("/api/clinical-reviews/pending");
  const nav = useNavigate();
  return (
    <>
      <PageHeader title="Clinical review queue"
                  subtitle="Proposed intervention plans waiting for your decision, highest predicted risk first. Nothing reaches coordinators until you approve it." />
      {loading && !data ? <Loading /> : error ? <ErrorBox message={error} onRetry={reload} /> : !data!.items.length ? (
        <Empty title="No plans awaiting review">New plans appear here when generated from a patient's record.</Empty>
      ) : (
        <Section title={`${data!.total} plans awaiting review`} tour="review-queue">
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Patient</th><th>Department</th><th>Risk</th><th>Discharge readiness</th><th className="num">Proposed actions</th><th>Proposed</th><th></th></tr></thead>
              <tbody>
                {data!.items.map((r) => (
                  <tr key={r.plan_id} className="clickable" tabIndex={0} onClick={() => nav(`/patients/${r.id}?tab=plan`)}
                      onKeyDown={(k) => k.key === "Enter" && nav(`/patients/${r.id}?tab=plan`)}>
                    <td><PatientCell e={r} /></td>
                    <td>{r.department.name}</td>
                    <td><RiskBadge band={r.risk?.band} probability={r.risk?.probability} /></td>
                    <td><StatusChip status={r.readiness} label={r.readiness_label} /></td>
                    <td className="num">{r.actions}</td>
                    <td>{dateTime(r.plan_created_at)}</td>
                    <td><span className="btn small">Review</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      )}
    </>
  );
}
