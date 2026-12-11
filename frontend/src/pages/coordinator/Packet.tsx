import { useEffect, useRef, useState } from "react";
import { errorText, post, useApi } from "../../api";
import { Section, useToast } from "../../components/ui";
import { dateTime, languageName } from "../../format";
import type { EncounterDetail } from "../../types";

interface Langs { languages: Record<string, string>; translation_allowed: boolean }
interface Sent { channel: string; language: string; to: string; text: string; label: string }

/** Doctor-approved discharge guide: view, translate (governed AI), print, simulated send. */
export function PacketSection({ d, reload }: { d: EncounterDetail; reload: () => void }) {
  const plan = d.plan;
  const toast = useToast();
  const langs = useApi<Langs>("/api/languages");
  const msgs = useApi<{ items: { id: number; channel: string; body: string; language: string; at: string }[] }>(`/api/encounters/${d.id}/messages`);
  const preferred = d.demographics.preferred_language || "en";
  const [lang, setLang] = useState(preferred);
  const [busy, setBusy] = useState(false);
  const [autoFailed, setAutoFailed] = useState<string | null>(null);
  const [sent, setSent] = useState<Sent | null>(null);
  const ready = !!plan && ["APPROVED", "MODIFIED"].includes(plan.status) && !!plan.guide_text;

  // Open on the patient's preferred language (also when the record loads or changes)
  useEffect(() => { setLang(preferred); }, [preferred, d.id]);

  // The guide should reach the patient in their own language: translate it automatically
  // the first time the packet opens, when AI Governance allows translation for this role.
  const autoTried = useRef<string | null>(null);
  useEffect(() => {
    if (!ready || preferred === "en" || plan!.translations[preferred] || !langs.data?.translation_allowed) return;
    const key = `${plan!.id}:${preferred}`;
    if (autoTried.current === key) return;
    autoTried.current = key;
    setBusy(true);
    setAutoFailed(null);
    post(`/api/care-plans/${plan!.id}/translate`, { language: preferred })
      .then(() => reload())
      .catch((e) => setAutoFailed(errorText(e)))
      .finally(() => setBusy(false));
  }, [ready, preferred, plan, langs.data, reload]);

  if (!plan || !ready) {
    const approved = !!plan && ["APPROVED", "MODIFIED"].includes(plan.status);
    return <Section title="Discharge packet"><p className="muted">{approved
      ? "The doctor approved the plan without a plain-language discharge guide, so there is nothing to translate or send. Ask the doctor to add one in Discharge review."
      : "Available once the doctor approves the discharge."}</p></Section>;
  }
  const translation = lang === "en" ? null : plan.translations[lang];
  const text = lang === "en" ? plan.guide_text : translation?.text;

  async function translate() {
    setBusy(true);
    try {
      await post(`/api/care-plans/${plan!.id}/translate`, { language: lang });
      toast("ok", "Translated.");
      reload();
    } catch (e) {
      toast("error", errorText(e));
    } finally {
      setBusy(false);
    }
  }
  async function send(channel: "sms" | "whatsapp") {
    setBusy(true);
    try {
      setSent(await post<Sent>(`/api/care-plans/${plan!.id}/send`, { channel, language: lang }));
      msgs.reload();
    } catch (e) {
      toast("error", errorText(e));
    } finally {
      setBusy(false);
    }
  }
  function print() {
    const w = window.open("", "_blank", "width=800,height=900");
    if (!w) return;
    const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]!));
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Discharge guide</title>
      <style>body{font-family:system-ui,"Noto Sans Devanagari",sans-serif;max-width:680px;margin:32px auto;color:#334155;line-height:1.6}
      h1{color:#047857;font-size:22px}pre{white-space:pre-wrap;font:inherit;font-size:16px}.m{color:#64748b;font-size:12px}</style></head>
      <body><h1>Your discharge guide</h1><p><strong>${esc(d.patient.full_name)}</strong> · ${esc(d.encounter_code ?? "")} · ${esc(d.department.name)}</p>
      <pre>${esc(text ?? "")}</pre>
      <p class="m">CareGuard AI · Decision-support prototype</p></body></html>`);
    w.document.close();
    w.focus();
    w.print();
  }

  return (
    <Section title="Discharge packet" tour="co-packet">
      <p className="muted" style={{ margin: "0 0 8px" }}>
        Patient's preferred language: <strong>{languageName(preferred)}</strong>
        {preferred !== "en" && (plan.translations[preferred] ? " · guide translated" : busy && lang === preferred ? " · translating the guide…" : "")}
      </p>
      {autoFailed && lang === preferred && <p className="notice warn">Could not translate into {languageName(preferred)} automatically: {autoFailed}</p>}
      <div className="row" style={{ marginBottom: 8 }}>
        <label className="field" style={{ margin: 0 }}><span>Language</span>
          <select value={lang} onChange={(e) => { setLang(e.target.value); setSent(null); }}>
            {Object.entries(langs.data?.languages ?? { en: "English" }).map(([k, v]) => (
              <option key={k} value={k}>{v}{k !== "en" && plan.translations[k] ? " ✓" : ""}{k === d.demographics.preferred_language ? " (patient's choice)" : ""}</option>
            ))}
          </select>
        </label>
        <span className="spacer" />
        {lang !== "en" && !translation && langs.data && (langs.data.translation_allowed
          ? <button className="btn" disabled={busy} onClick={translate}>{busy ? "Translating…" : "Translate with AI"}</button>
          : <span className="muted">Translation is not enabled for your role (Admin → AI Governance).</span>)}
        <button className="btn" disabled={!text} onClick={print}>Print</button>
        <button className="btn" disabled={busy || !text} onClick={() => send("sms")}>Send SMS</button>
        <button className="btn primary" disabled={busy || !text} onClick={() => send("whatsapp")}>Send WhatsApp</button>
      </div>
      {text ? <pre className="report-text" style={{ whiteSpace: "pre-wrap" }} lang={lang}>{text}</pre>
        : <p className="muted">{busy ? `Translating into ${languageName(lang)}…` : "Not translated into this language yet."}</p>}
      {sent && (
        <div className="phone" aria-label="Simulated phone">
          <div className="phone-head">{sent.channel === "whatsapp" ? "WhatsApp" : "SMS"} · to {sent.to} <span className="sim">SIMULATED</span></div>
          <div className="bubble" lang={sent.language}>{sent.text}</div>
          <p className="muted">{sent.label}</p>
        </div>
      )}
      {!!msgs.data?.items.length && (
        <p className="muted">Sent {msgs.data.items.length} time(s); last {msgs.data.items[0].channel.replace("simulated_", "")} on {dateTime(msgs.data.items[0].at)} (simulated).</p>
      )}
    </Section>
  );
}
