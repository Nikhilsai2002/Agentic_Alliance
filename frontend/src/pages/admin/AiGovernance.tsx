import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api, errorText, post, put, useApi } from "../../api";
import { ROLE_LABEL, type Role } from "../../auth";
import { Dialog, Empty, ErrorBox, Field, Loading, PageHeader, Section, StatusChip, Tabs, useToast } from "../../components/ui";
import { date, dateTime, pct } from "../../format";
import { ModelPerformance } from "../leader/ModelPerformance";
import { ThresholdTunerPage } from "../ThresholdTuner";

interface Feature { key: string; label: string; description: string; default_roles: string[] }
interface Gov {
  enabled: boolean; model: string; models: string[];
  features: Record<string, { enabled: boolean; roles: string[] }>;
  catalogue: Feature[]; role_choices: string[];
  provider: { name: string; configured: boolean; key_hint: string | null; base_url: string };
  risk_model: { always_on: boolean; bands: { mode: string; high_cutoff: number; medium_cutoff: number; fixed_alternative: { high_cutoff: number; medium_cutoff: number } } };
  knowledge_base: { documents: number; active: number };
  safeguards: string[];
}

const TABS = [
  { id: "features", label: "Features and access" }, { id: "thresholds", label: "Risk thresholds" },
  { id: "operations", label: "Alerts and estimates" }, { id: "knowledge", label: "Knowledge base" },
  { id: "activity", label: "AI activity log" }, { id: "model", label: "Model performance" },
];

/** Admin: every AI feature, who may use it, thresholds, knowledge base and logs, in one place. */
export function AiGovernancePage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") ?? "features";
  return (
    <>
      <PageHeader title="AI Governance" subtitle="One place to control every AI feature in CareGuard: what is switched on, who may use it, which model runs it, the risk thresholds, the clinical knowledge it may cite, and a log of what it did." />
      <Tabs tabs={TABS} active={tab} onChange={(t) => setParams({ tab: t }, { replace: true })} />
      {tab === "features" && <FeaturesTab />}
      {tab === "thresholds" && <ThresholdsTab />}
      {tab === "operations" && <OperationsTab />}
      {tab === "knowledge" && <KnowledgeTab />}
      {tab === "activity" && <ActivityTab />}
      {tab === "model" && <ModelPerformance />}
    </>
  );
}

function FeaturesTab() {
  const { data, error, loading, reload } = useApi<Gov>("/api/admin/ai-governance");
  const [draft, setDraft] = useState<Gov | null>(null);
  const [test, setTest] = useState<{ ok: boolean; latency_ms: number; error?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  useEffect(() => { if (data) setDraft(structuredClone(data)); }, [data]);
  if (loading && !data) return <Loading />;
  if (error || !data || !draft) return <ErrorBox message={error ?? "Unavailable"} onRetry={reload} />;

  const dirty = JSON.stringify({ e: draft.enabled, m: draft.model, f: draft.features }) !== JSON.stringify({ e: data.enabled, m: data.model, f: data.features });
  async function save() {
    setBusy(true);
    try {
      await put("/api/admin/ai-governance", { enabled: draft!.enabled, model: draft!.model, features: draft!.features });
      toast("ok", "AI Governance saved and recorded in the audit history");
      reload();
    } catch (e) {
      toast("error", errorText(e));
    } finally {
      setBusy(false);
    }
  }
  async function runTest() {
    setTest(null);
    try {
      setTest(await post("/api/admin/ai-governance/test"));
    } catch (e) {
      toast("error", errorText(e));
    }
  }
  const setFeature = (k: string, patch: Partial<{ enabled: boolean; roles: string[] }>) =>
    setDraft({ ...draft, features: { ...draft.features, [k]: { ...draft.features[k], ...patch } } });

  return (
    <div className="stack">
      <div className="grid-2">
        <Section title="AI service" tour="ai-master">
          <label className="check" style={{ fontSize: "1.05rem" }}>
            <input type="checkbox" checked={draft.enabled} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} />
            <strong>Generative AI {draft.enabled ? "on" : "off"}</strong> (master switch)
          </label>
          <dl className="kv" style={{ marginTop: 8 }}>
            <dt>Provider</dt><dd>{data.provider.name} {data.provider.configured ? <StatusChip status="COMPLETED" label="Configured" /> : <StatusChip status="OVERDUE" label="No API key" />}</dd>
            <dt>API key</dt><dd>{data.provider.key_hint ? `set (ends ${data.provider.key_hint})` : "not set (backend .env: LLM_API_KEY)"}</dd>
          </dl>
          <Field label="Model">
            <select value={draft.model} onChange={(e) => setDraft({ ...draft, model: e.target.value })}>
              {data.models.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </Field>
          <div className="row">
            <button className="btn" onClick={runTest} disabled={!data.provider.configured}>Test connection</button>
            {test && (test.ok ? <span className="success-text">✓ Responding ({test.latency_ms} ms)</span> : <span className="error-text">Failed: {test.error}</span>)}
          </div>
        </Section>
        <Section title="Safeguards (always applied)">
          <ul>{data.safeguards.map((s) => <li key={s}>{s}</li>)}</ul>
          <p className="muted">The ML readmission-risk model is the core clinical tool and always runs when a doctor evaluates; its thresholds are on the Risk thresholds tab.</p>
        </Section>
      </div>
      <Section title="Features and who may use them" tour="ai-features">
        <table className="data">
          <thead><tr><th>Feature</th><th>On</th><th>Allowed roles</th></tr></thead>
          <tbody>{data.catalogue.map((f) => {
            const cur = draft.features[f.key];
            return (
              <tr key={f.key}>
                <td><span className="cell-strong">{f.label}</span><span className="cell-sub">{f.description}</span></td>
                <td><input type="checkbox" aria-label={`${f.label} on`} checked={cur.enabled} disabled={!draft.enabled} onChange={(e) => setFeature(f.key, { enabled: e.target.checked })} /></td>
                <td><div className="chip-row">{data.role_choices.map((r) => (
                  <button key={r} type="button" className="chip" aria-pressed={cur.roles.includes(r)} disabled={!draft.enabled || !cur.enabled}
                          onClick={() => setFeature(f.key, { roles: cur.roles.includes(r) ? cur.roles.filter((x) => x !== r) : [...cur.roles, r] })}>
                    {ROLE_LABEL[r as Role] ?? r}
                  </button>))}</div></td>
              </tr>
            );
          })}</tbody>
        </table>
        <div className="row" style={{ marginTop: 12 }}>
          <button className="btn primary" disabled={!dirty || busy} onClick={save}>Save changes</button>
          {dirty && <button className="btn ghost" onClick={() => setDraft(structuredClone(data))}>Discard</button>}
          <span className="muted">Changes apply immediately to everyone and are enforced by the server.</span>
        </div>
      </Section>
    </div>
  );
}

function ThresholdsTab() {
  const gov = useApi<Gov>("/api/admin/ai-governance");
  const [mode, setMode] = useState<string | null>(null);
  const [high, setHigh] = useState("0.70");
  const [medium, setMedium] = useState("0.40");
  const [preview, setPreview] = useState<{ max_probability: number; high: { flagged_per_100: number; recall: number | null }; medium_or_higher: { flagged_per_100: number } } | null>(null);
  const toast = useToast();
  useEffect(() => {
    if (!gov.data) return;
    const b = gov.data.risk_model.bands;
    setMode(b.mode);
    setHigh(String(b.fixed_alternative.high_cutoff));
    setMedium(String(b.fixed_alternative.medium_cutoff));
  }, [gov.data]);
  useEffect(() => {
    const h = Number(high), m = Number(medium);
    if (!(h > 0 && h < 1 && m > 0 && m < h)) return;
    api<typeof preview>(`/api/model/cutoff-preview?high=${h}&medium=${m}`).then(setPreview).catch(() => setPreview(null));
  }, [high, medium]);
  if (!gov.data || mode == null) return <Loading />;
  async function saveFixed() {
    try {
      await put("/api/settings/bands", { mode: "fixed", fixed_high_cutoff: Number(high), fixed_medium_cutoff: Number(medium) });
      toast("ok", "Fixed cutoffs saved. They apply to new evaluations.");
      gov.reload();
    } catch (e) {
      toast("error", errorText(e));
    }
  }
  return (
    <div className="stack">
      <Section title="How patients are put into risk bands">
        <label className="check"><input type="radio" checked={mode === "percentile"} onChange={() => setMode("percentile")} /> <strong>By capacity (recommended)</strong>: flag the top X% of patients</label>
        <label className="check"><input type="radio" checked={mode === "fixed"} onChange={() => setMode("fixed")} /> <strong>Fixed probability cutoffs</strong>, e.g. High ≥ 70%, Medium 40–69%</label>
        <p className="muted">Currently saved: {gov.data.risk_model.bands.mode === "percentile" ? "capacity-based" : "fixed cutoffs"}.</p>
      </Section>
      {mode === "percentile" ? <ThresholdTunerPage /> : (
        <Section title="Fixed cutoffs">
          <div className="row" style={{ alignItems: "end" }}>
            <Field label="High risk at or above"><input type="number" step="0.01" min="0.01" max="0.99" value={high} onChange={(e) => setHigh(e.target.value)} style={{ width: 120 }} /></Field>
            <Field label="Medium risk at or above"><input type="number" step="0.01" min="0.01" max="0.99" value={medium} onChange={(e) => setMedium(e.target.value)} style={{ width: 120 }} /></Field>
            <button className="btn primary" onClick={saveFixed} disabled={!(Number(medium) < Number(high))}>Save fixed cutoffs</button>
          </div>
          {preview && (
            <div className={`notice ${preview.high.flagged_per_100 < 1 ? "alert" : ""}`}>
              On the held-out test data, High ≥ {pct(Number(high), 0)} flags <strong>{preview.high.flagged_per_100.toFixed(1)} per 100</strong> patients
              {preview.high.recall != null && <> and catches {pct(preview.high.recall)} of readmissions</>}; Medium or higher flags {preview.medium_or_higher.flagged_per_100.toFixed(1)} per 100.
              The model's highest score on that data is {pct(preview.max_probability)}.
              {preview.high.flagged_per_100 < 1 && " These cutoffs would flag almost nobody: consider capacity-based bands."}
            </div>
          )}
        </Section>
      )}
    </div>
  );
}

function OperationsTab() {
  const { data, reload } = useApi<{ overdue_alert_hours: number; assumed_risk_reduction: number; default_readmission_cost: number; default_readmission_los: number }>("/api/settings/operations");
  const [f, setF] = useState<Record<string, string> | null>(null);
  const toast = useToast();
  useEffect(() => { if (data) setF(Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v)]))); }, [data]);
  if (!f) return <Loading />;
  async function save() {
    try {
      await put("/api/settings/operations", Object.fromEntries(Object.entries(f!).map(([k, v]) => [k, Number(v)])));
      toast("ok", "Saved");
      reload();
    } catch (e) {
      toast("error", errorText(e));
    }
  }
  return (
    <div className="grid-2">
      <Section title="Overdue follow-up alerts">
        <Field label="Escalate overdue follow-ups to Leadership after (hours)" hint="Leadership's overdue feed marks these as escalated.">
          <input type="number" min={1} max={720} value={f.overdue_alert_hours} onChange={(e) => setF({ ...f, overdue_alert_hours: e.target.value })} />
        </Field>
      </Section>
      <Section title="Bed and cost estimate assumptions">
        <Field label="Assumed relative reduction in readmission risk from a completed follow-up bundle" hint="An assumption for scenario estimates, not evidence (0.20 = 20%).">
          <input type="number" step="0.05" min={0} max={0.9} value={f.assumed_risk_reduction} onChange={(e) => setF({ ...f, assumed_risk_reduction: e.target.value })} />
        </Field>
        <Field label="Default cost per readmission (₹)" hint="Used when a department has no cost set (Departments and beds).">
          <input type="number" min={0} value={f.default_readmission_cost} onChange={(e) => setF({ ...f, default_readmission_cost: e.target.value })} />
        </Field>
        <Field label="Default readmission stay (days)"><input type="number" min={0} max={60} value={f.default_readmission_los} onChange={(e) => setF({ ...f, default_readmission_los: e.target.value })} /></Field>
      </Section>
      <div><button className="btn primary" onClick={save}>Save</button></div>
    </div>
  );
}

interface Doc { id: number; title: string; filename: string; size_bytes: number; passages: number; indexed: boolean; is_active: boolean; uploaded_by: string | null; created_at: string; preview: string }

function KnowledgeTab() {
  const { data, error, loading, reload } = useApi<Doc[]>("/api/guidelines");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<{ title: string; passage: number; score: number; text: string }[] | null>(null);
  const [del, setDel] = useState<Doc | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const toast = useToast();
  async function upload() {
    const fl = file.current?.files?.[0];
    if (!fl) return;
    setBusy(true);
    const fd = new FormData();
    fd.append("file", fl);
    fd.append("title", title);
    try {
      const r = await api<Doc>("/api/guidelines", { method: "POST", body: fd });
      toast("ok", `${r.title} indexed (${r.passages} passages)`);
      setTitle("");
      if (file.current) file.current.value = "";
      reload();
    } catch (e) {
      toast("error", errorText(e));
    } finally {
      setBusy(false);
    }
  }
  async function toggle(d: Doc) {
    try {
      await put(`/api/guidelines/${d.id}`, { title: d.title, is_active: !d.is_active });
      reload();
    } catch (e) {
      toast("error", errorText(e));
    }
  }
  async function remove(d: Doc) {
    try {
      await api(`/api/guidelines/${d.id}`, { method: "DELETE" });
      toast("ok", "Deleted");
      setDel(null);
      reload();
    } catch (e) {
      toast("error", errorText(e));
    }
  }
  async function search() {
    try {
      setHits((await api<{ results: { title: string; passage: number; score: number; text: string }[] }>(`/api/guidelines/search?q=${encodeURIComponent(q)}`)).results);
    } catch (e) {
      toast("error", errorText(e));
    }
  }
  return (
    <div className="stack">
      <Section title="Upload a hospital guideline or protocol" tour="ai-kb">
        <p className="muted">The AI may only cite guidance stored here (for example, a diabetes discharge protocol). PDF, TXT or MD; text is extracted and split into searchable passages.</p>
        <div className="row" style={{ alignItems: "end" }}>
          <Field label="Title"><input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Heart Failure Discharge Protocol" /></Field>
          <input ref={file} type="file" accept=".pdf,.txt,.md" aria-label="Guideline file" />
          <button className="btn primary" disabled={busy} onClick={upload}>{busy ? "Indexing…" : "Upload"}</button>
        </div>
      </Section>
      <Section title={data ? `${data.length} documents` : "Documents"}>
        {loading && !data ? <Loading /> : error ? <ErrorBox message={error} onRetry={reload} /> : !data!.length ? <Empty title="No guidelines yet">Without guidelines, AI drafts have nothing to cite and add no protocol actions.</Empty> : (
          <table className="data">
            <thead><tr><th>Document</th><th>Passages</th><th>Status</th><th>Uploaded</th><th></th></tr></thead>
            <tbody>{data!.map((d) => (
              <tr key={d.id}>
                <td><span className="cell-strong">{d.title}</span><span className="cell-sub">{d.filename}</span></td>
                <td>{d.indexed ? <span className="chip-status ok">✓ {d.passages}</span> : "—"}</td>
                <td><StatusChip status={d.is_active ? "COMPLETED" : "CANCELLED"} label={d.is_active ? "Used by AI" : "Not used"} /></td>
                <td>{date(d.created_at)}<span className="cell-sub">{d.uploaded_by}</span></td>
                <td><div className="row">
                  <a className="btn small ghost" href={`/api/guidelines/${d.id}/file`} target="_blank" rel="noreferrer">Open</a>
                  <button className="btn small" onClick={() => toggle(d)}>{d.is_active ? "Stop using" : "Use"}</button>
                  <button className="btn small danger" onClick={() => setDel(d)}>Delete</button>
                </div></td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </Section>
      <Section title="Test what the AI would retrieve">
        <div className="row"><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. insulin change follow-up" style={{ flex: 1 }} /><button className="btn" disabled={q.length < 2} onClick={search}>Search</button></div>
        {hits && (hits.length ? <ul className="checklist">{hits.map((h, i) => (
          <li key={i}><span className="badge neutral">{h.score.toFixed(2)}</span><span className="grow"><strong>{h.title}</strong> · passage {h.passage}<span className="cell-sub">{h.text.slice(0, 220)}…</span></span></li>
        ))}</ul> : <p className="muted">No passage matched; the AI would cite nothing for this.</p>)}
      </Section>
      <Dialog title={`Delete ${del?.title ?? ""}?`} open={!!del} onClose={() => setDel(null)}
              footer={<><button className="btn" onClick={() => setDel(null)}>Cancel</button><button className="btn danger" onClick={() => del && remove(del)}>Delete</button></>}>
        <p>The document and its passages are removed. Plans already approved keep their citations.</p>
      </Dialog>
    </div>
  );
}

function ActivityTab() {
  const { data, error, loading, reload } = useApi<{ summary: { evaluations: number; with_ai: number; ai_failures_fell_back: number; translations: number }; items: { id: number; at: string; user: string; action: string; details: Record<string, unknown> | null }[] }>("/api/admin/ai-activity");
  if (loading && !data) return <Loading />;
  if (error || !data) return <ErrorBox message={error ?? "Unavailable"} onRetry={reload} />;
  const s = data.summary;
  const label: Record<string, string> = {
    "encounter.evaluate": "Evaluated for discharge", "plan.translate": "Translated guide", "ai.code_lookup": "AI suggested ICD-9 codes", "settings.ai_governance.update": "Changed AI Governance",
    "settings.bands.update": "Changed risk thresholds", "guideline.upload": "Uploaded guideline", "guideline.update": "Edited guideline", "guideline.delete": "Deleted guideline",
  };
  return (
    <div className="stack">
      <div className="kpi-row">
        <div className="kpi"><div className="kpi-value">{s.evaluations}</div><div className="kpi-label">Evaluations</div></div>
        <div className="kpi ok"><div className="kpi-value">{s.with_ai}</div><div className="kpi-label">With AI drafting</div></div>
        <div className={`kpi ${s.ai_failures_fell_back ? "warn" : ""}`}><div className="kpi-value">{s.ai_failures_fell_back}</div><div className="kpi-label">AI failed → rules used</div></div>
        <div className="kpi"><div className="kpi-value">{s.translations}</div><div className="kpi-label">Translations</div></div>
      </div>
      <Section title="Recent AI and governance activity">
        {!data.items.length ? <Empty title="No AI activity yet" /> : (
          <table className="data">
            <thead><tr><th>Time</th><th>User</th><th>Activity</th><th>Details</th></tr></thead>
            <tbody>{data.items.map((r) => {
              const det = r.details ?? {};
              const bits = [det.band && `band ${det.band}`, det.probability != null && `risk ${pct(det.probability as number)}`,
                det.ai_used != null && (det.ai_used ? `AI: ${det.model ?? "on"}` : "rules only"), det.ai_error && `AI error: ${det.ai_error}`,
                det.language && `language ${det.language}`, det.title].filter(Boolean);
              return <tr key={r.id}><td style={{ whiteSpace: "nowrap" }}>{dateTime(r.at)}</td><td>{r.user ?? "System"}</td><td>{label[r.action] ?? r.action}</td><td className="muted">{bits.join(" · ") || "—"}</td></tr>;
            })}</tbody>
          </table>
        )}
      </Section>
    </div>
  );
}
