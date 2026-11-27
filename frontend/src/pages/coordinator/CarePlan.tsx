import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { errorText, post, put, useApi } from "../../api";
import { useAuth } from "../../auth";
import { Dialog, Empty, ErrorBox, Field, Loading, PageHeader, RiskBadge, Section, StatusChip, Synthetic, useToast } from "../../components/ui";
import { date, dateTime, toLocalInput } from "../../format";
import type { EncounterDetail, Intervention, StaffUser } from "../../types";
import { EscalationCard } from "../Escalations";
import { PacketSection } from "./Packet";

const SYMPTOMS = ["breathless", "chest pain", "swelling", "fever", "dizzy", "pain", "confused", "not eating"];
const PATH = ["Pending", "Scheduled", "Completed"];

export function CarePlanPage() {
  const { id } = useParams();
  const { data, error, loading, reload } = useApi<EncounterDetail>(`/api/encounters/${id}`);
  const coords = useApi<StaffUser[]>("/api/users?role=coordinator");
  const { user } = useAuth();
  const [callFor, setCallFor] = useState<Intervention | "general" | null>(null);
  if (loading && !data) return <Loading label="Loading care plan…" />;
  if (error || !data) return <ErrorBox message={error ?? "Not found"} onRetry={reload} />;
  const d = data;
  const canAct = user?.role === "coordinator" || user?.role === "admin";
  const activities = (d.plan?.interventions ?? []).filter((i) => !["AWAITING_APPROVAL", "REJECTED", "RECOMMENDED"].includes(i.status));

  return (
    <>
      <PageHeader title={`${d.patient.full_name}: approved care plan`}
                  subtitle={<>{d.patient.mrn} · {d.encounter_code} · {d.department.name} · Discharged {date(d.discharged_at)} {d.is_synthetic && <Synthetic />}</>}
                  actions={<div className="row">
                    <RiskBadge band={d.risk?.band} probability={d.risk?.probability} />
                    <Link className="btn small" to={`/patients/${d.id}`}>Full record</Link>
                    {canAct && d.status === "DISCHARGED" && <button className="btn primary small" onClick={() => setCallFor("general")}>Record follow-up call</button>}
                  </div>} />
      {d.status !== "DISCHARGED" && <p className="notice warn">This patient has not been discharged, so there are no coordinator activities.</p>}

      {d.escalations.filter((e) => e.status !== "RESOLVED").map((e) => <EscalationCard key={e.id} e={e} canAct={false} onChange={reload} />)}

      <PacketSection d={d} reload={reload} />

      <Section title="Care activities" tour="co-tasks">
        <p className="muted">Status path: {PATH.join(" → ")}. Other outcomes: cancelled, escalated. "Overdue" means the due date passed without completion; it is never counted as completed.</p>
        {!activities.length ? <Empty title="No activities yet" /> : activities.map((i) => (
          <Activity key={i.id} iv={i} canAct={canAct} coordinators={coords.data ?? []} onChange={reload} onCall={() => setCallFor(i)} />
        ))}
      </Section>

      <Section title="Follow-up history">
        {d.follow_ups.length ? (
          <ul className="timeline">
            {d.follow_ups.map((f) => (
              <li key={f.id}>
                <strong>Attempt {f.attempt_number}</strong> · {dateTime(f.call_at)} · {f.contact_successful ? "Contact successful" : "Contact unsuccessful"} · {f.recorded_by}
                {f.patient_feedback && <div>Patient said: "{f.patient_feedback}"</div>}
                {f.symptoms.length > 0 && <div className="muted">Symptoms: {f.symptoms.join(", ")}</div>}
                {f.next_action && <div className="muted">Next action: {f.next_action}{f.next_follow_up_at ? ` · next follow-up ${dateTime(f.next_follow_up_at)}` : ""}</div>}
                {f.comments && <div className="muted">Comments: {f.comments}</div>}
                {f.escalation_id && <div className="overdue-flag">Escalated to the clinical team</div>}
              </li>
            ))}
          </ul>
        ) : <p className="muted">No calls recorded yet.</p>}
      </Section>

      {callFor && (
        <FollowUpDialog encounter={d} activity={callFor === "general" ? null : callFor}
                        activities={activities.filter((a) => !["COMPLETED", "CANCELLED"].includes(a.status))}
                        onClose={() => setCallFor(null)} onDone={() => { setCallFor(null); reload(); }} />
      )}
    </>
  );
}

/** "Due in 18 hrs", "Due in 3 days", "Overdue by 5 hrs". */
export function dueText(hours: number | null, iso: string | null): string {
  if (hours == null) return `Due ${dateTime(iso)}`;
  const abs = Math.abs(hours);
  const span = abs < 48 ? `${Math.round(abs)} hrs` : `${Math.round(abs / 24)} days`;
  return hours >= 0 ? `Due in ${span}` : `Overdue by ${span}`;
}

function Activity({ iv, canAct, coordinators, onChange, onCall }: { iv: Intervention; canAct: boolean; coordinators: StaffUser[]; onChange: () => void; onCall: () => void }) {
  const toast = useToast();
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState("");
  const active = ["APPROVED", "ASSIGNED", "IN_PROGRESS", "ESCALATED"].includes(iv.status);
  const [when, setWhen] = useState("");

  async function schedule() {
    try {
      await put(`/api/interventions/${iv.id}/schedule`, { scheduled_for: new Date(when).toISOString() });
      toast("ok", "Scheduled");
      setWhen("");
      onChange();
    } catch (e) {
      toast("error", errorText(e));
    }
  }

  async function setStatus(status: string, comment?: string) {
    try {
      await put(`/api/interventions/${iv.id}/status`, { status, comment: comment ?? null });
      toast("ok", "Activity updated");
      setCancelling(false);
      onChange();
    } catch (e) {
      toast("error", errorText(e));
    }
  }
  async function assign(cid: string) {
    try {
      await put(`/api/interventions/${iv.id}/assign`, { coordinator_id: Number(cid) });
      toast("ok", "Activity reassigned");
      onChange();
    } catch (e) {
      toast("error", errorText(e));
    }
  }

  return (
    <div className={`activity ${iv.overdue ? "overdue" : ""}`}>
      <div className="activity-head">
        <span className="activity-title">{iv.description}</span>
        <StatusChip status={iv.display_status} label={iv.display_label} />
        <span className="spacer" />
        <span className={iv.overdue ? "overdue-flag" : iv.hours_to_due != null && iv.hours_to_due < 24 ? "overdue-flag" : "muted"}>
          {iv.status === "COMPLETED" ? `Completed ${dateTime(iv.completed_at)}` : dueText(iv.hours_to_due, iv.due_at)}
        </span>
      </div>
      <p className="muted" style={{ marginTop: 4 }}>Assigned to {iv.assigned_coordinator ?? "nobody"}
        {iv.scheduled_for ? ` · scheduled for ${dateTime(iv.scheduled_for)}` : ""}{iv.coordinator_comments ? ` · "${iv.coordinator_comments}"` : ""}</p>
      {canAct && active && (
        <div className="row" style={{ marginTop: 8 }}>
          {iv.intervention_type.includes("call") && <button className="btn small primary" onClick={onCall}>Record call</button>}
          {iv.status !== "COMPLETED" && (
            <span className="row" style={{ gap: 4 }}>
              <input type="datetime-local" aria-label="Schedule for" value={when} onChange={(e) => setWhen(e.target.value)} style={{ padding: 4 }} />
              <button className="btn small" disabled={!when} onClick={schedule}>{iv.status === "IN_PROGRESS" ? "Reschedule" : "Schedule"}</button>
            </span>
          )}
          {iv.status !== "APPROVED" && <button className="btn small" onClick={() => setStatus("COMPLETED")}>Mark completed</button>}
          {iv.status !== "ESCALATED" && <button className="btn small danger" onClick={() => setCancelling(true)}>Cancel</button>}
          <select aria-label="Reassign" value="" onChange={(e) => e.target.value && assign(e.target.value)}>
            <option value="">Reassign to…</option>
            {coordinators.filter((c) => c.is_active && c.id !== iv.assigned_coordinator_id).map((c) => <option key={c.id} value={c.id}>{c.full_name}</option>)}
          </select>
        </div>
      )}
      <Dialog title="Cancel activity" open={cancelling} onClose={() => setCancelling(false)}
              footer={<><button className="btn" onClick={() => setCancelling(false)}>Keep</button>
                <button className="btn danger" disabled={!reason.trim()} onClick={() => setStatus("CANCELLED", reason)}>Cancel activity</button></>}>
        <Field label="Reason (required)"><textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Patient unreachable after 3 attempts" /></Field>
      </Dialog>
    </div>
  );
}

function FollowUpDialog({ encounter, activity, activities, onClose, onDone }: {
  encounter: EncounterDetail; activity: Intervention | null; activities: Intervention[]; onClose: () => void; onDone: () => void;
}) {
  const toast = useToast();
  const [f, setF] = useState({
    intervention_id: activity?.id?.toString() ?? "", call_at: toLocalInput(new Date()), contact_successful: true,
    patient_feedback: "", symptoms: [] as string[], next_action: "", next_follow_up_at: "", comments: "",
    complete_activity: false, escalate: false, concern: "", severity: "AMBER",
  });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const attempt = encounter.follow_ups.length + 1;

  async function submit() {
    setBusy(true);
    setErr(null);
    try {
      await post("/api/followups", {
        encounter_id: encounter.id,
        intervention_id: f.intervention_id ? Number(f.intervention_id) : null,
        call_at: new Date(f.call_at).toISOString(),
        contact_successful: f.contact_successful,
        patient_feedback: f.patient_feedback || null,
        symptoms: f.symptoms,
        next_action: f.next_action || null,
        next_follow_up_at: f.next_follow_up_at ? new Date(f.next_follow_up_at).toISOString() : null,
        comments: f.comments || null,
        complete_activity: f.complete_activity,
        escalate: f.escalate,
        concern: f.escalate ? f.concern : null,
        severity: f.severity,
      });
      toast("ok", f.escalate ? "Call recorded and escalated to the clinical team" : "Call recorded");
      onDone();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const toggle = (s: string) => setF({ ...f, symptoms: f.symptoms.includes(s) ? f.symptoms.filter((x) => x !== s) : [...f.symptoms, s] });

  return (
    <Dialog title={`Follow-up call: attempt ${attempt}`} open onClose={onClose}
            footer={<><button className="btn" onClick={onClose}>Cancel</button>
              <button className={`btn ${f.escalate ? "danger" : "primary"}`} disabled={busy || (f.escalate && !f.concern.trim())} onClick={submit}>
                {busy ? "Saving…" : f.escalate ? "Save and escalate" : "Save call"}</button></>}>
      <div className="grid-2" style={{ gap: 12 }}>
        <Field label="Call date and time"><input type="datetime-local" value={f.call_at} onChange={(e) => setF({ ...f, call_at: e.target.value })} /></Field>
        <Field label="Linked activity">
          <select value={f.intervention_id} onChange={(e) => setF({ ...f, intervention_id: e.target.value })}>
            <option value="">General follow-up</option>
            {activities.map((a) => <option key={a.id} value={a.id}>{a.description}</option>)}
          </select>
        </Field>
      </div>
      <fieldset style={{ border: "none", padding: 0, margin: "0 0 12px" }}>
        <legend style={{ fontWeight: 500, fontSize: "0.9rem" }}>Contact</legend>
        <label className="check"><input type="radio" checked={f.contact_successful} onChange={() => setF({ ...f, contact_successful: true })} /> Successful: spoke to patient or caregiver</label>
        <label className="check"><input type="radio" checked={!f.contact_successful} onChange={() => setF({ ...f, contact_successful: false, complete_activity: false })} /> Unsuccessful: no answer or wrong number</label>
      </fieldset>
      <Field label="Patient feedback (their words)"><textarea value={f.patient_feedback} onChange={(e) => setF({ ...f, patient_feedback: e.target.value })} placeholder='e.g. "I am experiencing difficulty breathing."' /></Field>
      <div className="field"><span>Symptoms or concerns reported</span>
        <div className="chip-row">{SYMPTOMS.map((s) => <button type="button" key={s} className="chip" aria-pressed={f.symptoms.includes(s)} onClick={() => toggle(s)}>{s}</button>)}</div>
      </div>
      <div className="grid-2" style={{ gap: 12 }}>
        <Field label="Next action"><input value={f.next_action} onChange={(e) => setF({ ...f, next_action: e.target.value })} placeholder="e.g. Call again tomorrow" /></Field>
        <Field label="Next follow-up date"><input type="datetime-local" value={f.next_follow_up_at} onChange={(e) => setF({ ...f, next_follow_up_at: e.target.value })} /></Field>
      </div>
      <Field label="Coordinator comments"><textarea value={f.comments} onChange={(e) => setF({ ...f, comments: e.target.value })} /></Field>
      {f.intervention_id && f.contact_successful && !f.escalate && (
        <label className="check"><input type="checkbox" checked={f.complete_activity} onChange={(e) => setF({ ...f, complete_activity: e.target.checked })} /> Mark the linked activity as completed</label>
      )}
      <div className={`notice ${f.escalate ? "alert" : ""}`} style={{ marginTop: 8 }}>
        <label className="check"><input type="checkbox" checked={f.escalate} onChange={(e) => setF({ ...f, escalate: e.target.checked, concern: e.target.checked ? (f.concern || f.patient_feedback) : f.concern })} /> <strong>Escalate to the clinical team</strong></label>
        {f.escalate && (
          <>
            <Field label="Reported concern (kept unchanged in the record)"><textarea value={f.concern} onChange={(e) => setF({ ...f, concern: e.target.value })} /></Field>
            <Field label="Urgency">
              <select value={f.severity} onChange={(e) => setF({ ...f, severity: e.target.value })}>
                <option value="AMBER">AMBER: clinician to review within 2 hours</option>
                <option value="RED">RED: clinician to acknowledge within 10 minutes</option>
              </select>
            </Field>
            <p className="muted">For chest pain, severe breathlessness, fainting or confusion, give the hospital-approved emergency instruction (call 112) first. Escalation does not delay urgent care.</p>
          </>
        )}
      </div>
      {err && <p className="error-text" role="alert">{err}</p>}
    </Dialog>
  );
}
