/**
 * CareBot, the staff assistant. Opened from the sidebar's "Ask CareBot" field. Mounted once in the app shell (outside <Routes>), so it stays
 * open and keeps its conversation while the user moves between screens. The conversation
 * also survives a page reload (sessionStorage, per user).
 *
 * All guardrails are enforced on the server (/api/assistant); this component only shows
 * what the server decided: mode (AI / rules / blocked), which guardrails fired, and links.
 */
import { AnimatePresence, motion } from "framer-motion";
import { Bot, Info, Loader2, RotateCcw, SendHorizontal, ShieldCheck, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { useNavigate } from "react-router-dom";
import { ApiError, api, errorText } from "../api";
import type { User } from "../auth";
import { useTheme } from "../theme";

const MAX_CHARS = 1000;
const OPEN_EVENT = "careguard:assistant-open";

/** Opens CareBot from anywhere in the app (the sidebar's "Ask CareBot" field). */
export function openAssistant() {
  window.dispatchEvent(new CustomEvent(OPEN_EVENT));
}

interface Link { label: string; to: string }
interface Msg {
  id: number | string;
  sender: "user" | "assistant";
  text: string;
  mode?: "ai" | "rules" | "blocked" | "error";
  links?: Link[];
  guardrails?: string[];
  /** Prepared actions (emails, task updates, escalations...): each runs only when confirmed. */
  actions?: Action[];
  /** Specialist agents that worked on this answer. */
  agents?: string[];
}
type ActionState = "pending" | "sent" | "cancelled" | "expired" | "failed";
interface Action {
  id: string;
  type: string;
  agent?: string | null;
  label: string;
  count: number;
  state: ActionState;
  details?: string[];
  preview?: { to?: string | null; subject?: string; text: string; channel?: string } | null;
}
interface Status {
  mode: "agents" | "ai" | "rules";
  model: string | null;
  agents?: string[];
  suggestions: string[];
  capabilities: string[];
  guardrails: string[];
  disclaimer: string;
}
interface Stored { conversationId: string | null; messages: Msg[]; open: boolean; suggestions: string[] }

/** Guardrail flags worth showing to staff, in plain words. */
const FLAG_LABEL: Record<string, string> = {
  blocked_injection: "Blocked: unsafe instruction",
  blocked_clinical_safety: "Blocked: clinical decision",
  blocked_too_long: "Too long",
  masked_phone: "Phone number masked",
  masked_aadhaar: "Aadhaar masked",
  masked_email: "Email masked",
  patient_not_in_scope: "Patient outside your access",
  patient_name_ambiguous: "Name matches several patients",
  refused_out_of_scope: "Outside CareGuard",
  refused_not_permitted: "Not available to your role",
  refused_clinical_safety: "Blocked: clinical decision",
  action_confirm: "Confirmed by you",
  action_cancel: "Cancelled by you",
};

function storageKey(user: User) {
  return `cg-assistant:${user.id}`;
}

function load(user: User): Stored {
  try {
    const raw = sessionStorage.getItem(storageKey(user));
    if (raw) return JSON.parse(raw) as Stored;
  } catch {
    /* ignore corrupt storage */
  }
  return { conversationId: null, messages: [], open: false, suggestions: [] };
}

/** Older stored conversations carry a single `action`; newer ones an `actions` list. */
function actionsOf(m: Msg & { action?: Action }): Action[] {
  return m.actions ?? (m.action ? [{ ...m.action, id: m.action.id ?? "a1" }] : []);
}

function setActionState(messages: Msg[], msgId: Msg["id"], actionId: string | null, state: ActionState): Msg[] {
  return messages.map((x) =>
    x.id === msgId
      ? { ...x, actions: actionsOf(x).map((a) => (actionId === null || a.id === actionId) && a.state === "pending" ? { ...a, state } : a) }
      : x,
  );
}

/** After a typed confirm/cancel, every pending action of the latest such message is resolved. */
function markPending(messages: Msg[], state: ActionState | null): Msg[] {
  if (!state) return messages;
  const last = [...messages].reverse().find((x) => actionsOf(x).some((a) => a.state === "pending"));
  return last ? setActionState(messages, last.id, null, state) : messages;
}

const STATE_TEXT: Record<Exclude<ActionState, "pending">, string> = {
  sent: "✓ Done after your confirmation",
  failed: "Could not be completed: see the reply below",
  cancelled: "Cancelled: nothing was changed",
  expired: "Expired: ask again to prepare it",
};

function ActionCard({ a, busy, onDecide }: { a: Action; busy: boolean; onDecide: (d: "confirm" | "cancel") => void }) {
  const details = a.details ?? [];
  return (
    <div className="mt-2.5 rounded-xl border border-[color:var(--role-accent-tint)] bg-surface p-2.5 text-[12px]">
      {a.agent && (
        <div className="text-[10px] font-bold uppercase tracking-wide text-role mb-0.5">{a.agent}</div>
      )}
      <div className="font-semibold text-ink">{a.label}</div>
      {details.length > 0 && (
        <ul className="mt-1.5 space-y-0.5 text-ink-2 list-none p-0">
          {details.slice(0, 6).map((d, i) => <li key={i} className="truncate" title={d}>• {d}</li>)}
          {details.length > 6 && <li>• and {details.length - 6} more</li>}
        </ul>
      )}
      {a.preview && (
        <details className="mt-1.5">
          <summary className="cursor-pointer text-[11px] font-semibold text-role">Preview the first message</summary>
          <div className="mt-1 rounded-lg bg-surface-2 border border-[color:var(--line)] p-2 text-[11px] text-ink-2 whitespace-pre-wrap max-h-48 overflow-y-auto">
            {a.preview.channel && <div className="font-semibold text-ink">{a.preview.channel}</div>}
            {a.preview.to && <div>To: {a.preview.to}</div>}
            {a.preview.subject && <div className="font-semibold text-ink mb-1">Subject: {a.preview.subject}</div>}
            {a.preview.text}
          </div>
        </details>
      )}
      {a.state === "pending" ? (
        <div className="flex flex-wrap gap-1.5 mt-2" role="group" aria-label={`Confirm: ${a.label}`}>
          <button type="button" disabled={busy} onClick={() => onDecide("confirm")}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-bold text-white bg-[#0B9B6C] hover:bg-[#077D57] disabled:opacity-50">
            <SendHorizontal className="w-3.5 h-3.5" /> Confirm
          </button>
          <button type="button" disabled={busy} onClick={() => onDecide("cancel")}
                  className="px-3 py-1.5 rounded-full text-xs font-semibold border border-[color:var(--line-strong)] bg-surface text-ink hover:bg-surface-2 disabled:opacity-50">
            Cancel
          </button>
        </div>
      ) : (
        <div className="mt-2 text-[11px] font-semibold text-ink-2">{STATE_TEXT[a.state]}</div>
      )}
    </div>
  );
}

/** Plain-text renderer: "- " lines become a list. React escapes everything (no HTML). */
function MessageText({ text }: { text: string }) {
  const blocks: { list: boolean; lines: string[] }[] = [];
  for (const line of text.split("\n")) {
    const isItem = /^\s*[-•]\s+/.test(line);
    const last = blocks[blocks.length - 1];
    if (last && last.list === isItem) last.lines.push(line);
    else blocks.push({ list: isItem, lines: [line] });
  }
  return (
    <>
      {blocks.map((b, i) =>
        b.list ? (
          <ul key={i} className="list-disc pl-4 my-1 space-y-0.5">
            {b.lines.map((l, j) => <li key={j}>{l.replace(/^\s*[-•]\s+/, "")}</li>)}
          </ul>
        ) : (
          b.lines.filter((l) => l.trim()).map((l, j) => <p key={`${i}-${j}`} className="my-0.5">{l}</p>)
        ),
      )}
    </>
  );
}

/** Only a blocked request is marked; answers carry no AI/rules label. */
function ModeBadge({ mode }: { mode: Msg["mode"] }) {
  if (mode !== "blocked") return null;
  return <span className="px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-[var(--red-soft)] text-[var(--red-text)]">Guardrail</span>;
}

export function ChatWidget({ user }: { user: User }) {
  const nav = useNavigate();
  const { reducedMotion } = useTheme();
  const [state, setState] = useState<Stored>(() => load(user));
  const [status, setStatus] = useState<Status | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const { open, messages, conversationId } = state;

  useEffect(() => {
    sessionStorage.setItem(storageKey(user), JSON.stringify(state));
  }, [state, user]);

  useEffect(() => {
    if (!open || status) return;
    api<Status>("/api/assistant/status").then(setStatus).catch(() => {});
  }, [open, status]);

  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 50);
  }, [open]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: reducedMotion ? "auto" : "smooth" });
  }, [messages.length, busy, open, reducedMotion]);

  const setOpen = (o: boolean) => setState((s) => ({ ...s, open: o }));

  useEffect(() => {
    const onOpen = () => {
      setState((s) => ({ ...s, open: true }));
      setTimeout(() => inputRef.current?.focus(), 60);
    };
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_EVENT, onOpen);
  }, []);

  const send = useCallback(
    async (text: string) => {
      const message = text.trim();
      if (!message || busy) return;
      setDraft("");
      setBusy(true);
      setState((s) => ({ ...s, messages: [...s.messages, { id: `u${Date.now()}`, sender: "user", text: message }] }));
      try {
        const r = await api<{ conversation_id: string; message: Msg; suggestions: string[] }>("/api/assistant/chat", {
          method: "POST",
          body: JSON.stringify({ message, conversation_id: conversationId }),
        });
        // A typed "yes"/"cancel" resolves the pending action on the server
        const resolved = r.message.guardrails?.includes("action_confirm") ? "sent"
          : r.message.guardrails?.includes("action_cancel") ? "cancelled" : null;
        setState((s) => ({
          ...s,
          conversationId: r.conversation_id,
          messages: [...markPending(s.messages, resolved), r.message],
          suggestions: r.suggestions ?? [],
        }));
      } catch (e) {
        const text = e instanceof ApiError && e.status === 429 ? e.message : errorText(e);
        setState((s) => ({ ...s, messages: [...s.messages, { id: `e${Date.now()}`, sender: "assistant", text, mode: "error" }] }));
      } finally {
        setBusy(false);
        setTimeout(() => inputRef.current?.focus(), 0);
      }
    },
    [busy, conversationId],
  );

  async function resolveAction(m: Msg, a: Action, decision: "confirm" | "cancel") {
    if (busy) return;
    setBusy(true);
    const echo: Msg = { id: `u${Date.now()}`, sender: "user", text: decision === "confirm" ? `Confirm: ${a.label}` : `Cancel: ${a.label}` };
    setState((s) => ({ ...s, messages: [...s.messages, echo] }));
    try {
      const r = await api<{ message: Msg; suggestions: string[] }>(`/api/assistant/actions/${m.id}`, {
        method: "POST",
        body: JSON.stringify({ decision, action_id: a.id }),
      });
      const failed = decision === "confirm" && r.message.text.startsWith("Could not complete");
      setState((s) => ({
        ...s,
        messages: [...setActionState(s.messages, m.id, a.id, decision === "cancel" ? "cancelled" : failed ? "failed" : "sent"), r.message],
        suggestions: r.suggestions ?? [],
      }));
    } catch (e) {
      const code = e instanceof ApiError ? e.code : "";
      const known: Record<string, ActionState> = { action_sent: "sent", action_cancelled: "cancelled", action_expired: "expired", action_failed: "failed" };
      const st = known[code] ?? null;
      setState((s) => ({
        ...s,
        messages: [...(st ? setActionState(s.messages, m.id, a.id, st) : s.messages),
          { id: `e${Date.now()}`, sender: "assistant", text: errorText(e), mode: "error" }],
      }));
    } finally {
      setBusy(false);
    }
  }

  function openLink(to: string) {
    if (/^https?:\/\//.test(to)) window.open(to, "_blank", "noopener,noreferrer");
    else nav(to);
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send(draft);
    }
  }

  function newChat() {
    setState({ conversationId: null, messages: [], open: true, suggestions: [] });
    setShowInfo(false);
  }

  // While an action waits for Confirm/Cancel, don't offer other one-click questions
  const awaitingConfirm = messages.some((m) => actionsOf(m).some((a) => a.state === "pending"));
  const suggestions = awaitingConfirm ? [] : state.suggestions.length ? state.suggestions : status?.suggestions ?? [];
  const firstName = user.first_name || user.full_name.split(" ")[0];

  return (
    <>
      <AnimatePresence>
        {open && (
          <motion.section
            role="dialog"
            aria-label="CareGuard assistant"
            onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
            initial={reducedMotion ? false : { opacity: 0, y: 16, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reducedMotion ? undefined : { opacity: 0, y: 16, scale: 0.96 }}
            transition={{ duration: 0.18 }}
            style={{ transformOrigin: "top right" }}
            className="fixed z-[65] top-20 bottom-4 right-2 left-2 sm:left-auto sm:right-5 sm:w-[420px] flex flex-col rounded-3xl overflow-hidden border border-[color:var(--line)] bg-surface text-ink shadow-glass"
          >
            {/* Header */}
            <header className="relative shrink-0 text-white bg-gradient-to-br from-[#0B9B6C] to-[#077D57] px-4 pt-4 pb-6">
              <div className="flex items-center gap-3">
                <span className="relative w-10 h-10 rounded-2xl bg-white/15 ring-1 ring-white/30 flex items-center justify-center">
                  <Bot className="w-5 h-5" aria-hidden="true" />
                  <span className="absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full bg-[#34D399] ring-2 ring-[#077D57]" aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="font-extrabold text-[15px] leading-tight">CareBot</div>
                  <div className="text-[11px] text-white/85 truncate">
                    Your AI health assistant · {status ? "Online" : "Connecting…"}
                  </div>
                </div>
                <button type="button" onClick={() => setShowInfo((v) => !v)} className="p-1.5 rounded-lg hover:bg-white/15" aria-label="How the assistant is protected" title="Guardrails">
                  <ShieldCheck className="w-4 h-4" />
                </button>
                <button type="button" onClick={newChat} className="p-1.5 rounded-lg hover:bg-white/15" aria-label="Start a new chat" title="New chat">
                  <RotateCcw className="w-4 h-4" />
                </button>
                <button type="button" onClick={() => setOpen(false)} className="p-1.5 rounded-lg hover:bg-white/15" aria-label="Close CareBot" title="Close (keeps the conversation)">
                  <X className="w-4 h-4" />
                </button>
              </div>
              <svg className="absolute -bottom-px left-0 w-full h-4 text-surface" viewBox="0 0 400 16" preserveAspectRatio="none" aria-hidden="true">
                <path d="M0 16 C 120 0, 280 0, 400 16 Z" fill="currentColor" />
              </svg>
            </header>

            {showInfo && status && (
              <div className="shrink-0 mx-3 mt-1 mb-2 p-3 rounded-2xl bg-surface-2 border border-[color:var(--line)] text-xs text-ink-2 space-y-1.5">
                <div className="font-bold text-ink flex items-center gap-1.5"><ShieldCheck className="w-3.5 h-3.5 text-role" /> Guardrails</div>
                <ul className="list-disc pl-4 space-y-0.5">{status.guardrails.map((g) => <li key={g}>{g}</li>)}</ul>
                <div className="font-bold text-ink pt-1">I can help with</div>
                <div className="flex flex-wrap gap-1">{status.capabilities.map((c) => (
                  <span key={c} className="px-2 py-0.5 rounded-full bg-surface border border-[color:var(--line)]">{c}</span>
                ))}</div>
              </div>
            )}

            {/* Messages */}
            <div ref={scrollRef} className="flex-1 overflow-y-auto px-3 py-2 space-y-3" aria-live="polite">
              <div className="flex gap-2 items-end">
                <span className="w-7 h-7 rounded-full bg-[var(--role-accent-soft)] text-role flex items-center justify-center shrink-0"><Bot className="w-4 h-4" /></span>
                <div className="max-w-[85%] rounded-2xl rounded-bl-md px-3 py-2 text-[13px] bg-surface-2 border border-[color:var(--line)]">
                  Hi {firstName}! I'm CareBot, your CareGuard assistant. I can look up patients, workload, beds and the risk model, limited to what your role can see.
                  {!!status?.agents?.length && (
                    <> My agents can also do work for you ({status.agents.join(", ")}). Nothing changes until you press Confirm.</>
                  )}
                </div>
              </div>

              {messages.map((m) =>
                m.sender === "user" ? (
                  <div key={m.id} className="flex justify-end">
                    <div className="max-w-[85%] rounded-2xl rounded-br-md px-3 py-2 text-[13px] text-white bg-[#0B9B6C] whitespace-pre-wrap break-words">{m.text}</div>
                  </div>
                ) : (
                  <div key={m.id} className="flex gap-2 items-end">
                    <span className="w-7 h-7 rounded-full bg-[var(--role-accent-soft)] text-role flex items-center justify-center shrink-0"><Bot className="w-4 h-4" /></span>
                    <div className={`max-w-[85%] rounded-2xl rounded-bl-md px-3 py-2 text-[13px] border break-words ${
                      m.mode === "error" || m.mode === "blocked"
                        ? "bg-[var(--red-soft)] border-[var(--red-soft)] text-[var(--red-text)]"
                        : "bg-surface-2 border-[color:var(--line)]"
                    }`}>
                      <MessageText text={m.text} />
                      {!!m.links?.length && (
                        <div className="flex flex-wrap gap-1 mt-2">
                          {m.links.map((l) => (
                            <button key={l.to} type="button" onClick={() => openLink(l.to)}
                                    className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-surface border border-[color:var(--role-accent-tint)] text-role hover:bg-[var(--role-accent-soft)]">
                              {l.label.startsWith("Open ") ? l.label : `Open ${l.label}`}
                            </button>
                          ))}
                        </div>
                      )}
                      {actionsOf(m).map((a) => (
                        <ActionCard key={a.id} a={a} busy={busy} onDecide={(d) => resolveAction(m, a, d)} />
                      ))}
                      {!!m.agents?.length && (
                        <div className="flex flex-wrap gap-1 mt-1.5">
                          {m.agents.map((ag) => (
                            <span key={ag} className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-[var(--role-accent-soft)] text-role">
                              <Bot className="w-2.5 h-2.5" aria-hidden="true" />{ag}
                            </span>
                          ))}
                        </div>
                      )}
                      {(m.mode || m.guardrails?.length) && (
                        <div className="flex flex-wrap items-center gap-1 mt-1.5">
                          <ModeBadge mode={m.mode} />
                          {[...new Set((m.guardrails ?? []).map((f) => FLAG_LABEL[f]).filter(Boolean))].map((l) => (
                            <span key={l} className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-surface border border-[color:var(--line)] text-ink-2">
                              <ShieldCheck className="w-2.5 h-2.5" aria-hidden="true" />{l}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                ),
              )}

              {busy && (
                <div className="flex gap-2 items-center text-xs text-ink-2" role="status">
                  <span className="w-7 h-7 rounded-full bg-[var(--role-accent-soft)] text-role flex items-center justify-center"><Bot className="w-4 h-4" /></span>
                  <span className="px-3 py-2 rounded-2xl bg-surface-2 border border-[color:var(--line)] inline-flex items-center gap-1.5">
                    {status?.mode === "agents" ? "CareBot's agents are working" : "CareBot is thinking"}
                    <span className="inline-flex gap-0.5" aria-hidden="true">
                      {[0, 1, 2].map((i) => (
                        <span key={i} className="w-1 h-1 rounded-full bg-[var(--role-accent)] animate-bounce" style={{ animationDelay: `${i * 120}ms` }} />
                      ))}
                    </span>
                  </span>
                </div>
              )}

              {!busy && suggestions.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pl-9">
                  {suggestions.map((s) => (
                    <button key={s} type="button" onClick={() => send(s)}
                            className="px-2.5 py-1 rounded-full text-xs font-semibold border border-[color:var(--role-accent-tint)] text-role bg-surface hover:bg-[var(--role-accent-soft)]">
                      {s}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Composer */}
            <div className="shrink-0 border-t border-[color:var(--line)] p-2.5 bg-surface">
              <div className="flex items-end gap-2 rounded-2xl border border-[color:var(--line-strong)] bg-surface-2 px-3 py-1.5 focus-within:border-[var(--role-accent)]">
                <textarea
                  ref={inputRef}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value.slice(0, MAX_CHARS))}
                  onKeyDown={onKey}
                  rows={1}
                  placeholder="Type a message…"
                  aria-label="Message the assistant"
                  className="chat-input flex-1 text-[13px] text-ink placeholder:text-[color:var(--ink-muted)] outline-none max-h-24"
                  style={{ fieldSizing: "content" } as CSSProperties}
                />
                <button type="button" onClick={() => send(draft)} disabled={busy || !draft.trim()}
                        className="mb-0.5 w-8 h-8 rounded-full bg-[#0B9B6C] text-white flex items-center justify-center disabled:opacity-40 hover:bg-[#077D57] shrink-0"
                        aria-label="Send message">
                  {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <SendHorizontal className="w-4 h-4" />}
                </button>
              </div>
              <div className="flex items-center justify-between mt-1.5 px-1 text-[10px] text-[color:var(--ink-muted)]">
                <span className="inline-flex items-center gap-1"><Info className="w-3 h-3" /> Decision support · no doses or diagnoses</span>
                <span>{draft.length}/{MAX_CHARS}</span>
              </div>
            </div>
          </motion.section>
        )}
      </AnimatePresence>

    </>
  );
}
