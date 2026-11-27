import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { errorText, post, put, useApi } from "../../api";
import { useAuth } from "../../auth";
import {
  Dialog, Empty, ErrorBox, Field, Loading, PageHeader, RiskBadge, Section, StatusChip, Synthetic, Tabs, useToast,
} from "../../components/ui";
import { date, dateTime, OUTCOMES, pct, READINESS, REASONS, titleCase } from "../../format";
import { ReportsPanel } from "../../components/reports";
import type { Driver, EncounterDetail, FrontDeskRecord, Plan } from "../../types";
import { EscalationCard } from "../Escalations";
import { FrontDeskRecordView } from "../frontdesk/FrontDeskRecord";
import { DoctorWorkspace } from "./DoctorWorkspace";

type Reload = () => void;

export function PatientRecord() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const { data, error, loading, reload } = useApi<EncounterDetail | FrontDeskRecord>(`/api/encounters/${id}`);
  const { user } = useAuth();
  const doctor = user?.role === "clinician";
  const clinical = doctor || user?.role === "admin";
  const tab = params.get("tab") ?? (doctor ? "discharge" : "overview");

  if (loading && !data) return <Loading label="Loading patient record…" />;
  if (error || !data) return <ErrorBox message={error ?? "Not found"} onRetry={reload} />;
  if (data.view === "front_desk") return <FrontDeskRecordView d={data as FrontDeskRecord} reload={reload} />;
  const d = data as EncounterDetail;

  const tabs = [
    { id: "discharge", label: "Discharge review" },
    { id: "overview", label: "Overview" },
    { id: "reports", label: "Reports", count: d.reports.length },
    { id: "demographics", label: "Demographics" },
    { id: "history", label: "Medical history" },
    { id: "encounters", label: "Encounters", count: d.encounters.length },
    { id: "risk", label: "Risk prediction" },
    { id: "xai", label: "Explainable AI" },
    { id: "plan", label: "Intervention plan" },
    { id: "review", label: "Clinical review" },
    { id: "followups", label: "Follow-up history", count: d.follow_ups.length + d.escalations.length },
    { id: "summary", label: "Discharge summary" },
  ];

  return (
    <>
      <PageHeader
        title={d.patient.full_name}
        subtitle={<>{d.patient.mrn} · {d.encounter_code} · {d.department.name} · {d.patient.sex}, {d.patient.age_band} · LOS {d.length_of_stay ?? "—"} days · Attending: {d.attending ?? "—"} {d.is_synthetic && <Synthetic />}</>}
        actions={<div className="row">
          {d.is_readmission && <span className="badge band-high">30-day readmission</span>}
          <RiskBadge band={d.risk?.band} probability={d.risk?.probability} />
          <StatusChip status={d.readiness} label={d.readiness_label} />
          <StatusChip status={d.status} />
          {user?.role === "coordinator" && d.status === "DISCHARGED" && <Link className="btn primary small" to={`/care/${d.id}`}>Open care plan</Link>}
        </div>} />
      <Tabs tabs={tabs} active={tab} onChange={(t) => setParams({ tab: t }, { replace: true })} />
      {tab === "discharge" && <DoctorWorkspace d={d} reload={reload} canAct={doctor} />}
      {tab === "reports" && (
        <Section title="Clinical reports">
          <ReportsPanel patientId={d.patient.id} reports={d.reports} canUpload={false} onChange={reload} />
        </Section>
      )}
      {tab === "overview" && <Overview d={d} clinical={clinical} reload={reload} go={(t) => setParams({ tab: t })} />}
      {tab === "demographics" && <Demographics d={d} />}
      {tab === "history" && <History d={d} />}
      {tab === "encounters" && <Encounters d={d} />}
      {tab === "risk" && <Risk d={d} clinical={clinical} reload={reload} />}
      {tab === "xai" && <Xai d={d} />}
      {tab === "plan" && <PlanTab d={d} clinical={false} reload={reload} />}
      {tab === "review" && <Review d={d} clinical={clinical} reload={reload} />}
      {tab === "followups" && <FollowUps d={d} clinical={clinical} reload={reload} />}
      {tab === "summary" && <Summary d={d} />}
    </>
  );
}

/* ------------------------------------------------------------------ overview (30-second brief) */
function Overview({ d, clinical, reload, go }: { d: EncounterDetail; clinical: boolean; reload: Reload; go: (t: string) => void }) {
  const open = d.readiness_items.filter((i) => i.status !== "DONE" && i.status !== "NA");
  const p = d.prediction;
  return (
    <div className="grid-2">
      <Section title="Readmission risk" actions={<button className="btn small" onClick={() => go("risk")}>Details</button>}>
        {p ? <RiskBlock d={d} /> : <NoScore d={d} clinical={clinical} reload={reload} />}
      </Section>
      <Section title="Why: top factors" actions={<button className="btn small" onClick={() => go("xai")}>Full explanation</button>}>
        {d.explanation ? <DriverList drivers={[...d.explanation.increases.slice(0, 3), ...d.explanation.decreases.slice(0, 2)]} />
          : <p className="muted">Score unavailable, so there is no explanation yet.</p>}
      </Section>
      <Section title={`Discharge readiness gaps (${open.length})`} actions={<button className="btn small" onClick={() => go("review")}>Checklist</button>}>
        <p><StatusChip status={d.readiness} label={d.readiness_label} /> {d.readiness_reason && <span className="muted"> · {d.readiness_reason}</span>}</p>
        {open.length ? <ul>{open.map((i) => <li key={i.item_key}>{i.label}</li>)}</ul> : <p className="success-text">All checklist items complete.</p>}
        <p className="muted">Readiness is a separate clinical decision. The risk score never changes it.</p>
      </Section>
      <Section title="Medication flags">
        {p?.medication_flags?.length ? <ul>{p.medication_flags.map((f) => <li key={f.key}>{f.text}</li>)}</ul> : <p className="muted">No medication-change flags.</p>}
      </Section>
      <Section title="Intervention plan" actions={<button className="btn small" onClick={() => go("plan")}>Open plan</button>}>
        {d.plan ? (
          <>
            <p><StatusChip status={d.plan.status} /> version {d.plan.version}</p>
            <ul>{d.plan.interventions.filter((i) => !["CANCELLED", "REJECTED"].includes(i.status)).map((i) => <li key={i.id}>{i.description} <StatusChip status={i.display_status} label={i.display_label} /></li>)}</ul>
          </>
        ) : <p className="muted">No plan generated yet.</p>}
      </Section>
      {d.escalations.some((e) => e.status !== "RESOLVED") && (
        <Section title="Open escalation">
          {d.escalations.filter((e) => e.status !== "RESOLVED").map((e) => <p key={e.id} className="notice alert">{e.severity}: "{e.reported_concern}" ({e.display_status})</p>)}
          <button className="btn small" onClick={() => go("followups")}>Respond</button>
        </Section>
      )}
    </div>
  );
}

function NoScore({ d, clinical, reload }: { d: EncounterDetail; clinical: boolean; reload: Reload }) {
  const toast = useToast();
  async function score() {
    try {
      await post(`/api/predictions/score/${d.id}`);
      toast("ok", "Risk scored");
      reload();
    } catch (e) {
      toast("error", errorText(e));
    }
  }
  return (
    <div>
      <p className="muted">Not scored yet.</p>
      {clinical && d.status === "ADMITTED" && <button className="btn primary" onClick={score}>Score readmission risk</button>}
    </div>
  );
}

function RiskBlock({ d }: { d: EncounterDetail }) {
  const p = d.prediction!;
  return (
    <>
      <div className="risk-block">
        <div>
          <div className="risk-number">{pct(p.probability)}</div>
          <div className="muted">predicted probability of readmission within 30 days</div>
        </div>
        <div className="risk-meta">
          <RiskBadge band={p.band} />
          <p style={{ margin: "6px 0" }}><strong>{p.times_baseline.toFixed(1)}×</strong> the baseline rate ({pct(p.base_rate)})</p>
          {p.confidence && <p style={{ margin: 0 }}>Confidence: <strong>{p.confidence.level}</strong> · inputs {pct(p.confidence.completeness, 0)} complete</p>}
        </div>
      </div>
      {p.confidence?.review_recommended && <p className="notice warn" style={{ marginTop: 8 }}>Low confidence: clinician review recommended.</p>}
      <p className="muted" style={{ marginTop: 8 }}>
        Model {p.model_version} · {titleCase(p.stage)} · {dateTime(p.timestamp)}. A probability is an estimate, not a statement that readmission will happen.
      </p>
    </>
  );
}

/* ------------------------------------------------------------------ simple tabs */
function Demographics({ d }: { d: EncounterDetail }) {
  const g = d.demographics;
  return (
    <Section title="Demographics">
      <dl className="kv">
        <dt>Patient identifier (MRN)</dt><dd>{g.mrn}</dd>
        <dt>Name</dt><dd>{g.full_name} {g.is_synthetic && <Synthetic />}</dd>
        <dt>Sex</dt><dd>{g.sex ?? "—"}</dd>
        <dt>Age band</dt><dd>{g.age_band ?? "—"}</dd>
        <dt>Preferred language</dt><dd>{g.preferred_language === "hi" ? "Hindi" : "English"}</dd>
        <dt>Phone</dt><dd>{g.phone ?? "Not recorded"}</dd>
      </dl>
    </Section>
  );
}

function History({ d }: { d: EncounterDetail }) {
  const h = d.medical_history;
  return (
    <div className="grid-2">
      <Section title="Diagnoses">
        <table className="data"><thead><tr><th>ICD-9</th><th>Group</th></tr></thead>
          <tbody>{h.diagnoses.map((x, i) => <tr key={i}><td className="mono">{x.code}{i === 0 && " (primary)"}</td><td>{titleCase(x.group)}</td></tr>)}</tbody>
        </table>
        <p className="muted" style={{ marginTop: 8 }}>{h.number_diagnoses ?? "—"} diagnoses recorded in total.</p>
      </Section>
      <Section title="Medications">
        <p>{h.num_medications ?? "—"} medications this stay · change recorded: <strong>{h.medication_change === "Ch" ? "yes" : "no"}</strong> · diabetes medication: <strong>{h.diabetes_medication ?? "—"}</strong></p>
        {h.medications.length ? (
          <table className="data"><thead><tr><th>Diabetes medicine</th><th>Dose during stay</th></tr></thead>
            <tbody>{h.medications.map((m) => <tr key={m.name}><td>{m.name}</td><td>{m.status}</td></tr>)}</tbody>
          </table>
        ) : <p className="muted">No diabetes medicines recorded.</p>}
      </Section>
      <Section title="Previous visits (prior year)">
        <dl className="kv">
          <dt>Inpatient stays</dt><dd>{h.prior_year_visits.inpatient ?? "—"}</dd>
          <dt>Emergency visits</dt><dd>{h.prior_year_visits.emergency ?? "—"}</dd>
          <dt>Outpatient visits</dt><dd>{h.prior_year_visits.outpatient ?? "—"}</dd>
        </dl>
      </Section>
      <Section title="Tests this stay">
        <dl className="kv">
          <dt>HbA1c</dt><dd>{h.labs.hba1c}</dd>
          <dt>Serum glucose</dt><dd>{h.labs.glucose_serum}</dd>
          <dt>Lab procedures</dt><dd>{h.labs.lab_procedures ?? "—"}</dd>
          <dt>Procedures</dt><dd>{h.labs.procedures ?? "—"}</dd>
        </dl>
        <p className="muted" style={{ marginTop: 8 }}>{h.source}</p>
      </Section>
    </div>
  );
}

function Encounters({ d }: { d: EncounterDetail }) {
  return (
    <Section title="Hospital admissions">
      <table className="data">
        <thead><tr><th>Encounter</th><th>Department</th><th>Status</th><th>Admitted</th><th>Discharged</th></tr></thead>
        <tbody>{d.encounters.map((e) => (
          <tr key={e.id}><td>{e.current ? <strong>{e.encounter_code} (this record)</strong> : <Link to={`/patients/${e.id}`}>{e.encounter_code}</Link>}</td>
            <td>{e.department}</td><td><StatusChip status={e.status} /></td><td>{date(e.admitted_at)}</td><td>{date(e.discharged_at)}</td></tr>
        ))}</tbody>
      </table>
    </Section>
  );
}

function Risk({ d, clinical, reload }: { d: EncounterDetail; clinical: boolean; reload: Reload }) {
  const toast = useToast();
  const p = d.prediction;
  async function rescore() {
    try {
      await post(`/api/predictions/score/${d.id}`);
      toast("ok", "Risk re-scored with current data");
      reload();
    } catch (e) {
      toast("error", errorText(e));
    }
  }
  return (
    <div className="grid-2">
      <Section title="Readmission risk assessment" actions={clinical && d.status === "ADMITTED" && p ? <button className="btn small" onClick={rescore}>Re-score</button> : undefined}>
        {p ? <RiskBlock d={d} /> : <NoScore d={d} clinical={clinical} reload={reload} />}
        {p && (
          <dl className="kv" style={{ marginTop: 12 }}>
            <dt>Patient</dt><dd>{d.patient.mrn}</dd>
            <dt>Encounter</dt><dd>{d.encounter_code}</dd>
            <dt>Model version</dt><dd>{p.model_version}</dd>
            <dt>Prediction stage</dt><dd>{titleCase(p.stage)}</dd>
            <dt>Prediction time</dt><dd>{dateTime(p.timestamp)}</dd>
          </dl>
        )}
      </Section>
      <Section title="How bands work here">
        <p>Bands are set by capacity, not fixed probabilities: <strong>High</strong> is the top 10% of predicted risk, <strong>Medium</strong> the next 20%. Leadership can change this in the threshold tuner.</p>
        <p className="muted">The PRD's example cutoffs (70% / 40%) would flag almost nobody: this model's highest score on test data is about 47% against a 12% baseline. Prototype bands, not clinically validated.</p>
        {d.prediction_history.length > 1 && (
          <>
            <h3>Score history</h3>
            <table className="data"><thead><tr><th>Time</th><th>Stage</th><th className="num">Probability</th><th>Band</th></tr></thead>
              <tbody>{d.prediction_history.map((h) => <tr key={h.prediction_id}><td>{dateTime(h.timestamp)}</td><td>{titleCase(h.stage)}</td><td className="num">{pct(h.probability)}</td><td><RiskBadge band={h.band} /></td></tr>)}</tbody>
            </table>
          </>
        )}
      </Section>
    </div>
  );
}

function DriverList({ drivers }: { drivers: Driver[] }) {
  const max = Math.max(0.0001, ...drivers.map((x) => Math.abs(x.contribution)));
  return (
    <ul className="drivers">
      {drivers.map((x) => (
        <li key={x.feature}>
          <span className="driver-text">
            <span aria-hidden="true">{x.contribution > 0 ? "▲ " : "▼ "}</span>{x.sentence}
          </span>
          <span style={{ display: "flex" }} title={`${x.contribution > 0 ? "+" : ""}${(x.contribution * 100).toFixed(2)} points`}>
            <span className={`driver-bar ${x.contribution > 0 ? "up" : "down"}`} style={{ width: `${(Math.abs(x.contribution) / max) * 100}%` }} />
          </span>
        </li>
      ))}
    </ul>
  );
}

function Xai({ d }: { d: EncounterDetail }) {
  const x = d.explanation;
  if (!x) return <Empty title="No explanation yet">Score the patient first.</Empty>;
  const up = x.increases.slice(0, 2).map((i) => i.label.toLowerCase());
  return (
    <>
      <p className="label-offline">{x.label}. {x.scope_note}</p>
      <div className="grid-2" style={{ marginTop: 12 }}>
        <Section title="Factors raising the predicted risk">
          {x.increases.length ? <DriverList drivers={x.increases} /> : <p className="muted">None.</p>}
        </Section>
        <Section title="Factors lowering the predicted risk">
          {x.decreases.length ? <DriverList drivers={x.decreases} /> : <p className="muted">None.</p>}
        </Section>
      </div>
      <Section title="Plain-language explanation">
        <p>
          For this patient, the model's estimate is pushed up mainly by {up.join(" and ") || "no single factor"}
          {x.decreases[0] && <>, and pulled down by {x.decreases[0].label.toLowerCase()}</>}. These are the factors this model weighs for this patient's own record;
          they describe the model's behaviour, not a medical cause, and are not the same for every patient.
        </p>
      </Section>
    </>
  );
}

/* ------------------------------------------------------------------ plan */
function PlanTab({ d, clinical, reload }: { d: EncounterDetail; clinical: boolean; reload: Reload }) {
  const toast = useToast();
  const [rejecting, setRejecting] = useState(false);
  const [modifying, setModifying] = useState(false);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const plan = d.plan;

  async function act(fn: () => Promise<unknown>, msg: string) {
    setBusy(true);
    try {
      await fn();
      toast("ok", msg);
      reload();
    } catch (e) {
      toast("error", errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const canGenerate = clinical && d.status === "ADMITTED";
  const pending = plan?.status === "PENDING";
  return (
    <>
      <Section title={plan ? `Plan version ${plan.version}` : "Intervention plan"} actions={canGenerate && (
        <button className="btn small" disabled={busy} onClick={() => act(() => post(`/api/recommendations/${d.id}/generate`), "New plan generated from the latest score")}>
          {plan ? "Regenerate plan" : "Generate plan"}</button>)}>
        {!plan ? <Empty title="No plan yet">{canGenerate ? "Generate a plan to see proposed interventions." : "A clinician has not generated a plan."}</Empty> : (
          <>
            <p className="row"><StatusChip status={plan.status} />
              {plan.clinician && <span className="muted">{plan.status === "REJECTED" ? "Rejected" : "Reviewed"} by {plan.clinician}{plan.approved_at ? ` · ${dateTime(plan.approved_at)}` : ""}</span>}
            </p>
            {plan.clinician_comments && <p className="notice">Clinician comment: {plan.clinician_comments}</p>}
            <PlanActivities plan={plan} />
            {pending && clinical && (
              <div className="stack" style={{ marginTop: 12 }}>
                <Field label="Clinical comment (optional)"><textarea value={comment} onChange={(e) => setComment(e.target.value)} /></Field>
                <div className="row">
                  <button className="btn primary" disabled={busy} onClick={() => act(() => post(`/api/clinical-reviews/${plan.id}/approve`, { comment: comment || null }), "Plan approved")}>Approve plan</button>
                  <button className="btn" disabled={busy} onClick={() => setModifying(true)}>Modify plan</button>
                  <button className="btn danger" disabled={busy} onClick={() => setRejecting(true)}>Reject plan</button>
                </div>
                <p className="muted">Approved activities are activated for coordinators only after the patient is marked fit and discharged.</p>
              </div>
            )}
          </>
        )}
      </Section>
      {plan && <RejectDialog open={rejecting} onClose={() => setRejecting(false)} plan={plan} onDone={reload} />}
      {plan && <ModifyDialog open={modifying} onClose={() => setModifying(false)} plan={plan} onDone={reload} />}
    </>
  );
}

function PlanActivities({ plan }: { plan: Plan }) {
  const visible = plan.interventions.filter((i) => i.status !== "CANCELLED" || plan.status !== "MODIFIED");
  return (
    <div>
      {visible.map((i) => (
        <div key={i.id} className={`activity ${i.overdue ? "overdue" : ""}`}>
          <div className="activity-head">
            <span className="activity-title">{i.description}</span>
            <StatusChip status={i.display_status} label={i.display_label} />
            <span className="spacer" />
            <span className="muted">{i.due_at ? `Due ${dateTime(i.due_at)}` : `Due ${i.due_offset_days} day(s) after discharge`}</span>
          </div>
          {i.rationale && <p className="muted" style={{ marginTop: 4 }}>Why: {i.rationale}</p>}
          {i.assigned_coordinator && <p className="muted">Assigned to {i.assigned_coordinator}</p>}
        </div>
      ))}
    </div>
  );
}

function RejectDialog({ open, onClose, plan, onDone }: { open: boolean; onClose: () => void; plan: Plan; onDone: Reload }) {
  const [reason, setReason] = useState("");
  const [comment, setComment] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const toast = useToast();
  async function submit() {
    try {
      await post(`/api/clinical-reviews/${plan.id}/reject`, { reason_code: reason, comment: comment || null });
      toast("ok", "Plan rejected");
      onClose();
      onDone();
    } catch (e) {
      setErr(errorText(e));
    }
  }
  return (
    <Dialog title="Reject plan" open={open} onClose={onClose}
            footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn danger" disabled={!reason} onClick={submit}>Reject plan</button></>}>
      <Field label="Reason (required)">
        <select value={reason} onChange={(e) => setReason(e.target.value)}>
          <option value="">Choose…</option>
          {Object.entries(REASONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </Field>
      <Field label="Comment" hint={reason === "other" ? "Required when the reason is 'Other'" : undefined}><textarea value={comment} onChange={(e) => setComment(e.target.value)} /></Field>
      <p className="muted">Reasons are used for learning in aggregate, never to rank clinicians.</p>
      {err && <p className="error-text" role="alert">{err}</p>}
    </Dialog>
  );
}

interface EditRow { id?: number; description: string; due_offset_days: number }

function ModifyDialog({ open, onClose, plan, onDone }: { open: boolean; onClose: () => void; plan: Plan; onDone: Reload }) {
  const initial = plan.interventions.filter((i) => i.status === "AWAITING_APPROVAL").map((i) => ({ id: i.id, description: i.description, due_offset_days: i.due_offset_days }));
  const [rows, setRows] = useState<EditRow[]>(initial);
  const [comment, setComment] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const toast = useToast();
  async function submit() {
    try {
      await put(`/api/clinical-reviews/${plan.id}/modify`, { actions: rows.map((r) => ({ ...r, intervention_type: r.id ? undefined : "custom" })), comment: comment || null });
      toast("ok", "Plan modified and approved");
      onClose();
      onDone();
    } catch (e) {
      setErr(errorText(e));
    }
  }
  const set = (i: number, patch: Partial<EditRow>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <Dialog title="Modify and approve plan" open={open} onClose={onClose}
            footer={<><button className="btn" onClick={onClose}>Cancel</button>
              <button className="btn primary" disabled={!rows.length || rows.some((r) => !r.description.trim())} onClick={submit}>Save and approve</button></>}>
      <p className="muted">Edit, remove or add activities. The before/after difference is recorded in the audit log.</p>
      {rows.map((r, i) => (
        <div key={i} className="row" style={{ marginBottom: 8, alignItems: "end" }}>
          <Field label={`Activity ${i + 1}`}><input value={r.description} onChange={(e) => set(i, { description: e.target.value })} style={{ minWidth: 260 }} /></Field>
          <Field label="Due (days after discharge)"><input type="number" min={0} max={60} value={r.due_offset_days} onChange={(e) => set(i, { due_offset_days: Number(e.target.value) })} style={{ width: 90 }} /></Field>
          <button className="btn small danger" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label={`Remove activity ${i + 1}`}>Remove</button>
        </div>
      ))}
      <button className="btn small" onClick={() => setRows([...rows, { description: "", due_offset_days: 3 }])}>+ Add activity</button>
      <Field label="Comment"><textarea value={comment} onChange={(e) => setComment(e.target.value)} /></Field>
      {err && <p className="error-text" role="alert">{err}</p>}
    </Dialog>
  );
}

/* ------------------------------------------------------------------ clinical review + readiness */
function Review({ d, clinical, reload }: { d: EncounterDetail; clinical: boolean; reload: Reload }) {
  const { user } = useAuth();
  const toast = useToast();
  const [readiness, setReadiness] = useState(d.readiness);
  const [reason, setReason] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [confirmDischarge, setConfirmDischarge] = useState(false);
  const admitted = d.status === "ADMITTED";
  const needsReason = readiness === "NOT_FIT_FOR_DISCHARGE" || readiness === "DISCHARGE_POSTPONED";

  async function saveReadiness() {
    setErr(null);
    try {
      await put(`/api/encounters/${d.id}/discharge-readiness`, { readiness, reason: reason || null });
      toast("ok", `Readiness set: ${READINESS[readiness]}`);
      setReason("");
      reload();
    } catch (e) {
      setErr(errorText(e));
    }
  }
  async function setItem(key: string, status: string) {
    try {
      await put(`/api/readiness/${d.id}/${key}`, { status });
      reload();
    } catch (e) {
      toast("error", errorText(e));
    }
  }
  async function discharge() {
    try {
      await post(`/api/encounters/${d.id}/discharge`);
      toast("ok", "Patient discharged; approved activities sent to coordinators");
      setConfirmDischarge(false);
      reload();
    } catch (e) {
      toast("error", errorText(e));
      setConfirmDischarge(false);
    }
  }
  const canTick = (owner: string) => admitted && (user?.role === "admin" || user?.role === owner || (user?.role === "clinician"));

  return (
    <div className="grid-2">
      <Section title="Discharge readiness">
        <p><StatusChip status={d.readiness} label={d.readiness_label} /> {d.readiness_reason && <span className="muted">· {d.readiness_reason}</span>}</p>
        {clinical && admitted ? (
          <>
            <fieldset style={{ border: "none", padding: 0, margin: "8px 0" }}>
              <legend className="sr-only">Readiness</legend>
              {Object.entries(READINESS).map(([k, v]) => (
                <label key={k} className="check"><input type="radio" name="readiness" value={k} checked={readiness === k} onChange={() => setReadiness(k)} /> {v}</label>
              ))}
            </fieldset>
            <Field label={needsReason ? "Reason (required)" : "Reason (required if checklist items are still open)"}>
              <textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Requires continued inpatient observation." />
            </Field>
            {err && <p className="error-text" role="alert">{err}</p>}
            <div className="row">
              <button className="btn primary" onClick={saveReadiness} disabled={needsReason && !reason.trim()}>Save readiness</button>
              {d.readiness === "FIT_FOR_DISCHARGE" && <button className="btn" onClick={() => setConfirmDischarge(true)}>Discharge patient</button>}
            </div>
            <p className="muted" style={{ marginTop: 8 }}>Patients marked not fit or postponed stay in the inpatient workflow: no coordinator follow-up is activated. You can reassess at any time.</p>
          </>
        ) : !admitted ? <p className="muted">Discharged {dateTime(d.discharged_at)}.</p> : <p className="muted">Only clinicians set discharge readiness.</p>}
      </Section>

      <Section title="Discharge checklist">
        <ul className="checklist">
          {d.readiness_items.map((i) => (
            <li key={i.item_key}>
              <StatusChip status={i.status} label={i.status === "DONE" ? "Done" : i.status === "NA" ? "N/A" : "Open"} />
              <span className="grow">{i.label}<span className="cell-sub">Owner: {i.owner_role}</span></span>
              {canTick(i.owner_role) && (
                <span className="item-actions">
                  {i.status === "DONE" || i.status === "NA"
                    ? <button className="btn small ghost" onClick={() => setItem(i.item_key, "NOT_STARTED")}>Undo</button>
                    : <><button className="btn small" onClick={() => setItem(i.item_key, "DONE")}>Mark done</button>
                      <button className="btn small ghost" onClick={() => setItem(i.item_key, "NA")}>N/A</button></>}
                </span>
              )}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Review history">
        {d.reviews.length ? (
          <ul className="timeline">
            {d.reviews.map((r) => (
              <li key={r.id}><StatusChip status={r.status} /> by {r.reviewer} · {dateTime(r.decided_at)}
                {r.reason_code && <div className="muted">Reason: {REASONS[r.reason_code] ?? r.reason_code}</div>}
                {r.comment && <div className="muted">"{r.comment}"</div>}</li>
            ))}
          </ul>
        ) : <p className="muted">No review decisions yet.</p>}
        {d.plan_history.length > 1 && <p className="muted">{d.plan_history.length} plan versions; the latest is shown in the Intervention plan tab.</p>}
      </Section>

      <Dialog title="Discharge patient?" open={confirmDischarge} onClose={() => setConfirmDischarge(false)}
              footer={<><button className="btn" onClick={() => setConfirmDischarge(false)}>Cancel</button><button className="btn primary" onClick={discharge}>Discharge</button></>}>
        <p>This marks {d.patient.full_name} as discharged now. {d.plan && ["APPROVED", "MODIFIED"].includes(d.plan.status)
          ? "Approved activities will be assigned to a coordinator with due dates." : "There is no approved plan, so no follow-up activities will be created."}</p>
      </Dialog>
    </div>
  );
}

/* ------------------------------------------------------------------ follow-ups + outcome */
function FollowUps({ d, clinical, reload }: { d: EncounterDetail; clinical: boolean; reload: Reload }) {
  const toast = useToast();
  const [outcome, setOutcome] = useState(d.outcome?.status ?? "UNKNOWN");
  async function saveOutcome() {
    try {
      await post(`/api/outcomes/${d.id}`, { status: outcome });
      toast("ok", "Outcome recorded");
      reload();
    } catch (e) {
      toast("error", errorText(e));
    }
  }
  if (d.status !== "DISCHARGED") return <Empty title="Not discharged yet">Follow-up activity starts after discharge.</Empty>;
  return (
    <>
      {d.escalations.map((e) => <EscalationCard key={e.id} e={e} canAct={clinical} onChange={reload} />)}
      <div className="grid-2">
        <Section title="Post-discharge activities">
          {d.plan ? <PlanActivities plan={d.plan} /> : <p className="muted">No approved plan.</p>}
        </Section>
        <Section title="Follow-up calls">
          {d.follow_ups.length ? (
            <ul className="timeline">
              {d.follow_ups.map((f) => (
                <li key={f.id}>
                  <strong>Attempt {f.attempt_number}</strong> · {dateTime(f.call_at)} · {f.contact_successful ? "Contact successful" : "No contact"} · {f.recorded_by}
                  {f.patient_feedback && <div>"{f.patient_feedback}"</div>}
                  {f.symptoms.length > 0 && <div className="muted">Symptoms: {f.symptoms.join(", ")}</div>}
                  {f.next_action && <div className="muted">Next: {f.next_action}{f.next_follow_up_at ? ` · ${dateTime(f.next_follow_up_at)}` : ""}</div>}
                  {f.escalation_id && <div className="overdue-flag">Escalated to clinical team</div>}
                </li>
              ))}
            </ul>
          ) : <p className="muted">No calls recorded yet.</p>}
        </Section>
        <Section title="Verified 30-day outcome">
          <p>Current: <strong>{OUTCOMES[d.outcome?.status ?? "UNKNOWN"]}</strong>
            {d.outcome?.verified_by && <span className="muted"> · verified by {d.outcome.verified_by}, {date(d.outcome.verified_at)}</span>}</p>
          {d.outcome?.is_simulated && <p className="muted">Synthetic record: outcome is simulated from historical data.</p>}
          {clinical && (
            <div className="row">
              <select value={outcome} onChange={(e) => setOutcome(e.target.value)} aria-label="Outcome">
                {Object.entries(OUTCOMES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
              <button className="btn" onClick={saveOutcome}>Record outcome</button>
            </div>
          )}
          <p className="muted" style={{ marginTop: 8 }}>Readmission rates use verified outcomes only; predictions are never counted as readmissions.</p>
        </Section>
      </div>
    </>
  );
}

function Summary({ d }: { d: EncounterDetail }) {
  const s = d.discharge_summary;
  return (
    <Section title="Discharge summary for the patient">
      {s.status !== "ready" && <p className="notice warn">Waiting for an approved plan. The follow-up section fills in once the plan is approved.</p>}
      <p className="muted">{s.note}</p>
      <div className="summary-doc">
        <h3>Your stay</h3><p>{s.sections.your_stay}</p>
        <h3>Your medicines</h3><p>{s.sections.your_medicines}</p>
        <h3>What happens next</h3>
        {s.sections.follow_up.length ? <ul>{s.sections.follow_up.map((f) => <li key={f}>{f}</li>)}</ul> : <p className="muted">To be confirmed by your care team.</p>}
        <h3>Get help now if you have</h3>
        <ul>{s.sections.warning_signs.map((w) => <li key={w}>{w}</li>)}</ul>
        <p className="notice alert">{s.sections.emergency}</p>
      </div>
    </Section>
  );
}
