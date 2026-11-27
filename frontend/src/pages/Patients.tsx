import { useRef, useState } from "react";
import { api, errorText, useApi } from "../api";
import { useAuth } from "../auth";
import { EncounterTable } from "../components/tables";
import { ErrorBox, Loading, PageHeader, Section, useToast } from "../components/ui";
import type { Department, EncounterSummary, Paged } from "../types";

interface ImportResult { accepted: number; rejected_count: number; rejected: { row: number; mrn: string; reasons: string[] }[]; scored: boolean }

export function PatientsPage() {
  const { user } = useAuth();
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [band, setBand] = useState("");
  const [dept, setDept] = useState("");
  const [page, setPage] = useState(1);
  const params = new URLSearchParams({ page: String(page), page_size: "25", ...(q && { search: q }), ...(status && { status }), ...(band && { band }), ...(dept && { department_id: dept }) });
  const { data, error, loading, reload } = useApi<Paged<EncounterSummary>>(`/api/encounters?${params}`);
  const depts = useApi<Department[]>("/api/departments");
  const pages = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : 1;

  return (
    <>
      <PageHeader title="Patients" subtitle="Every encounter you can access, highest predicted risk first. Select a row to open the full patient record." />
      {user?.role === "admin" && <ImportCard onDone={reload} />}
      <Section title={data ? `${data.total} encounters` : "Encounters"}>
        <form className="filters" onSubmit={(e) => { e.preventDefault(); setQ(search); setPage(1); }}>
          <label className="field"><span>Search</span>
            <input type="search" placeholder="Name, MRN or encounter" value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
          <label className="field"><span>Status</span>
            <select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
              <option value="">All</option><option value="ADMITTED">Admitted</option><option value="DISCHARGED">Discharged</option>
            </select>
          </label>
          <label className="field"><span>Risk</span>
            <select value={band} onChange={(e) => { setBand(e.target.value); setPage(1); }}>
              <option value="">All</option><option value="HIGH">High</option><option value="MEDIUM">Medium</option><option value="LOW">Low</option>
            </select>
          </label>
          <label className="field"><span>Department</span>
            <select value={dept} onChange={(e) => { setDept(e.target.value); setPage(1); }}>
              <option value="">All</option>
              {depts.data?.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </label>
          <button className="btn" type="submit">Search</button>
        </form>
        {loading && !data ? <Loading /> : error ? <ErrorBox message={error} onRetry={reload} /> : (
          <>
            <EncounterTable rows={data!.items} />
            <div className="row" style={{ marginTop: 12 }}>
              <button className="btn small" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
              <span className="muted">Page {page} of {pages}</span>
              <button className="btn small" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button>
            </div>
          </>
        )}
      </Section>
    </>
  );
}

function ImportCard({ onDone }: { onDone: () => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const toast = useToast();

  async function upload() {
    const f = fileRef.current?.files?.[0];
    if (!f) return;
    setBusy(true);
    setErr(null);
    try {
      const fd = new FormData();
      fd.append("file", f);
      const r = await api<ImportResult>("/api/patients/import?score=true", { method: "POST", body: fd });
      setResult(r);
      toast("ok", `${r.accepted} rows imported`);
      onDone();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section title="Import patients from CSV" actions={<a className="btn small" href="/api/patients/import/template" download>Download template</a>}>
      <p className="muted">Each row creates a patient and an admitted encounter, scored by the model. Rows with problems are rejected with their row number; good rows are still imported. Mark real data <code>is_synthetic=false</code> only if you are authorised to use it.</p>
      <div className="row" style={{ marginTop: 8 }}>
        <input ref={fileRef} type="file" accept=".csv,text/csv" aria-label="CSV file" />
        <button className="btn primary" onClick={upload} disabled={busy}>{busy ? "Importing…" : "Import"}</button>
      </div>
      {err && <p className="error-text" role="alert">{err}</p>}
      {result && (
        <div style={{ marginTop: 12 }}>
          <p><strong>{result.accepted}</strong> accepted · <strong>{result.rejected_count}</strong> rejected</p>
          {result.rejected.length > 0 && (
            <table className="data">
              <thead><tr><th>Row</th><th>MRN</th><th>Reasons</th></tr></thead>
              <tbody>{result.rejected.map((r) => <tr key={r.row}><td>{r.row}</td><td>{r.mrn || "—"}</td><td>{r.reasons.join("; ")}</td></tr>)}</tbody>
            </table>
          )}
        </div>
      )}
    </Section>
  );
}
