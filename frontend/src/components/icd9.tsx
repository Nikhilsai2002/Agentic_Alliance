import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { api, errorText, post, useAiFeatures } from "../api";

export type Slot = "diag_1" | "diag_2" | "diag_3";
export const SLOT_LABEL: Record<Slot, string> = { diag_1: "Primary", diag_2: "Secondary", diag_3: "Third" };
export const ICD9 = /^(V\d{2}(\.\d{1,2})?|E\d{3}(\.\d)?|\d{3}(\.\d{1,2})?)$/i;
interface Hit { code: string; name: string; category: boolean; why?: string }

const OPEN_KEY = "careguard.icd9.open";
/** Open the ICD-9 finder from anywhere (it stays open until the user closes it). */
export function openIcd9Finder(query = "") {
  sessionStorage.setItem(OPEN_KEY, "1");
  window.dispatchEvent(new CustomEvent("careguard:icd9-open", { detail: { query } }));
}
let formsOpen = 0; // forms on screen that accept codes (read by the finder at any time)

/** A form that can receive codes registers here; returns the cleanup. */
export function onIcd9Use(handler: (code: string, slot: Slot) => void) {
  const fn = (e: Event) => {
    const d = (e as CustomEvent<{ code: string; slot: Slot }>).detail;
    handler(d.code, d.slot);
  };
  formsOpen += 1;
  window.addEventListener("careguard:icd9-use", fn);
  window.dispatchEvent(new CustomEvent("careguard:icd9-form", { detail: formsOpen > 0 }));
  return () => {
    formsOpen = Math.max(0, formsOpen - 1);
    window.removeEventListener("careguard:icd9-use", fn);
    window.dispatchEvent(new CustomEvent("careguard:icd9-form", { detail: formsOpen > 0 }));
  };
}

const CODE_LIKE = /^[\dVvEe][\d.]*$/;
let comboSeq = 0;

/** Diagnosis field: type an ICD-9 code (shows its name) or a disease name such as "fever"
 *  (shows matching codes to pick; spelling mistakes and everyday words are understood). */
export function Icd9Input({ label, value, onChange, duplicateOf, required }: {
  label: string; value: string; onChange: (v: string) => void; duplicateOf?: string | null; required?: boolean;
}) {
  const [text, setText] = useState(value);
  const [name, setName] = useState<string | null>(null);
  const [hits, setHits] = useState<Hit[]>([]);
  const [corrected, setCorrected] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [searching, setSearching] = useState(false);
  const [listId] = useState(() => `icd9-opts-${++comboSeq}`);
  const code = value.trim();
  const valid = ICD9.test(code);
  const words = text.trim();
  const isName = words.length >= 2 && !CODE_LIKE.test(words);

  // A code set from outside (chips, the finder panel, a returning patient) shows in the box
  useEffect(() => {
    if (value !== text.trim().toUpperCase() && (value || !isName)) setText(value);
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setName(null);
    if (!valid) return;
    const t = setTimeout(() => {
      api<{ name: string | null }>(`/api/icd9/code/${encodeURIComponent(code)}`).then((r) => setName(r.name ?? "")).catch(() => {});
    }, 250);
    return () => clearTimeout(t);
  }, [code, valid]);

  useEffect(() => {
    if (!isName) { setHits([]); setCorrected(null); return; }
    setSearching(true);
    const t = setTimeout(() => {
      api<{ items: Hit[]; corrected: string | null }>(`/api/icd9/search?q=${encodeURIComponent(words)}`)
        .then((r) => { setHits(r.items.slice(0, 12)); setCorrected(r.corrected); setActive(0); })
        .catch(() => setHits([]))
        .finally(() => setSearching(false));
    }, 250);
    return () => clearTimeout(t);
  }, [words, isName]);

  function type(v: string) {
    setText(v);
    const t = v.trim();
    if (!t || CODE_LIKE.test(t)) { onChange(t.toUpperCase()); setOpen(false); }
    else { onChange(""); setOpen(true); } // a disease name is not a code until one is picked
  }
  function pick(h: Hit) {
    setText(h.code);
    onChange(h.code);
    setOpen(false);
  }
  function keys(e: KeyboardEvent<HTMLInputElement>) {
    if (!open || !hits.length) return;
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, hits.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === "Enter") { e.preventDefault(); pick(hits[active]); }
    else if (e.key === "Escape") setOpen(false);
  }

  const showList = open && isName;
  const error = duplicateOf ? `Same code as the ${duplicateOf} diagnosis: use a different one`
    : code && !valid ? "Use an ICD-9 code such as 428, 250.02 or V57" : null;
  return (
    <div className="field">
      <span>{label}{required ? "" : " (optional)"}</span>
      <span className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
        <span className="icd9-combo" style={{ flex: 1 }}>
          <input value={text} onChange={(e) => type(e.target.value)} onKeyDown={keys} onFocus={() => isName && setOpen(true)}
                 onBlur={() => setTimeout(() => setOpen(false), 150)} placeholder="Code (428) or disease (fever)"
                 aria-label={label} aria-invalid={!!error} role="combobox" aria-autocomplete="list"
                 aria-expanded={showList} aria-controls={listId} autoComplete="off" style={{ width: "100%" }}
                 aria-activedescendant={showList && hits[active] ? `${listId}-${active}` : undefined} />
          {showList && (
            <ul className="icd9-options" id={listId} role="listbox" aria-label={`ICD-9 codes for ${words}`}>
              {corrected && <li className="note" aria-disabled="true">Showing results for "{corrected}"</li>}
              {hits.map((h, i) => (
                <li key={h.code} id={`${listId}-${i}`} role="option" aria-selected={i === active}
                    onMouseDown={(e) => { e.preventDefault(); pick(h); }} onMouseEnter={() => setActive(i)}>
                  <span className="code">{h.code}</span><span>{h.name}</span>
                </li>
              ))}
              {!hits.length && !searching && (
                <li className="note" aria-disabled="true">No ICD-9 match. Try other words, or use Find to ask AI.</li>
              )}
              {searching && !hits.length && <li className="note" aria-disabled="true">Searching…</li>}
            </ul>
          )}
        </span>
        <button type="button" className="btn small" onClick={() => openIcd9Finder(isName ? words : code)} title="Open the ICD-9 finder (search and AI suggestions)">Find</button>
      </span>
      {error ? <small className="error-text">{error}</small>
        : valid && name ? <small className="success-text">{code}: {name}</small>
        : valid && name === "" ? <small className="muted">Valid format, not in the ICD-9 dictionary</small>
        : isName ? <small className="muted">Pick a code from the list to use it.</small> : null}
    </div>
  );
}

/** Floating ICD-9 finder: search by code or disease words; AI suggestions when allowed. */
export function Icd9Finder() {
  const [open, setOpen] = useState(() => sessionStorage.getItem(OPEN_KEY) === "1");
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [fixed, setFixed] = useState<string | null>(null);
  const [ai, setAi] = useState<{ items: Hit[]; note?: string; error?: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [canTake, setCanTake] = useState(formsOpen > 0);
  const features = useAiFeatures(open);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onOpen = (e: Event) => {
      const query = (e as CustomEvent<{ query: string }>).detail?.query ?? "";
      setOpen(true);
      if (query) setQ(query);
      setTimeout(() => input.current?.focus(), 50);
    };
    const onForm = (e: Event) => setCanTake((e as CustomEvent<boolean>).detail);
    window.addEventListener("careguard:icd9-open", onOpen);
    window.addEventListener("careguard:icd9-form", onForm);
    setCanTake(formsOpen > 0); // a form may have registered before this listener
    return () => {
      window.removeEventListener("careguard:icd9-open", onOpen);
      window.removeEventListener("careguard:icd9-form", onForm);
    };
  }, []);
  useEffect(() => {
    setAi(null);
    if (!q.trim()) { setHits([]); return; }
    const t = setTimeout(() => {
      api<{ items: Hit[]; corrected: string | null }>(`/api/icd9/search?q=${encodeURIComponent(q.trim())}`)
        .then((r) => { setHits(r.items); setFixed(r.corrected); setErr(null); }).catch((e) => setErr(errorText(e)));
    }, 250);
    return () => clearTimeout(t);
  }, [q]);

  function close() {
    sessionStorage.removeItem(OPEN_KEY);
    setOpen(false);
  }
  async function askAi() {
    setBusy(true);
    try {
      setAi(await post("/api/icd9/ai-suggest", { query: q.trim() }));
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const use = (code: string, slot: Slot) => window.dispatchEvent(new CustomEvent("careguard:icd9-use", { detail: { code, slot } }));
  if (!open) return null;
  const aiAllowed = !!features.data?.features.code_lookup;

  const row = (h: Hit) => (
    <li key={h.code}>
      <span className="grow"><strong>{h.code}</strong> {h.name}{h.why && <span className="cell-sub">AI: {h.why}</span>}</span>
      {canTake && (["diag_1", "diag_2", "diag_3"] as Slot[]).map((s) => (
        <button key={s} type="button" className="btn small" onClick={() => use(h.code, s)} title={`Use as ${SLOT_LABEL[s].toLowerCase()} diagnosis`}>{SLOT_LABEL[s]}</button>
      ))}
    </li>
  );

  return (
    <aside className="icd9-panel" role="dialog" aria-modal="false" aria-label="ICD-9 code finder">
      <header>
        <strong>ICD-9 code finder</strong>
        <button type="button" className="btn small ghost" onClick={close} aria-label="Close ICD-9 code finder">✕</button>
      </header>
      <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Type a disease (heart failure) or a code (428)" autoFocus />
      {err && <p className="error-text">{err}</p>}
      {q.trim() && !hits.length && <p className="muted">No match in the ICD-9 dictionary.</p>}
      {fixed && hits.length > 0 && <p className="muted">Showing results for "{fixed}".</p>}
      {hits.length > 0 && <ul className="checklist">{hits.map(row)}</ul>}
      {q.trim().length > 2 && !/^[\dVvEe.]+$/.test(q.trim()) && (
        aiAllowed ? (
          <div style={{ marginTop: 8 }}>
            <button type="button" className="btn small" disabled={busy} onClick={askAi}>{busy ? "Asking AI…" : "Ask AI for likely codes"}</button>
            {!features.data?.ai_available && !ai && <p className="muted">No AI provider is configured yet, so suggestions will be unavailable.</p>}
            {ai?.error && <p className="muted">AI unavailable: {ai.error}</p>}
            {ai && !ai.error && (ai.items.length ? <><ul className="checklist">{ai.items.map(row)}</ul></> : <p className="muted">The AI found no matching code.</p>)}
          </div>
        ) : <p className="muted">AI suggestions are off for your role (Admin → AI Governance).</p>
      )}
      <p className="muted" style={{ marginTop: 8 }}>{canTake ? "Use buttons fill the admission form." : "Reference only. Open Admit patient to fill codes."} Stays open until you close it.</p>
    </aside>
  );
}
