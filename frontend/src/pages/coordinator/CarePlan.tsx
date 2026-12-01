import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { errorText, post, put, useApi } from "../../api";
import { useAuth } from "../../auth";
import { Dialog, Empty, ErrorBox, Field, Loading, PageHeader, RiskBadge, Section, StatusChip, Synthetic, useToast } from "../../components/ui";
import { date, dateTime, toLocalInput } from "../../format";
import type { EncounterDetail, Intervention, StaffUser } from "../../types";
import { EscalationCard } from "../Escalations";
import { PacketSection } from "./Packet";
import { DischargeChecklist } from "../../components/checklist";
import { ReadmissionBanner, ReadmitButton } from "../../components/Readmit";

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
      <PageHeader title={`${d.patient.full_name}: ${d.handover_pending ? "discharge handover" : "approved care plan"}`}
                  subtitle={<>{d.patient.mrn} · {d.encounter_code} · {d.department.name} · {d.status === "DISCHARGED" ? `Discharged ${date(d.discharged_at)}` : `Admitted · ${[d.ward, d.bed_number && `Bed ${d.bed_number}`].filter(Boolean).join(" · ")}`} {d.is_synthetic && <Synthetic />}</>}
                  actions={<div className="row">
                    <RiskBadge band={d.risk?.band} probability={d.risk?.probability} />
                    <Link className="btn small" to={`/patients/${d.id}`}>Full record</Link>
                    {canAct && d.status === "DISCHARGED" && !d.readmission_link?.as && <button className="btn primary small" onClick={() => setCallFor("general")}>Record follow-up call</button>}
                    {user?.role === "coordinator" && <ReadmitButton e={d} link={d.readmission_link} />}
                  </div>} />
      <ReadmissionBanner link={d.readmission_link} />
      {d.handover_pending && <Handover d={d} canAct={user?.role === "coordinator"} reload={reload} coords={coords.data ?? []} />}
      {d.status !== "DISCHARGED" && !d.handover_pending && <p className="notice warn">The doctor has not approved discharge yet, so there is nothing for the coordinator to do.</p>}

      {d.escalations.filter((e) => e.status !== "RESOLVED").map((e) => <EscalationCard key={e.id} e={e} canAct={false} onChange={reload} />)}

      <PacketSection d={d} reload={reload} />

      {d.status === "DISCHARGED" && <>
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
      </>}

      {callFor && (
        <FollowUpDialog encounter={d} activity={callFor === "general" ? null : callFor}
                        activities={activities.filter((a) => !["COMPLETED", "CANCELLED"].includes(a.status))}
                        onClose={() => setCallFor(null)} onDone={() => { setCallFor(null); reload(); }} />
      )}
    </>
  );
}

/** Doctor approved discharge: show their decision, the checklist, and confirm discharge. */
function Handover({ d, canAct, reload, coords }: { d: EncounterDetail; canAct: boolean; reload: () => void; coords: StaffUser[] }) {
  const toast = useToast();
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const plan = d.plan;
  const mineOpen = d.readiness_items.filter((i) => i.owner_role === "coordinator" && i.status !== "DONE" && i.status !== "NA");
  const doctorItems = d.readiness_items.filter((i) => i.owner_role === "clinician");
  const actions = (plan?.interventions ?? []).filter((i) => i.status !== "REJECTED" && !(i.status === "CANCELLED" && !i.coordinator_comments));
  const toSetUp = d.activities_to_set_up ?? 0;
  async function confirm() {
    setBusy(true);
    try {
      await post(`/api/encounters/${d.id}/discharge`, { reason: reason.trim() || null });
      toast("ok", `${d.patient.full_name} discharged. The follow-up activities are now on your worklist.`);
      setConfirming(false);
      reload();
    } catch (e) {
      toast("error", errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="notice" role="status" data-tour="co-handover">
        <strong>Discharge approved by {plan?.clinician ?? "the doctor"}</strong>{plan?.approved_at && ` on ${dateTime(plan.approved_at)}`}.
        {" "}Set up every care activity and complete your checklist items, then confirm the discharge to start the follow-up plan.
      </div>
      <div className="grid-2">
        <Section title="Doctor's clinical review (read-only)">
          <dl className="kv">
            <dt>Decision</dt><dd>Fit for discharge · plan {plan?.approved_with_changes ? "approved with the doctor's changes" : "approved as suggested"}</dd>
            {d.readiness_reason && <><dt>Doctor's note</dt><dd>{d.readiness_reason}</dd></>}
            {plan?.clinician_comments && <><dt>Comment</dt><dd>{plan.clinician_comments}</dd></>}
          </dl>
          <h3 style={{ margin: "8px 0 4px" }}>Doctor's checklist items</h3>
          <ul className="checklist">{doctorItems.map((i) => (
            <li key={i.item_key}><StatusChip status={i.status} label={i.status === "DONE" ? "Done" : i.status === "NA" ? "N/A" : "Open"} />
              <span className="grow">{i.label}{i.done_by && <span className="cell-sub">by {i.done_by}{i.done_at ? ` · ${dateTime(i.done_at)}` : ""}</span>}</span></li>
          ))}</ul>
        </Section>
        <Section title="Your discharge checklist" tour="co-checklist">
          <DischargeChecklist d={d} reload={reload} only="coordinator" />
        </Section>
      </div>
      <Section title={`Set up care activities (${actions.length - toSetUp} of ${actions.length} ready)`} tour="co-setup">
        <p className="muted">Before discharge, set up every activity the doctor approved: <strong>schedule</strong> it (a suggested time is filled in from the doctor's plan), <strong>mark it completed</strong> if it was done in hospital, or <strong>cancel</strong> it with a reason. The patient can be discharged only when all are set up.</p>
        {actions.map((i) => (
          <Activity key={i.id} iv={i} canAct={canAct} coordinators={coords} onChange={reload} onCall={() => {}} handover />
        ))}
      </Section>
      {canAct && (
        <div className="card row" style={{ position: "sticky", bottom: 0, paddingRight: 88 }}>
          <span className={toSetUp ? "overdue-flag" : "muted"}>
            {toSetUp ? `${toSetUp} care ${toSetUp === 1 ? "activity" : "activities"} still to set up` : "All care activities set up"}
            {" · "}{mineOpen.length ? `${mineOpen.length} of your checklist items open` : "checklist done"}
          </span>
          <span className="spacer" />
          <button className="btn primary" disabled={toSetUp > 0} title={toSetUp ? "Set up every care activity first" : undefined}
                  onClick={() => setConfirming(true)}>Confirm discharge</button>
        </div>
      )}
      <Dialog title="Confirm discharge?" open={confirming} onClose={() => setConfirming(false)}
              footer={<><button className="btn" onClick={() => setConfirming(false)}>Cancel</button>
                <button className="btn primary" disabled={busy || (mineOpen.length > 0 && !reason.trim())} onClick={confirm}>{busy ? "Discharging…" : "Discharge patient"}</button></>}>
        <p>{d.patient.full_name} leaves hospital now. The doctor is notified and the follow-up plan starts with the {actions.filter((a) => a.scheduled_for && !["COMPLETED", "CANCELLED"].includes(a.status)).length} activities you scheduled.</p>
        {mineOpen.length > 0 && (
          <Field label={`Reason (${mineOpen.length} of your checklist items are still open)`}>
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Son will arrange transport; teach-back done by phone" />
          </Field>
        )}
      </Dialog>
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

/** Suggested time before discharge: the doctor's "day N after discharge", at 10:00. */
function suggestedTime(days: number): string {
  const t = new Date();
  t.setDate(t.getDate() + Math.max(days, 1));
  t.setHours(10, 0, 0, 0);
  return toLocalInput(t);
}

function Activity({ iv, canAct, coordinators, onChange, onCall, handover = false }: { iv: Intervention; canAct: boolean; coordinators: StaffUser[]; onChange: () => void; onCall: () => void; handover?: boolean }) {
  const toast = useToast();
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState("");
  const active = ["APPROVED", "ASSIGNED", "IN_PROGRESS", "ESCALATED"].includes(iv.status);
  const needsSetUp = handover && active && !iv.scheduled_for;
  const [when, setWhen] = useState(needsSetUp ? suggestedTime(iv.due_offset_days) : "");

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
        {needsSetUp ? <StatusChip status="PENDING" label="To set up" /> : <StatusChip status={iv.display_status} label={iv.display_label} />}
        <span className="spacer" />
        <span className={iv.status === "CANCELLED" || iv.status === "COMPLETED" || needsSetUp ? "muted" : iv.overdue ? "overdue-flag" : iv.hours_to_due != null && iv.hours_to_due < 24 ? "overdue-flag" : "muted"}>
          {iv.status === "COMPLETED" ? `Completed ${dateTime(iv.completed_at)}`
            : iv.status === "CANCELLED" ? (iv.due_at ? `Was due ${date(iv.due_at)}` : "Cancelled")
            : needsSetUp ? `Doctor's plan: day ${iv.due_offset_days} after discharge`
            : handover && iv.scheduled_for ? `Scheduled for ${dateTime(iv.scheduled_for)}`
            : dueText(iv.hours_to_due, iv.due_at)}
        </span>
      </div>
      <p className="muted" style={{ marginTop: 4 }}>{iv.assigned_coordinator ? `Assigned to ${iv.assigned_coordinator}` : needsSetUp ? "Assigned to you when you set it up" : "Not assigned"}
        {iv.scheduled_for ? ` · scheduled for ${dateTime(iv.scheduled_for)}` : ""}{iv.coordinator_comments ? ` · "${iv.coordinator_comments}"` : ""}</p>
      {canAct && active && (
        <div className="row" style={{ marginTop: 8 }}>
          {!handover && iv.intervention_type.includes("call") && <button className="btn small primary" onClick={onCall}>Record call</button>}
          {iv.status !== "COMPLETED" && (
            <span className="row" style={{ gap: 4 }}>
              <input type="datetime-local" aria-label="Schedule for" value={when} onChange={(e) => setWhen(e.target.value)} style={{ padding: 4 }} />
              <button className="btn small" disabled={!when} onClick={schedule}>{iv.status === "IN_PROGRESS" ? "Reschedule" : "Schedule"}</button>
            </span>
          )}
          {(iv.status !== "APPROVED" || handover) && <button className="btn small" onClick={() => setStatus("COMPLETED")}>Mark completed</button>}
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
