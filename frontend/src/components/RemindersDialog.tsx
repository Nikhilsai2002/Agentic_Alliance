/**
 * Care coordinator → WhatsApp follow-up reminders. Preview who will be messaged (only the
 * coordinator's own patients in their department), untick anyone, then send. The server
 * re-checks every patient (consent, phone, readmission, already reminded today).
 */
import { CheckCircle2, MessageCircle, Send, ShieldAlert } from "lucide-react";
import { Fragment, useEffect, useState } from "react";
import { api, errorText, post } from "../api";
import { Modal, RiskBadge } from "./ds";

interface Row {
  encounter_id: number;
  patient: string;
  mrn: string;
  department: string;
  risk_band: string | null;
  risk_pct: number | null;
  next_item: string;
  language: string;
  phone: string | null;
  message: string;
  reason: string | null;
}
interface Preview {
  channel: string;
  channel_label: string;
  channel_ready: boolean;
  channel_problem: string | null;
  scope: string;
  eligible: Row[];
  skipped: Row[];
  limits: { batch_max: number; daily_max: number };
}
interface Result {
  sent: { encounter_id: number; patient: string; mrn: string }[];
  failed: { encounter_id: number; patient: string; reason: string }[];
  skipped: { encounter_id: number; reason: string }[];
  links: { encounter_id: number; patient: string; url: string }[];
  channel: string;
}

export function RemindersDialog({ open, onClose, onSent }: { open: boolean; onClose: () => void; onSent?: () => void }) {
  const [band, setBand] = useState("");
  const [data, setData] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [showMsg, setShowMsg] = useState<number | null>(null);

  useEffect(() => {
    if (!open) return;
    setResult(null);
    setError(null);
    setData(null);
    api<Preview>(`/api/reminders/preview${band ? `?band=${band}` : ""}`)
      .then((d) => {
        setData(d);
        setPicked(new Set(d.eligible.slice(0, d.limits.batch_max).map((r) => r.encounter_id)));
      })
      .catch((e) => setError(errorText(e)));
  }, [open, band]);

  async function send() {
    setBusy(true);
    setError(null);
    try {
      const r = await post<Result>("/api/reminders/send", { encounter_ids: [...picked] });
      setResult(r);
      onSent?.();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const toggle = (id: number) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const footer = result ? (
    <button type="button" className="btn primary" onClick={onClose}>Done</button>
  ) : (
    <>
      <button type="button" className="btn" onClick={onClose}>Cancel</button>
      <button type="button" className="btn primary inline-flex items-center gap-1.5" onClick={send}
              disabled={busy || !picked.size || !data?.channel_ready}>
        <Send className="w-4 h-4" /> {busy ? "Sending…" : `Send ${picked.size} reminder${picked.size === 1 ? "" : "s"}`}
      </button>
    </>
  );

  return (
    <Modal title="Send WhatsApp follow-up reminders" open={open} onClose={onClose} footer={footer} maxWidth="max-w-3xl">
      {error && <div className="notice error mb-3">{error}</div>}
      {!data && !error && <p className="muted">Loading your patients…</p>}

      {data && !result && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-[var(--role-accent-soft)] text-role font-semibold">
              <MessageCircle className="w-3.5 h-3.5" /> {data.channel_label}
            </span>
            <span className="px-2 py-1 rounded-full bg-surface-2 text-ink-2 font-semibold">Your patients · {data.scope}</span>
            <label className="ml-auto inline-flex items-center gap-1.5 text-ink-2">
              Risk
              <select value={band} onChange={(e) => setBand(e.target.value)} className="!py-1 text-xs">
                <option value="">All bands</option><option value="HIGH">High only</option>
                <option value="MEDIUM">Medium only</option><option value="LOW">Low only</option>
              </select>
            </label>
          </div>
          {!data.channel_ready && <div className="notice error">{data.channel_problem}</div>}
          <p className="text-xs text-ink-2 m-0">
            Discharged in the last 30 days, assigned to you, with WhatsApp consent. Messages name no diagnosis or medicine and
            include the emergency number. Nothing is sent until you press Send.
          </p>

          {data.eligible.length === 0 ? (
            <div className="empty"><strong>No patient can get a reminder right now.</strong></div>
          ) : (
            <table className="data">
              <thead><tr>
                <th><input type="checkbox" aria-label="Select all" checked={picked.size === data.eligible.length}
                           onChange={(e) => setPicked(new Set(e.target.checked ? data.eligible.map((r) => r.encounter_id) : []))} /></th>
                <th>Patient</th><th>Risk</th><th>Reminder about</th><th>To</th><th />
              </tr></thead>
              <tbody>
                {data.eligible.map((r) => (
                  <Fragment key={r.encounter_id}>
                    <tr>
                      <td><input type="checkbox" checked={picked.has(r.encounter_id)} onChange={() => toggle(r.encounter_id)}
                                 aria-label={`Send to ${r.patient}`} /></td>
                      <td><strong>{r.patient}</strong><span className="cell-sub">{r.mrn} · {r.department}</span></td>
                      <td>{r.risk_band ? <RiskBadge band={r.risk_band as "HIGH" | "MEDIUM" | "LOW"} probability={r.risk_pct != null ? r.risk_pct / 100 : undefined} /> : <span className="muted">Awaiting evaluation</span>}</td>
                      <td className="text-xs">{r.next_item}</td>
                      <td className="text-xs whitespace-nowrap">{r.phone} · {r.language.toUpperCase()}</td>
                      <td><button type="button" className="btn small" onClick={() => setShowMsg(showMsg === r.encounter_id ? null : r.encounter_id)}>
                        {showMsg === r.encounter_id ? "Hide" : "Message"}</button></td>
                    </tr>
                    {showMsg === r.encounter_id && (
                      <tr><td /><td colSpan={5}>
                        <div className="rounded-xl bg-surface-2 border border-[color:var(--line)] p-2.5 text-xs whitespace-pre-wrap">{r.message}</div>
                      </td></tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          )}

          {data.skipped.length > 0 && (
            <details>
              <summary className="text-xs font-semibold text-ink-2 cursor-pointer inline-flex items-center gap-1">
                <ShieldAlert className="w-3.5 h-3.5" /> {data.skipped.length} of your patients will not be messaged
              </summary>
              <ul className="text-xs mt-2 space-y-1">
                {data.skipped.map((r) => <li key={r.encounter_id}><strong>{r.patient}</strong> ({r.mrn}): {r.reason}</li>)}
              </ul>
            </details>
          )}
        </div>
      )}

      {result && (
        <div className="space-y-3 text-sm">
          <div className="flex items-center gap-2 font-semibold text-ink">
            <CheckCircle2 className="w-5 h-5 text-[#12B76A]" />
            {result.links.length ? `Prepared ${result.sent.length} WhatsApp links` : `Sent ${result.sent.length} reminders`}
          </div>
          {result.links.length > 0 && (
            <ul className="space-y-1">{result.links.map((l) => (
              <li key={l.encounter_id}><a href={l.url} target="_blank" rel="noreferrer">Open WhatsApp for {l.patient}</a></li>
            ))}</ul>
          )}
          {result.failed.length > 0 && (
            <div className="notice error">Failed: {result.failed.map((f) => `${f.patient} (${f.reason})`).join("; ")}</div>
          )}
          {result.skipped.length > 0 && (
            <p className="muted text-xs">Skipped at send time: {[...new Set(result.skipped.map((s) => s.reason))].join("; ")}</p>
          )}
        </div>
      )}
    </Modal>
  );
}
