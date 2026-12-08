import { useState } from "react";
import { Link } from "react-router-dom";
import { errorText, post, useApi } from "../api";
import { useAuth } from "../auth";
import { Dialog, Empty, ErrorBox, Field, Loading, PageHeader, Section, SeverityChip, StatusChip, useToast } from "../components/ui";
import { ASSESSMENTS, dateTime } from "../format";
import type { Escalation } from "../types";

export function EscalationsPage() {
  const { user } = useAuth();
  const [filter, setFilter] = useState("active");
  const { data, error, loading, reload } = useApi<{ items: Escalation[] }>(`/api/escalations${filter ? `?status=${filter}` : ""}`);
  const canAct = user?.role === "clinician" || user?.role === "admin";
  return (
    <>
      <PageHeader title="Clinical escalations"
                  subtitle="Concerns reported after discharge. Urgent symptoms follow hospital-approved emergency instructions; this screen records the clinical team's response and never decides whether readmission is needed." />
      <div className="chip-row" style={{ marginBottom: 12 }} role="group" aria-label="Filter escalations" data-tour="escalation-filters">
        {[["active", "Open and under review"], ["open", "Open"], ["under_review", "Under review"], ["resolved", "Resolved"], ["", "All"]].map(([k, l]) => (
          <button key={k} className="chip" aria-pressed={filter === k} onClick={() => setFilter(k)}>{l}</button>
        ))}
      </div>
      {loading && !data ? <Loading /> : error ? <ErrorBox message={error} onRetry={reload} /> : !data!.items.length ? (
        <Empty title="No escalations in this view" />
      ) : (
        <div className="stack">
          {data!.items.map((e) => <EscalationCard key={e.id} e={e} canAct={canAct} onChange={reload} />)}
        </div>
      )}
    </>
  );
}

export function EscalationCard({ e, canAct, onChange }: { e: Escalation; canAct: boolean; onChange: () => void }) {
  const [resolving, setResolving] = useState(false);
  const [assessment, setAssessment] = useState("");
  const [note, setNote] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  async function ack() {
    try {
      await post(`/api/escalations/${e.id}/ack`);
      toast("ok", "Escalation acknowledged: now under review");
      onChange();
    } catch (x) {
      toast("error", errorText(x));
    }
  }
  async function resolve() {
    setBusy(true);
    setErr(null);
    try {
      await post(`/api/escalations/${e.id}/assess`, { assessment, note: note || null });
      toast("ok", "Escalation resolved");
      setResolving(false);
      onChange();
    } catch (x) {
      setErr(errorText(x));
    } finally {
      setBusy(false);
    }
  }

  const statusKey = e.display_status === "Under review" ? "UNDER REVIEW" : e.display_status.toUpperCase();
  return (
    <Section title={`${e.patient?.full_name ?? "Patient"} · ${e.encounter_code ?? ""}`} actions={
      <div className="row">
        <SeverityChip severity={e.severity} />
        <StatusChip status={statusKey} label={e.display_status} />
      </div>}>
      <p><strong>Reported concern:</strong> "{e.reported_concern}"</p>
      <dl className="kv" style={{ marginTop: 8 }}>
        <dt>Department</dt><dd>{e.department}</dd>
        <dt>Raised by</dt><dd>{e.raised_by ?? e.source} · {dateTime(e.opened_at)}</dd>
        <dt>Acknowledgement SLA</dt>
        <dd className={e.sla_breached ? "overdue-flag" : ""}>
          {e.ack_at ? `Acknowledged by ${e.ack_by} at ${dateTime(e.ack_at)}` :
            `${e.sla_ack_minutes} min · open ${Math.round(e.minutes_open)} min${e.sla_breached ? " · SLA passed" : ""}`}
        </dd>
        {e.assessment && <><dt>Doctor's decision</dt><dd>{ASSESSMENTS[e.assessment] ?? e.assessment}</dd></>}
        {e.next_step && e.status === "RESOLVED" && e.assessment !== "readmitted" && <><dt>Coordinator next step</dt><dd><strong>{e.next_step}</strong></dd></>}
        {e.resolution_note && <><dt>Note</dt><dd>{e.resolution_note}</dd></>}
        {e.resolved_at && <><dt>Resolved</dt><dd>{dateTime(e.resolved_at)}</dd></>}
      </dl>
      <div className="row" style={{ marginTop: 12 }}>
        <Link className="btn small" to={`/patients/${e.encounter_id}?tab=followups`}>Open patient record</Link>
        {canAct && e.status === "OPEN" && <button className="btn small primary" onClick={ack}>Acknowledge</button>}
        {canAct && e.status !== "RESOLVED" && <button className="btn small" onClick={() => setResolving(true)}>Record assessment and resolve</button>}
      </div>
      <Dialog title="Clinical assessment" open={resolving} onClose={() => setResolving(false)}
              footer={<><button className="btn" onClick={() => setResolving(false)}>Cancel</button>
                <button className="btn primary" disabled={!assessment || busy} onClick={resolve}>{busy ? "Saving…" : "Resolve escalation"}</button></>}>
        <p className="muted">The original report is preserved. Your decision is recorded in the audit log.</p>
        <Field label="Decision">
          <select value={assessment} onChange={(x) => setAssessment(x.target.value)}>
            <option value="">Choose…</option>
            {Object.entries(ASSESSMENTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </Field>
        {assessment === "readmit" && <p className="notice warn">The care coordinator is notified, calls the patient, records their agreement and then readmits them. Doctor, coordinator and bed are assigned automatically.</p>}
        <Field label="Note"><textarea value={note} onChange={(x) => setNote(x.target.value)} /></Field>
        {err && <p className="error-text" role="alert">{err}</p>}
      </Dialog>
    </Section>
  );
}
