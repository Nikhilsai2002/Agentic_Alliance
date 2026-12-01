import { useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, errorText, useApi } from "../api";
import { useAuth } from "../auth";
import { EncounterTable } from "../components/tables";
import { IntakeTable } from "./frontdesk/FrontDeskDashboard";
import { ErrorBox, Loading, PageHeader, Section, useToast } from "../components/ui";
import type { Department, EncounterSummary, Paged } from "../types";

interface ImportResult { accepted: number; rejected_count: number; rejected: { row: number; mrn: string; reasons: string[] }[]; scored: boolean }

const READINESS_OPTIONS: [string, string][] = [
  ["", "All"],
  ["NOT_ASSESSED", "Pending assessment"],
  ["FIT_FOR_DISCHARGE", "Fit for discharge"],
  ["DISCHARGE_POSTPONED,NOT_FIT_FOR_DISCHARGE", "Needs reassessment (postponed or not fit)"],
  ["DISCHARGE_POSTPONED", "Discharge postponed"],
  ["NOT_FIT_FOR_DISCHARGE", "Not fit for discharge"],
];
const PLAN_OPTIONS: [string, string][] = [
  ["", "All"], ["PENDING", "Awaiting review"], ["APPROVED", "Approved"], ["REJECTED", "Rejected"], ["NONE", "No plan yet"],
];
const FILTER_KEYS = ["search", "status", "band", "department_id", "readiness", "plan_status", "unassigned"] as const;

/** Filters live in the URL, so dashboard KPI cards can link straight to a filtered list. */
export function PatientsPage() {
  const { user } = useAuth();
  const fd = user?.role === "front_desk";
  const isAdmin = user?.role === "admin";
  const showDeptFilter = user?.role !== "clinician" && user?.role !== "coordinator";
  const [params, setParams] = useSearchParams();
  const get = (k: string) => params.get(k) ?? "";
  const page = Number(params.get("page") ?? "1") || 1;
  const [search, setSearch] = useState(get("search"));

  function setFilter(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    next.delete("page");
    setParams(next, { replace: true });
  }
  function setPage(n: number) {
    const next = new URLSearchParams(params);
    next.set("page", String(n));
    setParams(next, { replace: true });
  }

  const apiParams = new URLSearchParams({ page: String(page), page_size: "25" });
  FILTER_KEYS.forEach((k) => get(k) && apiParams.set(k, get(k)));
  const { data, error, loading, reload } = useApi<Paged<EncounterSummary>>(`/api/encounters?${apiParams}`);
  const depts = useApi<Department[]>("/api/departments");
  const pages = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : 1;
  const active = FILTER_KEYS.filter((k) => get(k));

  return (
    <>
      <PageHeader
        title="Patients"
        subtitle={
          isAdmin
            ? "Hospital encounter directory with filters. Individual patient clinical records are restricted to care teams."
            : user?.role === "coordinator"
            ? "Patients in your department, most recently assigned first. Select a row to open the full patient record."
            : "Every encounter you can access, highest predicted risk first. Select a row to open the full patient record."
        }
        actions={user?.role === "front_desk" && <Link className="btn primary" to="/admissions/new">+ Admit patient</Link>}
      />
      {user?.role === "front_desk" && <ImportCard onDone={reload} />}
      <Section title={data ? `${data.total} encounters` : "Encounters"}
               actions={active.length > 0 && <button className="btn small" onClick={() => { setSearch(""); setParams({}, { replace: true }); }}>Clear all filters</button>}>
        <form className="filters" data-tour="patient-filters" onSubmit={(e) => { e.preventDefault(); setFilter("search", search.trim()); }}>
          <label className="field"><span>Search</span>
            <input type="search" placeholder="Name, MRN or encounter" value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
          <label className="field"><span>Status</span>
            <select value={get("status")} onChange={(e) => setFilter("status", e.target.value)}>
              <option value="">All</option><option value="ADMITTED">Admitted</option><option value="DISCHARGED">Discharged</option>
            </select>
          </label>
          {fd ? (
            <label className="check" style={{ alignSelf: "center" }}>
              <input type="checkbox" checked={get("unassigned") === "true"} onChange={(e) => setFilter("unassigned", e.target.checked ? "true" : "")} />
              Waiting for a doctor only
            </label>
          ) : (
            <>
              <label className="field"><span>Risk</span>
                <select value={get("band")} onChange={(e) => setFilter("band", e.target.value)}>
                  <option value="">All</option><option value="HIGH">High</option><option value="MEDIUM">Medium</option><option value="LOW">Low</option>
                </select>
              </label>
              <label className="field"><span>Discharge readiness</span>
                <select value={get("readiness")} onChange={(e) => setFilter("readiness", e.target.value)}>
                  {READINESS_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </label>
              <label className="field"><span>Plan</span>
                <select value={get("plan_status")} onChange={(e) => setFilter("plan_status", e.target.value)}>
                  {PLAN_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </label>
            </>
          )}
          {showDeptFilter && (
            <label className="field"><span>Department</span>
              <select value={get("department_id")} onChange={(e) => setFilter("department_id", e.target.value)}>
                <option value="">All</option>
                {depts.data?.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            </label>
          )}
          <button className="btn" type="submit">Search</button>
        </form>
        {loading && !data ? <Loading /> : error ? <ErrorBox message={error} onRetry={reload} /> : (
          <>
            {fd ? (
              <IntakeTable rows={data!.items} empty={active.length ? "No patients match these filters." : "No patients yet. Use + Admit patient or import a CSV."} />
            ) : (
              <EncounterTable
                rows={data!.items}
                readOnly={isAdmin}
                empty={active.length ? "No patients match these filters." : user?.role === "clinician"
                  ? "No patients yet. Front Desk admits and assigns patients."
                  : "No patients yet. Front Desk admits patients."}
              />
            )}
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
      const r = await api<ImportResult>("/api/patients/import", { method: "POST", body: fd });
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
    <Section title="Import patients from CSV" tour="import" actions={<a className="btn small" href="/api/patients/import/template" download>Download template</a>}>
      <p className="muted">Each row registers a patient and opens an admission. Optional columns <code>doctor_username</code>, <code>coordinator_username</code>, <code>ward</code> and <code>bed_number</code> route it straight away. Rows with problems are listed with their row number; good rows are still imported. Risk is scored later, when the doctor evaluates the patient.</p>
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
