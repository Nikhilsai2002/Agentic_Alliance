import { useState } from "react";
import { createPortal } from "react-dom";
import { Link, useNavigate } from "react-router-dom";
import { errorText, post, useApi } from "../api";
import { useAuth } from "../auth";
import { date } from "../format";
import type { EncounterSummary, ReadmissionLink } from "../types";
import { Modal } from "./ds";
import { Field, useToast } from "./ui";

interface Preview {
  allowed: boolean;
  problem: string | null;
  day_after_discharge: number | null;
  window_days: number;
  discharged_at: string | null;
  department: string;
  doctor: { id: number; full_name: string; same_as_before: boolean } | null;
  coordinator: { id: number; full_name: string } | null;
  bed: string | null;
  closes: { open_activities: number; open_escalations: number };
  routes: Record<string, string>;
}

/** One-click 30-day readmission. The new admission, doctor, coordinator and bed are chosen
 *  automatically, and the previous care plan is closed. */
export function ReadmitDialog({ encounterId, patientName, open, onClose, after = "/patients" }: {
  encounterId: number; patientName: string; open: boolean; onClose: () => void; after?: string;
}) {
  const pv = useApi<Preview>(open ? `/api/encounters/${encounterId}/readmit-preview` : null);
  const [reason, setReason] = useState("");
  const [route, setRoute] = useState("emergency");
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const nav = useNavigate();
  const p = pv.data;

  const [done, setDone] = useState<EncounterSummary | null>(null);

  async function readmit() {
    setBusy(true);
    try {
      const enc = await post<EncounterSummary>(`/api/encounters/${encounterId}/readmit`, { reason: reason.trim(), route });
      setDone(enc); // centred tick animation, then open the new admission
      window.setTimeout(() => {
        toast("ok", `${patientName} readmitted as ${enc.encounter_code}: ${enc.attending ?? "doctor"} and ${enc.coordinator ?? "coordinator"} assigned, ${[enc.ward, enc.bed_number && `Bed ${enc.bed_number}`].filter(Boolean).join(" · ")}`);
        onClose();
        nav(`${after}/${enc.id}`);
      }, 1700);
    } catch (e) {
      toast("error", errorText(e));
      setBusy(false);
    }
  }

  if (done) return <SuccessTick title="Patient readmitted" detail={`${patientName} · ${done.encounter_code}`} />;

  return (
    <Modal title={`Readmit ${patientName}?`} open={open} onClose={onClose}
           footer={<>
             <button className="btn" onClick={onClose}>Cancel</button>
             <button className="btn primary" disabled={busy || !p?.allowed || reason.trim().length < 3} onClick={readmit}>
               {busy ? "Readmitting…" : "Readmit now"}
             </button>
           </>}>
      {!p ? <p className="muted">{pv.error ?? "Checking…"}</p> : !p.allowed ? (
        <p className="notice alert" role="alert">{p.problem}</p>
      ) : (
        <>
          <p className="notice warn">
            <strong>Day {p.day_after_discharge} of {p.window_days}</strong> after discharge ({date(p.discharged_at)}). This is a 30-day readmission.
          </p>
          <p style={{ margin: "10px 0 6px" }}><strong>Done automatically when you confirm</strong></p>
          <dl className="kv">
            <dt>New admission</dt><dd>{p.department}, flagged high priority, with the previous stay's diagnoses and medicines and one more prior inpatient stay</dd>
            <dt>Doctor</dt><dd>{p.doctor?.full_name}{p.doctor && (p.doctor.same_as_before ? " (same doctor as before)" : " (the previous doctor is unavailable)")}</dd>
            <dt>Care coordinator</dt><dd>{p.coordinator?.full_name ?? "Department coordinator"}</dd>
            <dt>Bed</dt><dd>{p.bed}</dd>
            <dt>Previous care plan</dt><dd>Closed: outcome recorded as readmitted within 30 days{p.closes.open_activities ? `, ${p.closes.open_activities} open follow-up activities cancelled` : ""}{p.closes.open_escalations ? `, ${p.closes.open_escalations} open escalation resolved` : ""}; reminders stop</dd>
            <dt>Notified</dt><dd>The doctor, the coordinator and the front desk</dd>
          </dl>
          <p className="muted" style={{ marginTop: 8 }}>The risk score appears again only after the doctor evaluates the new admission.</p>
          <Field label="How the patient arrives">
            <select value={route} onChange={(e) => setRoute(e.target.value)}>
              {Object.entries(p.routes).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </Field>
          <Field label="Reason for readmission">
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3}
                      placeholder="e.g. Breathless at rest and ankle swelling on the day-15 follow-up call" />
          </Field>
        </>
      )}
    </Modal>
  );
}

/** Full-screen confirmation: a green circle pops in and a white tick draws itself. */
export function SuccessTick({ title, detail }: { title: string; detail?: string }) {
  return createPortal(
    <div className="success-tick-overlay" role="status" aria-live="assertive">
      <div className="success-tick-card">
        <svg className="success-tick" viewBox="0 0 120 120" aria-hidden="true">
          <circle className="success-tick-circle" cx="60" cy="60" r="54" />
          <path className="success-tick-check" d="M36 62 L53 79 L85 45" />
        </svg>
        <div className="success-tick-title">{title}</div>
        {detail && <div className="success-tick-detail">{detail}</div>}
      </div>
    </div>,
    document.body,
  );
}

/** "Readmit" button for a discharged stay within 30 days that is not yet readmitted
 *  (the server decides, since the demo Time Machine can move "now"). */
export function ReadmitButton({ e, link, after, small = true }: {
  e: { id: number; patient: { full_name: string } };
  link?: ReadmissionLink; after?: string; small?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { user } = useAuth();
  if (!link?.window.open) return null;
  // The coordinator readmits only after the plan's last two steps (patient education, then
  // appointment confirmation) are completed, i.e. once the patient has agreed.
  const waiting = user?.role === "coordinator" ? link.window.awaiting_patient ?? [] : [];
  const locked = waiting.length > 0;
  return (
    <>
      <button className={`btn danger ${small ? "small" : ""}`} onClick={() => setOpen(true)} disabled={locked}
              title={locked ? `Complete first: ${waiting.join(", then ")}` : `Day ${link.window.day} after discharge`}>
        Readmit patient
      </button>
      {locked && <span className="muted" style={{ fontSize: "0.78rem" }}>Readmit after: {waiting.join(" → ")}</span>}
      {open && <ReadmitDialog encounterId={e.id} patientName={e.patient.full_name} open onClose={() => setOpen(false)} after={after} />}
    </>
  );
}

/** Banner on either side of a readmission. */
export function ReadmissionBanner({ link, base = "/patients" }: { link?: ReadmissionLink; base?: string }) {
  if (!link?.of && !link?.as) return null;
  return (
    <>
      {link.of && (
        <p className="notice alert" role="status">
          <strong>30-day readmission</strong>{link.of.day_after_discharge ? ` on day ${link.of.day_after_discharge} after discharge` : ""} from{" "}
          <Link to={`${base}/${link.of.id}`}>{link.of.encounter_code}</Link>. Doctor and care coordinator were assigned automatically.
        </p>
      )}
      {link.as && (
        <p className="notice warn" role="status">
          <strong>Readmitted</strong>{link.as.day_after_discharge ? ` on day ${link.as.day_after_discharge} after discharge` : ""} as{" "}
          <Link to={`${base}/${link.as.id}`}>{link.as.encounter_code}</Link>. This care plan is closed; follow-up continues on the new admission.
        </p>
      )}
    </>
  );
}
