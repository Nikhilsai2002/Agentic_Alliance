import { useEffect, useMemo, useState } from "react";
import { errorText, post, useApi } from "../../api";
import { Dialog, Field, RiskBadge, Section, StatusChip, useToast } from "../../components/ui";
import { dateTime, pct } from "../../format";
import type { EncounterDetail, Intervention } from "../../types";
import { DischargeChecklist } from "../../components/checklist";

interface Row { id?: number; keep: boolean; description: string; due_offset_days: number; rationale?: string | null; custom?: boolean }
interface Features { features: Record<string, boolean>; model: string | null }

const STATUS_TEXT: Record<string, string> = {
  AWAITING_EVALUATION: "Not evaluated yet", READY_FOR_REVIEW: "Evaluated: ready for your decision",
  HELD: "Discharge on hold", AWAITING_COORDINATOR: "Discharge approved: with the care coordinator for their checklist and discharge",
  APPROVED: "Discharged", PLAN_DECIDED: "Plan decided",
};

/** Doctor: Evaluate for discharge (ML + governed AI) → review drivers, plan and guide → Approve or Hold. */
export function DoctorWorkspace({ d, reload, canAct }: { d: EncounterDetail; reload: () => void; canAct: boolean }) {
  const toast = useToast();
  const ai = useApi<Features>("/api/ai/features");
  const [busy, setBusy] = useState(false);
  const [lastRun, setLastRun] = useState<{ ai_used: boolean; ai_error: string | null } | null>(null);
  const plan = d.plan;
  const pending = !!plan && plan.status === "PENDING";
  const [rows, setRows] = useState<Row[]>([]);
  const [guide, setGuide] = useState("");
  const [approving, setApproving] = useState(false);
  const [holding, setHolding] = useState(false);
  const [holdKind, setHoldKind] = useState("DISCHARGE_POSTPONED");
  const [reason, setReason] = useState("");
  const [comment, setComment] = useState("");
  const [readinessReason, setReadinessReason] = useState("");

  useEffect(() => {
    if (!plan) return;
    setRows(plan.interventions.filter((i) => !["CANCELLED", "REJECTED"].includes(i.status))
      .map((i: Intervention) => ({ id: i.id, keep: true, description: i.description, due_offset_days: i.due_offset_days, rationale: i.rationale })));
    setGuide(plan.guide_text ?? "");
  }, [plan?.id, plan?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  // The doctor answers only for the doctor's items; the coordinator's come after handover
  const openItems = d.readiness_items.filter((i) => i.owner_role === "clinician" && i.status !== "DONE" && i.status !== "NA");
  const kept = rows.filter((r) => r.keep && r.description.trim());
  const aiOn = ai.data && Object.values(ai.data.features).some(Boolean);
  const drivers = useMemo(() => [...(d.explanation?.increases ?? []).slice(0, 5), ...(d.explanation?.decreases ?? []).slice(0, 2)], [d.explanation]);

  async function evaluate() {
    setBusy(true);
    try {
      const r = await post<{ ai_used: boolean; ai_error: string | null }>(`/api/encounters/${d.id}/evaluate`);
      setLastRun(r);
      toast("ok", r.ai_used ? "Evaluated: risk scored and plan drafted with AI" : "Evaluated: risk scored; plan from rules (AI not used)");
      reload();
    } catch (e) {
      toast("error", errorText(e));
    } finally {
      setBusy(false);
    }
  }
  async function approve() {
    setBusy(true);
    try {
      await post(`/api/encounters/${d.id}/approve-discharge`, {
        actions: kept.map((r) => ({ id: r.id, description: r.description.trim(), due_offset_days: r.due_offset_days, intervention_type: r.id ? undefined : "custom" })),
        guide_text: guide, comment: comment || null, readiness_reason: readinessReason || null,
      });
      toast("ok", `Discharge approved and handed over to ${d.coordinator ?? "the care coordinator"}, who completes their checklist and discharges the patient.`);
      setApproving(false);
      reload();
    } catch (e) {
      toast("error", errorText(e));
    } finally {
      setBusy(false);
    }
  }
  async function hold() {
    setBusy(true);
    try {
      await post(`/api/encounters/${d.id}/hold`, { readiness: holdKind, reason });
      toast("ok", "Discharge held. The patient stays admitted; no follow-up has been started.");
      setHolding(false);
      reload();
    } catch (e) {
      toast("error", errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const setRow = (i: number, patch: Partial<Row>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const p = d.prediction;
  const admitted = d.status === "ADMITTED";

  return (
    <div className="stack">
      <div className={`notice ${d.doctor_status === "HELD" ? "warn" : d.is_readmission ? "alert" : ""}`}>
        <strong>{STATUS_TEXT[d.doctor_status]}</strong>
        {d.is_readmission && <> · <strong>30-day readmission</strong> (high priority)</>}
        {d.readiness_reason && d.doctor_status === "HELD" && <> · Reason: {d.readiness_reason}</>}
        {d.evaluated_at && <span className="muted"> · last evaluated {dateTime(d.evaluated_at)}</span>}
      </div>

      {canAct && admitted && (
        <Section title="Evaluate for discharge" tour="doc-evaluate" actions={
          <button className="btn primary" disabled={busy} onClick={evaluate}>{busy ? "Evaluating…" : d.evaluated_at ? "Re-evaluate" : "Evaluate for discharge"}</button>}>
          <p className="muted">Runs the readmission model and its explanation{aiOn ? `, then drafts the care plan and discharge guide with AI (${ai.data?.model}) using the hospital's guidelines and this patient's reports` : ". AI drafting is off (Admin → AI Governance), so the plan and guide come from fixed rules"}. You review and decide.</p>
          {lastRun?.ai_error && <p className="notice warn">AI was unavailable ({lastRun.ai_error}); rules and the standard template were used instead.</p>}
        </Section>
      )}

      {p && (
        <div className="grid-2">
          <Section title="Readmission risk">
            <div className="risk-block">
              <div><div className="risk-number">{pct(p.probability)}</div><div className="muted">30-day readmission risk</div></div>
              <div className="risk-meta">
                <RiskBadge band={p.band} />
                <p style={{ margin: "6px 0" }}><strong>{p.times_baseline.toFixed(1)}×</strong> baseline ({pct(p.base_rate)})</p>
                {p.confidence && <p style={{ margin: 0 }}>Confidence: <strong>{p.confidence.level}</strong></p>}
              </div>
            </div>
            <p className="muted" style={{ marginTop: 8 }}>Model {p.model_version} · {dateTime(p.timestamp)}. An estimate, not a certainty. Bands are prototype settings.</p>
          </Section>
          <Section title="Top risk drivers">
            <ul className="drivers">
              {drivers.map((x) => (
                <li key={x.feature}>
                  <span className="driver-text"><strong className={x.contribution > 0 ? "overdue-flag" : "success-text"}>
                    {x.contribution > 0 ? "+" : "−"}{Math.abs(x.contribution * 100).toFixed(1)} pts</strong> {x.label} ({x.value})</span>
                  <span style={{ display: "flex" }}><span className={`driver-bar ${x.contribution > 0 ? "up" : "down"}`}
                    style={{ width: `${Math.min(100, Math.abs(x.contribution) / Math.max(...drivers.map((y) => Math.abs(y.contribution)), 0.0001) * 100)}%` }} /></span>
                </li>
              ))}
            </ul>
            <p className="muted">{d.explanation?.label}. Points are change in the model's raw score; they describe the model, not causes.</p>
          </Section>
        </div>
      )}

      {plan && (plan.report_summary || plan.citations.length > 0) && (
        <div className="grid-2">
          {plan.report_summary && (
            <Section title="From the uploaded reports (AI summary)">
              <pre className="report-text" style={{ whiteSpace: "pre-wrap" }}>{plan.report_summary}</pre>
              <p className="muted">AI-written summary of uploaded reports. Check the originals in the Reports tab.</p>
            </Section>
          )}
          {plan.citations.length > 0 && (
            <Section title="Hospital guidance used">
              <ul className="checklist">{plan.citations.map((c) => (
                <li key={c.tag}><span className="badge neutral">{c.tag}</span><span className="grow"><strong>{c.title}</strong> · passage {c.passage}
                  <span className="cell-sub">{c.text.slice(0, 180)}…</span></span></li>
              ))}</ul>
            </Section>
          )}
        </div>
      )}

      {plan && (
        <Section title={pending ? "Care plan (edit before approving)" : `Care plan · ${plan.status.toLowerCase()}`} tour="doc-plan"
                 actions={plan.llm_model ? <span className="badge neutral" title="AI-drafted">AI-drafted · {plan.llm_model}</span> : <span className="badge neutral">Rules-based</span>}>
          {rows.map((r, i) => (
            <div key={r.id ?? `new-${i}`} className={`activity ${r.keep ? "" : "muted"}`}>
              <div className="activity-head">
                {pending && canAct && <input type="checkbox" checked={r.keep} aria-label={`Keep ${r.description}`} onChange={(e) => setRow(i, { keep: e.target.checked })} />}
                {pending && canAct ? (
                  <input className="grow" value={r.description} onChange={(e) => setRow(i, { description: e.target.value })} style={{ flex: 1, minWidth: 200 }} />
                ) : <span className="activity-title">{r.description}</span>}
                <span className="muted">Due</span>
                {pending && canAct ? <input type="number" min={0} max={60} value={r.due_offset_days} style={{ width: 70 }}
                  onChange={(e) => setRow(i, { due_offset_days: Number(e.target.value) })} aria-label="Days after discharge" /> : <span>{r.due_offset_days}</span>}
                <span className="muted">days after discharge</span>
              </div>
              {r.rationale && <p className="muted" style={{ marginTop: 4 }}>Why: {r.rationale}</p>}
            </div>
          ))}
          {pending && canAct && <button className="btn small" onClick={() => setRows([...rows, { keep: true, description: "", due_offset_days: 3, custom: true }])}>+ Add order</button>}
        </Section>
      )}

      {plan && (
        <Section title="Plain-language discharge guide" tour="doc-guide"
                 actions={plan.guide_ai_drafted ? <span className="badge neutral">AI-drafted: review before approving</span> : <span className="badge neutral">Standard template</span>}>
          {pending && canAct ? (
            <textarea value={guide} onChange={(e) => setGuide(e.target.value)} rows={12} style={{ width: "100%" }} aria-label="Discharge guide" />
          ) : <pre className="report-text" style={{ whiteSpace: "pre-wrap" }}>{plan.guide_text}</pre>}
          <p className="muted">Written for the patient in plain English. No medicine names or doses; coordinators can translate the approved version.</p>
        </Section>
      )}

      {(plan || !admitted) && (
        <Section title="Discharge checklist" tour="doc-checklist">
          <DischargeChecklist d={d} reload={reload} />
        </Section>
      )}

      {pending && canAct && admitted && (
        <div className="card row" style={{ position: "sticky", bottom: 0 }}>
          <span className="muted">{kept.length} actions kept{openItems.length ? ` · ${openItems.length} of your checklist items open` : " · your checklist items done"}</span>
          <span className="spacer" />
          <button className="btn danger" onClick={() => setHolding(true)} disabled={busy}>Hold discharge</button>
          <button className="btn primary" onClick={() => setApproving(true)} disabled={busy || !kept.length || !guide.trim()} data-tour="doc-approve">Approve discharge &amp; hand over</button>
        </div>
      )}
      {!pending && plan && <p className="muted">Status: <StatusChip status={plan.status} /> {plan.approved_with_changes != null && (plan.approved_with_changes ? "· approved with changes to the suggested actions" : "· approved as suggested")}</p>}

      <Dialog title="Approve discharge and care plan?" open={approving} onClose={() => setApproving(false)}
              footer={<><button className="btn" onClick={() => setApproving(false)}>Cancel</button>
                <button className="btn primary" disabled={busy || (openItems.length > 0 && !readinessReason.trim())} onClick={approve}>Approve and hand over</button></>}>
        <p>This marks {d.patient.full_name} fit for discharge and locks the plan ({kept.length} actions) and the guide. {d.coordinator ?? "The care coordinator"} is notified,
          completes their checklist items (follow-up booking, transport, caregiver, teach-back, consent, emergency instructions) and then discharges the patient, which starts the follow-up plan.</p>
        {openItems.length > 0 && (
          <Field label={`Reason (${openItems.length} of your checklist items are still open)`}>
            <textarea value={readinessReason} onChange={(e) => setReadinessReason(e.target.value)} placeholder="e.g. Family will arrange transport" />
          </Field>
        )}
        <Field label="Comment (optional)"><textarea value={comment} onChange={(e) => setComment(e.target.value)} /></Field>
      </Dialog>
      <Dialog title="Hold discharge" open={holding} onClose={() => setHolding(false)}
              footer={<><button className="btn" onClick={() => setHolding(false)}>Cancel</button>
                <button className="btn danger" disabled={busy || reason.trim().length < 3} onClick={hold}>Hold discharge</button></>}>
        <fieldset style={{ border: "none", padding: 0 }}>
          <label className="check"><input type="radio" checked={holdKind === "DISCHARGE_POSTPONED"} onChange={() => setHoldKind("DISCHARGE_POSTPONED")} /> Discharge postponed</label>
          <label className="check"><input type="radio" checked={holdKind === "NOT_FIT_FOR_DISCHARGE"} onChange={() => setHoldKind("NOT_FIT_FOR_DISCHARGE")} /> Not fit for discharge</label>
        </fieldset>
        <Field label="Reason (required)"><textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Requires continued inpatient observation" /></Field>
        <p className="muted">The patient stays admitted and no follow-up is started. You can re-evaluate later.</p>
      </Dialog>
    </div>
  );
}
