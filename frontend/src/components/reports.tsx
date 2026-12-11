import { useEffect, useRef, useState, type DragEvent } from "react";
import { api, errorText, useApi } from "../api";
import { date } from "../format";
import type { Report } from "../types";
import { Modal } from "./ds";
import { Empty, useToast } from "./ui";

const API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/$/, "") ?? "";
type ViewTab = "summary" | "original";
interface AiSummary { bullets: string[]; model: string | null; note: string | null }

/** One pop-up for a report: "Summary" (AI summary when Admin → AI Governance allows it for
 *  this role, plus the extracted text) and "Original" (the uploaded PDF shown in place). */
export function ReportViewer({ report, tab, onTab, onClose }: {
  report: Report | null; tab: ViewTab; onTab: (t: ViewTab) => void; onClose: () => void;
}) {
  const features = useApi<{ features: Record<string, boolean> }>(report ? "/api/ai/features" : null);
  const aiAllowed = !!features.data?.features.report_summary;
  const [text, setText] = useState<string | null>(null);
  const [ai, setAi] = useState<AiSummary | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [fileUrl, setFileUrl] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setText(null); setAi(null); setErr(null);
    if (!report) return;
    api<Report & { text: string }>(`/api/reports/${report.id}/text`)
      .then((r) => setText(r.text ?? "")).catch((e) => setErr(errorText(e)));
  }, [report]);

  useEffect(() => {
    if (!report || !aiAllowed) return;
    setAiBusy(true);
    api<AiSummary>(`/api/reports/${report.id}/summary`, { method: "POST" })
      .then(setAi).catch((e) => setAi({ bullets: [], model: null, note: errorText(e) }))
      .finally(() => setAiBusy(false));
  }, [report, aiAllowed]);

  useEffect(() => {
    if (!report || tab !== "original") return;
    let url: string | null = null;
    let cancelled = false;
    fetch(`${API_BASE}/api/reports/${report.id}/file`, { credentials: "include" })
      .then(async (res) => {
        if (!res.ok) throw new Error(res.status === 403 ? "Not permitted for your role" : `Could not load the file (${res.status})`);
        const blob = await res.blob();
        url = URL.createObjectURL(blob);
        if (!cancelled) setFileUrl(url);
      })
      .catch((e) => !cancelled && setErr(e.message));
    return () => { cancelled = true; if (url) URL.revokeObjectURL(url); setFileUrl(null); };
  }, [report, tab]);

  return (
    <Modal title={report?.filename ?? ""} open={!!report} onClose={onClose} maxWidth="max-w-5xl">
      <div className="chip-row mb-3" role="tablist" aria-label="Report view">
        <button className="chip" role="tab" aria-pressed={tab === "summary"} onClick={() => onTab("summary")}>Summary</button>
        <button className="chip" role="tab" aria-pressed={tab === "original"} onClick={() => onTab("original")}>Original (PDF)</button>
      </div>
      {err && <p className="notice warn">{err}</p>}
      {tab === "summary" ? (
        <div>
          {aiAllowed && (
            <div className="card" style={{ marginBottom: 12 }}>
              <strong>Key findings</strong>
              {aiBusy ? <p className="muted">Summarising…</p> : ai?.bullets.length ? (
                <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>{ai.bullets.map((b, i) => <li key={i}>{b}</li>)}</ul>
              ) : <p className="muted">{ai?.note ?? "No findings to summarise."}</p>}            </div>
          )}
          <p className="muted">Extracted text ({report?.passages} indexed passages). Tables and images are in the original.</p>
          {text === null && !err ? <p className="muted">Loading…</p> : <pre className="report-text">{text}</pre>}
        </div>
      ) : fileUrl ? (
        <iframe title={`Original: ${report?.filename}`} src={fileUrl} style={{ width: "100%", height: "65vh", border: "1px solid var(--line)", borderRadius: 12, background: "#fff" }} />
      ) : !err && <p className="muted">Loading the original…</p>}
    </Modal>
  );
}

const KINDS: [string, string][] = [["lab", "Lab report"], ["clinical_note", "Clinical note"], ["other", "Other"]];
const kb = (n: number) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** Uploaded lab reports and clinical notes for a patient. The care coordinator uploads;
 *  doctors read. */
export function ReportsPanel({ patientId, encounterId, reports, canUpload, onChange }: {
  patientId: number; encounterId?: number; reports: Report[]; canUpload: boolean; onChange: () => void;
}) {
  const [kind, setKind] = useState("lab");
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const [viewing, setViewing] = useState<Report | null>(null);
  const [tab, setTab] = useState<ViewTab>("summary");
  const input = useRef<HTMLInputElement>(null);
  const toast = useToast();

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    setBusy(true);
    for (const file of Array.from(files)) {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("kind", kind);
      if (encounterId) fd.append("encounter_id", String(encounterId));
      try {
        const r = await api<Report>(`/api/patients/${patientId}/reports`, { method: "POST", body: fd });
        toast("ok", `${r.filename} uploaded and indexed (${r.passages} passages)`);
      } catch (e) {
        toast("error", `${file.name}: ${errorText(e)}`);
      }
    }
    setBusy(false);
    if (input.current) input.current.value = "";
    onChange();
  }
  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDrag(false);
    upload(e.dataTransfer.files);
  }
  function view(r: Report, t: ViewTab) {
    setTab(t);
    setViewing(r);
  }

  return (
    <div>
      {canUpload && (
        <div className={`dropzone ${drag ? "drag" : ""}`} onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
             onDragLeave={() => setDrag(false)} onDrop={onDrop} data-tour="fd-upload">
          <p><strong>Drop lab PDFs or clinical notes here</strong> or choose files. PDF, TXT or MD, up to 8 MB. Text is extracted and indexed for the doctor's review.</p>
          <div className="row">
            <select aria-label="Report type" value={kind} onChange={(e) => setKind(e.target.value)}>
              {KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            <input ref={input} type="file" multiple accept=".pdf,.txt,.md,application/pdf,text/plain" aria-label="Choose report files"
                   onChange={(e) => upload(e.target.files)} disabled={busy} />
            {busy && <span className="muted">Uploading and indexing…</span>}
          </div>
        </div>
      )}
      {!reports.length ? <Empty title="No reports yet">Lab reports arrive automatically from the lab system when the patient is admitted.{canUpload ? " You can also upload outside reports or clinical notes." : ""}</Empty> : (
        <table className="data" style={{ marginTop: 12 }}>
          <thead><tr><th>Report</th><th>Type</th><th>Status</th><th>Uploaded</th><th></th></tr></thead>
          <tbody>{reports.map((r) => (
            <tr key={r.id}>
              <td><span className="cell-strong">{r.filename}</span><span className="cell-sub">{kb(r.size_bytes)} · {r.preview.slice(0, 80)}…</span></td>
              <td>{KINDS.find(([v]) => v === r.kind)?.[1] ?? r.kind}</td>
              <td>{r.indexed ? <span className="chip-status ok">✓ Indexed ({r.passages})</span> : <span className="chip-status warn">Not indexed</span>}</td>
              <td>{date(r.created_at)}<span className="cell-sub">{r.uploaded_by}</span></td>
              <td><div className="row">
                <button className="btn small" onClick={() => view(r, "summary")}>Summary</button>
                <button className="btn small ghost" onClick={() => view(r, "original")}>Original</button>
              </div></td>
            </tr>
          ))}</tbody>
        </table>
      )}
      <ReportViewer report={viewing} tab={tab} onTab={setTab} onClose={() => setViewing(null)} />
    </div>
  );
}
