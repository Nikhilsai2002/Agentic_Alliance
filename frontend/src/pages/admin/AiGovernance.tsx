import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { AI_FEATURES_CHANGED, api, errorText, put, useApi } from "../../api";
import { ROLE_LABEL, type Role } from "../../auth";
import { Dialog, Empty, ErrorBox, Field, Loading, PageHeader, Section, StatusChip, Tabs, useToast } from "../../components/ui";
import { date, dateTime, pct } from "../../format";

interface Feature { key: string; label: string; description: string; default_roles: string[] }
interface Gov {
  enabled: boolean; model: string; models: string[];
  features: Record<string, { enabled: boolean; roles: string[] }>;
  catalogue: Feature[]; role_choices: string[];
  provider: { name: string; configured: boolean; fallback: { name: string; configured: boolean } };
}

const TABS = [
  { id: "features", label: "Features and access" },
  { id: "knowledge", label: "Knowledge base" },
  { id: "activity", label: "AI activity log" },
];

/** Admin: AI feature access controls, clinical knowledge base, and AI activity log. */
export function AiGovernancePage() {
  const [params, setParams] = useSearchParams();
  const rawTab = params.get("tab") ?? "features";
  const tab = TABS.some((t) => t.id === rawTab) ? rawTab : "features";
  return (
    <>
      <PageHeader
        title="AI Governance"
        subtitle="Manage which AI features are switched on, who may use them, the hospital clinical knowledge base, and AI activity history."
      />
      <Tabs tabs={TABS} active={tab} onChange={(t) => setParams({ tab: t }, { replace: true })} />
      {tab === "features" && <FeaturesTab />}
      {tab === "knowledge" && <KnowledgeTab />}
      {tab === "activity" && <ActivityTab />}
    </>
  );
}

function FeaturesTab() {
  const { data, error, loading, reload } = useApi<Gov>("/api/admin/ai-governance");
  const [draft, setDraft] = useState<Gov | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  useEffect(() => { if (data) setDraft(structuredClone(data)); }, [data]);
  if (loading && !data) return <Loading />;
  if (error || !data || !draft) return <ErrorBox message={error ?? "Unavailable"} onRetry={reload} />;

  const dirty = JSON.stringify(draft.features) !== JSON.stringify(data.features);
  async function save() {
    setBusy(true);
    try {
      await put("/api/admin/ai-governance", {
        enabled: draft!.enabled,
        model: draft!.model,
        features: draft!.features,
      });
      toast("ok", "AI Governance saved and recorded in the audit history");
      reload();
      window.dispatchEvent(new Event(AI_FEATURES_CHANGED)); // e.g. hide the chatbot right away
    } catch (e) {
      toast("error", errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const setFeature = (k: string, patch: Partial<{ enabled: boolean; roles: string[] }>) =>
    setDraft({ ...draft, features: { ...draft.features, [k]: { ...draft.features[k], ...patch } } });

  return (
    <div className="stack">
      <Section title="Features and who may use them" tour="ai-features">
        {!data.provider.configured && !data.provider.fallback.configured && (
          <p className="notice warn" role="status">
            No AI provider is configured (set <code>LLM_API_KEY</code> or <code>ANTHROPIC_API_KEY</code> on the server).
            Access below is still enforced: a feature is hidden or refused for roles not ticked. Allowed roles get fixed
            rules and templates instead of AI drafting until a provider is set.
          </p>
        )}
        <table className="data">
          <thead><tr><th>Feature</th><th>On</th><th>Allowed roles</th></tr></thead>
          <tbody>{data.catalogue.map((f) => {
            const cur = draft.features[f.key];
            return (
              <tr key={f.key}>
                <td><span className="cell-strong">{f.label}</span><span className="cell-sub">{f.description}</span></td>
                <td><input type="checkbox" aria-label={`${f.label} on`} checked={cur.enabled} onChange={(e) => setFeature(f.key, { enabled: e.target.checked })} /></td>
                <td><div className="chip-row">{data.role_choices.map((r) => (
                  <button key={r} type="button" className="chip" aria-pressed={cur.roles.includes(r)} disabled={!cur.enabled}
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
