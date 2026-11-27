import { useRef, useState, type DragEvent } from "react";
import { api, errorText } from "../api";
import { date } from "../format";
import type { Report } from "../types";
import { Dialog, Empty, useToast } from "./ui";

const KINDS: [string, string][] = [["lab", "Lab report"], ["clinical_note", "Clinical note"], ["other", "Other"]];
const kb = (n: number) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** Uploaded lab reports and clinical notes for a patient. Front Desk uploads; doctors read. */
export function ReportsPanel({ patientId, encounterId, reports, canUpload, onChange }: {
  patientId: number; encounterId?: number; reports: Report[]; canUpload: boolean; onChange: () => void;
}) {
  const [kind, setKind] = useState("lab");
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const [viewing, setViewing] = useState<(Report & { text: string }) | null>(null);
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
  async function view(r: Report) {
    try {
      setViewing(await api<Report & { text: string }>(`/api/reports/${r.id}/text`));
    } catch (e) {
      toast("error", errorText(e));
    }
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
      {!reports.length ? <Empty title="No reports uploaded">{canUpload ? "Upload the patient's lab reports or clinical notes." : "Front Desk uploads reports."}</Empty> : (
        <table className="data" style={{ marginTop: 12 }}>
          <thead><tr><th>Report</th><th>Type</th><th>Status</th><th>Uploaded</th><th></th></tr></thead>
          <tbody>{reports.map((r) => (
            <tr key={r.id}>
              <td><span className="cell-strong">{r.filename}</span><span className="cell-sub">{kb(r.size_bytes)} · {r.preview.slice(0, 80)}…</span></td>
              <td>{KINDS.find(([v]) => v === r.kind)?.[1] ?? r.kind}</td>
              <td>{r.indexed ? <span className="chip-status ok">✓ Indexed ({r.passages})</span> : <span className="chip-status warn">Not indexed</span>}</td>
              <td>{date(r.created_at)}<span className="cell-sub">{r.uploaded_by}</span></td>
              <td><div className="row">
                <button className="btn small" onClick={() => view(r)}>Read</button>
                <a className="btn small ghost" href={`/api/reports/${r.id}/file`} target="_blank" rel="noreferrer">Original</a>
              </div></td>
            </tr>
          ))}</tbody>
        </table>
      )}
      <Dialog title={viewing?.filename ?? ""} open={!!viewing} onClose={() => setViewing(null)}>
        <p className="muted">Extracted text ({viewing?.passages} indexed passages). Check the original for tables and images.</p>
        <pre className="report-text">{viewing?.text}</pre>
      </Dialog>
    </div>
  );
}
