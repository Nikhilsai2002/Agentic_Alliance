import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { errorText, post, put, useApi } from "../../api";
import { useAuth } from "../../auth";
import { Dialog, Empty, ErrorBox, Field, Loading, PageHeader, RiskBadge, Section, StatusChip, Synthetic, useToast } from "../../components/ui";
import { date, dateTime, toLocalInput } from "../../format";
import type { EncounterDetail, FollowUp, Intervention, StaffUser } from "../../types";
import { EscalationCard } from "../Escalations";
import { PacketSection } from "./Packet";
import { DischargeChecklist, ITEM_HELP } from "../../components/checklist";
import { ReadmissionBanner, ReadmitButton, ReadmitDecision, SuccessTick } from "../../components/Readmit";

const SYMPTOMS = ["breathless", "chest pain", "swelling", "fever", "dizzy", "pain", "confused", "not eating"];
/** Symptoms that mean "urgent": suggest RED and the emergency instruction. */
const RED_FLAGS = ["chest pain", "breathless", "confused"];
const OPEN = ["APPROVED", "ASSIGNED", "IN_PROGRESS", "ESCALATED"];

/** One coordinator page per stay. Before discharge: the 4-step handover. After discharge:
 *  the 30-day follow-up (timeline, calls, doctor decisions, readmission, day-30 close). */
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
  const fu = d.follow_up;
  const closed = !!fu?.closed_at || !!d.readmission_link?.as;
  const activities = (d.plan?.interventions ?? []).filter((i) => !["AWAITING_APPROVAL", "REJECTED", "RECOMMENDED"].includes(i.status));
  const title = d.handover_pending ? "discharge handover"
    : d.status !== "DISCHARGED" ? "care plan"
    : closed ? "follow-up closed"
    : `follow-up · day ${fu?.day ?? "?"} of ${fu?.length ?? 30}`;

  return (
    <>
      <PageHeader title={`${d.patient.full_name}: ${title}`}
                  subtitle={<>{d.patient.mrn} · {d.encounter_code} · {d.department.name} · {d.status === "DISCHARGED" ? `Discharged ${date(d.discharged_at)}` : `Admitted · ${[d.ward, d.bed_number && `Bed ${d.bed_number}`].filter(Boolean).join(" · ")}`} {d.is_synthetic && <Synthetic />}</>}
                  actions={<div className="row">
                    <RiskBadge band={d.risk?.band} probability={d.risk?.probability} />
                    <Link className="btn small" to={`/patients/${d.id}`}>Full record</Link>
                    {canAct && d.status === "DISCHARGED" && !closed && <button className="btn primary small" onClick={() => setCallFor("general")}>Record call</button>}
                    {user?.role === "coordinator" && !d.readmission_link?.recommendation && <ReadmitButton e={d} link={d.readmission_link} />}
                  </div>} />
      <ReadmissionBanner link={d.readmission_link} />

      {d.handover_pending && <HandoverWizard d={d} canAct={user?.role === "coordinator"} reload={reload} coords={coords.data ?? []} />}
      {d.status !== "DISCHARGED" && !d.handover_pending && <p className="notice warn">The doctor has not approved discharge yet, so there is nothing for the coordinator to do.</p>}

      {d.status === "DISCHARGED" && (
        <FollowUpView d={d} canAct={canAct} closed={closed} activities={activities} coords={coords.data ?? []}
                      reload={reload} onCall={setCallFor} />
      )}

      {callFor && (
        <FollowUpDialog encounter={d} activity={callFor === "general" ? null : callFor}
                        activities={activities.filter((a) => !["COMPLETED", "CANCELLED"].includes(a.status))}
                        onClose={() => setCallFor(null)} onDone={() => { setCallFor(null); reload(); }} />
      )}
    </>
  );
}

/* ------------------------------------------------------------------ ① handover wizard */

const STEPS = ["Review the plan", "Prepare the patient", "Schedule follow-ups", "Discharge"];
/** Checklist items that are ticked by a care activity in step 3 instead of by hand. */
const FROM_ACTIVITIES: Record<string, string> = {
  follow_up_booked: "Ticked when you schedule the appointment confirmation in step 3",
  teach_back: "Ticked when you mark patient education completed in step 3",
};

function HandoverWizard({ d, canAct, reload, coords }: { d: EncounterDetail; canAct: boolean; reload: () => void; coords: StaffUser[] }) {
  const toast = useToast();
  const plan = d.plan;
  const mineOpen = d.readiness_items.filter((i) => i.owner_role === "coordinator" && i.status !== "DONE" && i.status !== "NA");
  const prepOpen = mineOpen.filter((i) => !FROM_ACTIVITIES[i.item_key]);
  const doctorItems = d.readiness_items.filter((i) => i.owner_role === "clinician");
  const actions = (plan?.interventions ?? []).filter((i) => i.status !== "REJECTED" && !(i.status === "CANCELLED" && !i.coordinator_comments));
  const toSetUp = d.activities_to_set_up ?? 0;
  const done = [true, prepOpen.length === 0, toSetUp === 0, false];
  const [step, setStep] = useState(() => (toSetUp === 0 && prepOpen.length === 0 ? 3 : prepOpen.length === 0 ? 2 : 0));
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [finished, setFinished] = useState(false);

  async function confirm() {
    setBusy(true);
    try {
      await post(`/api/encounters/${d.id}/discharge`, { reason: reason.trim() || null });
      setFinished(true);
      window.setTimeout(() => {
        toast("ok", `${d.patient.full_name} discharged. The follow-up plan has started and is on your Today list.`);
        setFinished(false);
        reload();
      }, 1500);
    } catch (e) {
      toast("error", errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const scheduled = actions.filter((a) => a.scheduled_for && !["COMPLETED", "CANCELLED"].includes(a.status));

  return (
    <>
      {finished && <SuccessTick title="Patient discharged" detail={`${d.patient.full_name} · follow-up day 1 starts now`} />}
      <div className="notice" role="status" data-tour="co-handover">
        <strong>Discharge approved by {plan?.clinician ?? "the doctor"}</strong>{plan?.approved_at && ` on ${dateTime(plan.approved_at)}`}.
        {" "}Work through the four steps, then discharge the patient to start the 30-day follow-up.
      </div>

      <nav className="wizard-steps" aria-label="Handover steps">
        {STEPS.map((label, i) => (
          <button key={label} type="button" className={`wizard-step ${i === step ? "current" : ""} ${done[i] && i !== step ? "done" : ""}`}
                  aria-current={i === step ? "step" : undefined} onClick={() => setStep(i)}>
            <span className="wizard-dot">{done[i] && i !== step ? "✓" : i + 1}</span>
            <span>{label}</span>
          </button>
        ))}
      </nav>

      {step === 0 && (
        <div className="grid-2">
          <Section title="Doctor's decision">
            <dl className="kv">
              <dt>Decision</dt><dd>Fit for discharge · plan {plan?.approved_with_changes ? "approved with the doctor's changes" : "approved as suggested"}</dd>
              {d.readiness_reason && <><dt>Doctor's note</dt><dd>{d.readiness_reason}</dd></>}
              {plan?.clinician_comments && <><dt>Comment</dt><dd>{plan.clinician_comments}</dd></>}
              <dt>Risk</dt><dd><RiskBadge band={d.risk?.band} probability={d.risk?.probability} /></dd>
            </dl>
            {d.explanation && d.explanation.increases.length > 0 && <>
              <h3 style={{ margin: "10px 0 4px" }}>Why this patient may come back</h3>
              <ul className="muted" style={{ margin: 0, paddingLeft: 18 }}>
                {d.explanation.increases.slice(0, 3).map((x) => <li key={x.feature}>{x.sentence || `${x.label}: ${x.value}`}</li>)}
              </ul>
            </>}
          </Section>
          <Section title="What the doctor completed">
            <ul className="checklist">{doctorItems.map((i) => (
              <li key={i.item_key}><StatusChip status={i.status} label={i.status === "DONE" ? "Done" : i.status === "NA" ? "N/A" : "Open"} />
                <span className="grow">{i.label}{ITEM_HELP[i.item_key] && <span className="cell-sub">{ITEM_HELP[i.item_key]}</span>}{i.done_by && <span className="cell-sub">by {i.done_by}{i.done_at ? ` · ${dateTime(i.done_at)}` : ""}</span>}</span></li>
            ))}</ul>
            <h3 style={{ margin: "10px 0 4px" }}>Follow-up plan ({actions.length} activities)</h3>
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {actions.map((a) => <li key={a.id}>{a.description} <span className="muted">· day {a.due_offset_days}</span></li>)}
            </ul>
          </Section>
        </div>
      )}

      {step === 1 && (
        <>
          <Section title="Get the patient ready to go home" tour="co-checklist">
            <p className="muted">Transport, caregiver, consent for messages and emergency instructions. Items marked "from step 3" tick themselves when you set up the matching activity.</p>
            <DischargeChecklist d={d} reload={reload} only="coordinator" />
            <ul className="muted" style={{ margin: "6px 0 0", paddingLeft: 18, fontSize: "0.82rem" }}>
              {Object.entries(FROM_ACTIVITIES).map(([k, v]) => {
                const item = d.readiness_items.find((i) => i.item_key === k);
                return item ? <li key={k}>{item.label}: {item.status === "DONE" ? "done" : v}</li> : null;
              })}
            </ul>
          </Section>
          <PacketSection d={d} reload={reload} />
        </>
      )}

      {step === 2 && (
        <Section title={`Schedule follow-ups (${actions.length - toSetUp} of ${actions.length} set up)`} tour="co-setup">
          <p className="muted">For each activity: <strong>schedule</strong> it (a time is suggested from the doctor's plan), <strong>mark it completed</strong> if it was done before the patient leaves, or <strong>cancel</strong> it with a reason.</p>
          {actions.map((i) => (
            <Activity key={i.id} iv={i} canAct={canAct} coordinators={coords} onChange={reload} onCall={() => {}} handover />
          ))}
        </Section>
      )}

      {step === 3 && (
        <Section title="Discharge the patient">
          <dl className="kv">
            <dt>Checklist</dt><dd>{mineOpen.length ? <span className="overdue-flag">{mineOpen.length} open: {mineOpen.map((i) => i.label).join(", ")}</span> : "All done"}</dd>
            <dt>Follow-ups</dt><dd>{toSetUp ? <span className="overdue-flag">{toSetUp} still to set up</span> : `${scheduled.length} scheduled`}</dd>
          </dl>
          {scheduled.length > 0 && (
            <ul style={{ margin: "8px 0", paddingLeft: 18 }}>
              {[...scheduled].sort((a, b) => (a.scheduled_for ?? "").localeCompare(b.scheduled_for ?? "")).map((a) => (
                <li key={a.id}>{dateTime(a.scheduled_for)}: {a.description}</li>
              ))}
            </ul>
          )}
          {mineOpen.length > 0 && (
            <Field label={`Reason for discharging with ${mineOpen.length} checklist item${mineOpen.length === 1 ? "" : "s"} open`}>
              <textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Son will arrange transport; teach-back done by phone" />
            </Field>
          )}
          {canAct && (
            <div className="row" style={{ marginTop: 8 }}>
              <span className="spacer" />
              <button className="btn primary" disabled={busy || toSetUp > 0 || (mineOpen.length > 0 && !reason.trim())}
                      title={toSetUp ? "Set up every follow-up in step 3 first" : undefined} onClick={confirm}>
                {busy ? "Discharging…" : "Discharge and start follow-up"}
              </button>
            </div>
          )}
        </Section>
      )}

      <div className="row" style={{ justifyContent: "space-between", marginTop: 4 }}>
        <button className="btn" disabled={step === 0} onClick={() => setStep(step - 1)}>Back</button>
        {step < 3 && <button className="btn primary" onClick={() => setStep(step + 1)}>Next: {STEPS[step + 1].toLowerCase()}</button>}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ ② follow-up (days 1-30) */

function FollowUpView({ d, canAct, closed, activities, coords, reload, onCall }: {
  d: EncounterDetail; canAct: boolean; closed: boolean; activities: Intervention[]; coords: StaffUser[];
  reload: () => void; onCall: (iv: Intervention | "general") => void;
}) {
  const fu = d.follow_up;
  const open = d.escalations.filter((e) => e.status !== "RESOLVED");
  const lastDecision = d.escalations.find((e) => e.status === "RESOLVED" && e.assessment && e.assessment !== "readmitted" && e.assessment !== "readmit");
  const [closing, setClosing] = useState<"completed" | "lost_to_follow_up" | null>(null);

  return (
    <>
      {fu && <FollowUpTimeline d={d} activities={activities} />}
      {fu?.closed_at && (
        <p className="notice" role="status">
          <strong>Follow-up closed: {fu.closure_label}</strong> on {date(fu.closed_at)}{fu.closure_note ? `. ${fu.closure_note}` : ""}
        </p>
      )}

      <ReadmitDecision e={d} link={d.readmission_link} onChange={reload} />
      {open.map((e) => <EscalationCard key={e.id} e={e} canAct={false} onChange={reload} />)}
      {!open.length && lastDecision && !closed && <EscalationCard e={lastDecision} canAct={false} onChange={reload} />}

      <PacketSection d={d} reload={reload} />

      <Section title="Care activities" tour="co-tasks">
        <p className="muted">Pending → Scheduled → Completed. An unanswered call is retried the next day; after 3 unanswered calls the doctor is alerted.</p>
        {!activities.length ? <Empty title="No activities yet" /> : activities.map((i) => (
          <Activity key={i.id} iv={i} canAct={canAct && !closed} coordinators={coords} onChange={reload} onCall={() => onCall(i)} />
        ))}
      </Section>

      <Section title="Call history">
        <CallHistory items={d.follow_ups} />
      </Section>

      {canAct && fu && !closed && (
        <Section title="Close the follow-up">
          <p className="muted">
            {fu.can_complete
              ? "Day 30 has passed. Close the plan: the 30-day outcome is recorded as not readmitted and any open activities are closed."
              : `The follow-up runs until day ${fu.length} (${date(fu.ends_at)}). If the patient cannot be reached at all, you can close it early as lost to follow-up.`}
          </p>
          <div className="row" style={{ gap: 8 }}>
            <button className="btn primary" disabled={!fu.can_complete || open.length > 0} onClick={() => setClosing("completed")}
                    title={open.length ? "Wait for the doctor to answer the open escalation" : !fu.can_complete ? `Available from day ${fu.length}` : undefined}>
              Close as completed
            </button>
            <button className="btn" disabled={open.length > 0} onClick={() => setClosing("lost_to_follow_up")}>Lost to follow-up</button>
          </div>
        </Section>
      )}
      {closing && <CloseDialog d={d} closure={closing} onClose={() => setClosing(null)} onDone={() => { setClosing(null); reload(); }} />}
    </>
  );
}

/** Day 1-30 after discharge: today, and each activity on the day it is (or was) due. */
function FollowUpTimeline({ d, activities }: { d: EncounterDetail; activities: Intervention[] }) {
  const fu = d.follow_up!;
  const start = d.discharged_at ? new Date(d.discharged_at).getTime() : Date.now();
  const dayOf = (iso: string | null) => (iso ? Math.min(Math.max(Math.floor((new Date(iso).getTime() - start) / 86400000) + 1, 1), fu.length) : null);
  const pct = (day: number) => ((day - 0.5) / fu.length) * 100;
  const marks = activities
    .filter((a) => a.status !== "CANCELLED")
    .map((a) => ({ a, day: dayOf(a.status === "COMPLETED" ? a.completed_at : a.scheduled_for ?? a.due_at) }))
    .filter((m): m is { a: Intervention; day: number } => m.day != null);
  const today = Math.min(fu.day, fu.length);
  return (
    <div className="card fu-timeline" aria-label={`Follow-up day ${fu.day} of ${fu.length}`}>
      <div className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
        <strong>30-day follow-up</strong>
        <span className="muted">{fu.closed_at ? fu.closure_label : fu.day > fu.length ? `Day ${fu.day}: window ended` : `Day ${fu.day} of ${fu.length}`} · ends {date(fu.ends_at)}</span>
      </div>
      <div className="fu-track">
        <div className="fu-elapsed" style={{ width: `${(today / fu.length) * 100}%` }} />
        {!fu.closed_at && <div className="fu-today" style={{ left: `${pct(today)}%` }} title={`Today: day ${fu.day}`} />}
        {marks.map(({ a, day }) => (
          <span key={a.id} className={`fu-mark ${a.status === "COMPLETED" ? "done" : a.overdue ? "overdue" : a.status === "ESCALATED" ? "escalated" : ""}`}
                style={{ left: `${pct(day)}%` }} title={`Day ${day}: ${a.description} (${a.display_label})`} />
        ))}
      </div>
      <div className="fu-scale muted"><span>Day 1</span><span>Day 7</span><span>Day 14</span><span>Day 21</span><span>Day 30</span></div>
      <div className="fu-legend muted">
        <span><i className="fu-mark done" /> Completed</span>
        <span><i className="fu-mark" /> Scheduled</span>
        <span><i className="fu-mark overdue" /> Overdue</span>
        <span><i className="fu-mark escalated" /> With the doctor</span>
      </div>
    </div>
  );
}

function CallHistory({ items }: { items: FollowUp[] }) {
  if (!items.length) return <p className="muted">No calls recorded yet.</p>;
  return (
    <ul className="timeline">
      {items.map((f) => (
        <li key={f.id}>
          <strong>Call {f.attempt_number}</strong> · {dateTime(f.call_at)} · {f.contact_successful ? "Spoke to the patient" : "No answer"} · {f.recorded_by}
          {f.patient_feedback && <div>Patient said: "{f.patient_feedback}"</div>}
          {f.symptoms.length > 0 && <div className="muted">Symptoms: {f.symptoms.join(", ")}</div>}
          {f.next_action && <div className="muted">Next: {f.next_action}{f.next_follow_up_at ? ` · ${dateTime(f.next_follow_up_at)}` : ""}</div>}
          {f.comments && <div className="muted">Comments: {f.comments}</div>}
          {f.escalation_id && <div className="overdue-flag">Escalated to the doctor</div>}
        </li>
      ))}
    </ul>
  );
}

function CloseDialog({ d, closure, onClose, onDone }: { d: EncounterDetail; closure: "completed" | "lost_to_follow_up"; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const lost = closure === "lost_to_follow_up";
  async function submit() {
    setBusy(true);
    try {
      await post(`/api/encounters/${d.id}/close-follow-up`, { closure, note: note.trim() || null });
      toast("ok", lost ? "Closed as lost to follow-up" : `${d.patient.full_name}'s 30-day follow-up is complete`);
      onDone();
    } catch (e) {
      toast("error", errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title={lost ? "Close as lost to follow-up?" : "Close the follow-up as completed?"} open onClose={onClose}
            footer={<><button className="btn" onClick={onClose}>Cancel</button>
              <button className="btn primary" disabled={busy || (lost && !note.trim())} onClick={submit}>{busy ? "Closing…" : "Close follow-up"}</button></>}>
      <p>{lost ? "Use this only when the patient cannot be reached despite repeated attempts. Open activities are closed." : "The 30-day outcome is recorded as not readmitted. Open activities are closed."}</p>
      <Field label={lost ? "Attempts made (required)" : "Closing note (optional)"}>
        <textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder={lost ? "e.g. 5 calls on days 3-12, SMS and WhatsApp unanswered, caregiver number switched off" : "e.g. Recovered well, attended OPD on day 7"} />
      </Field>
    </Dialog>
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
  const active = OPEN.includes(iv.status);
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
            : iv.status === "ESCALATED" ? "With the doctor"
            : needsSetUp ? `Doctor's plan: day ${iv.due_offset_days} after discharge`
            : handover && iv.scheduled_for ? `Scheduled for ${dateTime(iv.scheduled_for)}`
            : dueText(iv.hours_to_due, iv.due_at)}
        </span>
      </div>
      <p className="muted" style={{ marginTop: 4 }}>{iv.assigned_coordinator ? `Assigned to ${iv.assigned_coordinator}` : needsSetUp ? "Assigned to you when you set it up" : "Not assigned"}
        {iv.scheduled_for ? ` · scheduled for ${dateTime(iv.scheduled_for)}` : ""}{iv.coordinator_comments ? ` · "${iv.coordinator_comments}"` : ""}</p>
      {canAct && active && (
        <div className="row" style={{ marginTop: 8 }}>
          {!handover && iv.status !== "ESCALATED" && <button className="btn small primary" onClick={onCall}>Record call</button>}
          {iv.status !== "COMPLETED" && iv.status !== "ESCALATED" && (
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
        <Field label="Reason (required)"><textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Done at the OPD visit instead" /></Field>
      </Dialog>
    </div>
  );
}

type Outcome = "fine" | "no_answer" | "concern";

/** Record a call in three outcomes: fine (activity completed), no answer (retried
 *  automatically; the doctor is alerted after 3) or a concern (escalated to the doctor). */
function FollowUpDialog({ encounter, activity, activities, onClose, onDone }: {
  encounter: EncounterDetail; activity: Intervention | null; activities: Intervention[]; onClose: () => void; onDone: () => void;
}) {
  const toast = useToast();
  const [outcome, setOutcome] = useState<Outcome>("fine");
  const [f, setF] = useState({
    intervention_id: activity?.id?.toString() ?? "", call_at: toLocalInput(new Date()),
    patient_feedback: "", symptoms: [] as string[], next_follow_up_at: "", comments: "",
    complete_activity: true, concern: "", severity: "AMBER",
  });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const attempt = encounter.follow_ups.length + 1;
  const redFlag = f.symptoms.some((s) => RED_FLAGS.includes(s));

  async function submit() {
    setBusy(true);
    setErr(null);
    try {
      const rec = await post<FollowUp>("/api/followups", {
        encounter_id: encounter.id,
        intervention_id: f.intervention_id ? Number(f.intervention_id) : null,
        call_at: new Date(f.call_at).toISOString(),
        contact_successful: outcome !== "no_answer",
        patient_feedback: f.patient_feedback || null,
        symptoms: outcome === "no_answer" ? [] : f.symptoms,
        next_action: null,
        next_follow_up_at: f.next_follow_up_at ? new Date(f.next_follow_up_at).toISOString() : null,
        comments: f.comments || null,
        complete_activity: outcome === "fine" && f.complete_activity,
        escalate: outcome === "concern",
        concern: outcome === "concern" ? f.concern : null,
        severity: f.severity,
      });
      toast("ok", outcome === "concern" ? "Call recorded and sent to the doctor"
        : outcome === "no_answer" ? (rec.escalation_id ? "No answer again: the doctor has been alerted" : `No answer recorded. ${rec.next_action ?? "Call again"}${rec.next_follow_up_at ? ` on ${dateTime(rec.next_follow_up_at)}` : ""}`)
        : "Call recorded");
      onDone();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const toggle = (s: string) => {
    const symptoms = f.symptoms.includes(s) ? f.symptoms.filter((x) => x !== s) : [...f.symptoms, s];
    setF({ ...f, symptoms, severity: symptoms.some((x) => RED_FLAGS.includes(x)) ? "RED" : f.severity });
    if (symptoms.length && outcome === "fine") setOutcome("concern");
  };
  const choose = (o: Outcome) => {
    setOutcome(o);
    if (o === "concern" && !f.concern) setF({ ...f, concern: f.patient_feedback });
  };

  return (
    <Dialog title={`Follow-up call ${attempt}`} open onClose={onClose}
            footer={<><button className="btn" onClick={onClose}>Cancel</button>
              <button className={`btn ${outcome === "concern" ? "danger" : "primary"}`} disabled={busy || (outcome === "concern" && !f.concern.trim())} onClick={submit}>
                {busy ? "Saving…" : outcome === "concern" ? "Save and send to doctor" : outcome === "no_answer" ? "Save: no answer" : "Save call"}</button></>}>
      <div className="grid-2" style={{ gap: 12 }}>
        <Field label="Call date and time"><input type="datetime-local" value={f.call_at} onChange={(e) => setF({ ...f, call_at: e.target.value })} /></Field>
        <Field label="About">
          <select value={f.intervention_id} onChange={(e) => setF({ ...f, intervention_id: e.target.value })}>
            <option value="">General follow-up</option>
            {activities.map((a) => <option key={a.id} value={a.id}>{a.description}</option>)}
          </select>
        </Field>
      </div>
      <div className="field"><span>How did the call go?</span>
        <div className="row outcome-choice" role="radiogroup" style={{ gap: 6, flexWrap: "wrap" }}>
          <button type="button" role="radio" aria-checked={outcome === "fine"} className={`btn small ${outcome === "fine" ? "primary" : ""}`} onClick={() => choose("fine")}>Patient is fine</button>
          <button type="button" role="radio" aria-checked={outcome === "no_answer"} className={`btn small ${outcome === "no_answer" ? "primary" : ""}`} onClick={() => choose("no_answer")}>No answer</button>
          <button type="button" role="radio" aria-checked={outcome === "concern"} className={`btn small ${outcome === "concern" ? "danger" : ""}`} onClick={() => choose("concern")}>Concern: send to doctor</button>
        </div>
      </div>

      {outcome === "no_answer" ? (
        <>
          <p className="muted">The next try is booked for tomorrow at this time unless you pick another time. After 3 unanswered calls about the same activity the doctor is alerted automatically.</p>
          <Field label="Call again at (optional)"><input type="datetime-local" value={f.next_follow_up_at} onChange={(e) => setF({ ...f, next_follow_up_at: e.target.value })} /></Field>
        </>
      ) : (
        <>
          <Field label="What the patient said (their words)"><textarea value={f.patient_feedback} onChange={(e) => setF({ ...f, patient_feedback: e.target.value })} placeholder='e.g. "I get breathless climbing the stairs."' /></Field>
          <div className="field"><span>Symptoms reported</span>
            <div className="chip-row">{SYMPTOMS.map((s) => <button type="button" key={s} className="chip" aria-pressed={f.symptoms.includes(s)} onClick={() => toggle(s)}>{s}</button>)}</div>
          </div>
          {outcome === "fine" && f.intervention_id && (
            <label className="check"><input type="checkbox" checked={f.complete_activity} onChange={(e) => setF({ ...f, complete_activity: e.target.checked })} /> Mark this activity completed</label>
          )}
          {outcome === "concern" && (
            <div className="notice alert" style={{ marginTop: 8 }}>
              {redFlag && <p style={{ marginTop: 0 }}><strong>Red-flag symptom.</strong> Tell the patient to call 112 or come to the emergency department now; sending to the doctor does not delay urgent care.</p>}
              <Field label="Concern for the doctor (kept unchanged in the record)"><textarea value={f.concern} onChange={(e) => setF({ ...f, concern: e.target.value })} /></Field>
              <Field label="Urgency">
                <select value={f.severity} onChange={(e) => setF({ ...f, severity: e.target.value })}>
                  <option value="AMBER">AMBER: doctor reviews within 2 hours</option>
                  <option value="RED">RED: doctor acknowledges within 10 minutes</option>
                </select>
              </Field>
              <p className="muted" style={{ marginBottom: 0 }}>The doctor decides: home-care advice, a medicine change, an earlier OPD visit or readmission. You are notified with the next step.</p>
            </div>
          )}
        </>
      )}
      <Field label="Comments"><textarea value={f.comments} onChange={(e) => setF({ ...f, comments: e.target.value })} /></Field>
      {err && <p className="error-text" role="alert">{err}</p>}
    </Dialog>
  );
}
