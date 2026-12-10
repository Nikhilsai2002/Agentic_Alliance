/**
 * Floating staff assistant. Mounted once in the app shell (outside <Routes>), so it stays
 * open and keeps its conversation while the user moves between screens. The conversation
 * also survives a page reload (sessionStorage, per user).
 *
 * All guardrails are enforced on the server (/api/assistant); this component only shows
 * what the server decided: mode (AI / rules / blocked), which guardrails fired, and links.
 */
import { AnimatePresence, motion } from "framer-motion";
import { Bot, ChevronDown, Info, Loader2, MessageCircle, RotateCcw, SendHorizontal, ShieldCheck, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { useNavigate } from "react-router-dom";
import { AI_FEATURES_CHANGED, ApiError, api, errorText, useAiFeatures } from "../api";
import type { User } from "../auth";
import { useTheme } from "../theme";

const MAX_CHARS = 1000;

interface Link { label: string; to: string }
interface Msg {
  id: number | string;
  sender: "user" | "assistant";
  text: string;
  mode?: "ai" | "rules" | "blocked" | "error";
  links?: Link[];
  guardrails?: string[];
  /** A prepared action (e.g. WhatsApp reminders) that runs only when the user confirms. */
  action?: { type: string; count: number; label: string; state: "pending" | "sent" | "cancelled" | "expired" };
}
interface Status {
  mode: "ai" | "rules";
  model: string | null;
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

type ActionState = NonNullable<Msg["action"]>["state"];

function setActionState(messages: Msg[], id: Msg["id"], state: ActionState): Msg[] {
  return messages.map((x) => (x.id === id && x.action ? { ...x, action: { ...x.action, state } } : x));
}

/** After a typed confirm/cancel, the most recent pending action is the one resolved. */
function markPending(messages: Msg[], state: ActionState | null): Msg[] {
  if (!state) return messages;
  const last = [...messages].reverse().find((x) => x.action?.state === "pending");
  return last ? setActionState(messages, last.id, state) : messages;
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
  // Admin → AI Governance: the assistant exists only for roles ticked for it
  const access = useAiFeatures();
  const allowed = !!access.data?.features.assistant;
  const { open, messages, conversationId } = state;

  useEffect(() => {
    sessionStorage.setItem(storageKey(user), JSON.stringify(state));
  }, [state, user]);

  useEffect(() => {
    if (!open || status || !allowed) return;
    api<Status>("/api/assistant/status").then(setStatus).catch(() => {});
  }, [open, status, allowed]);

  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 50);
  }, [open]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: reducedMotion ? "auto" : "smooth" });
  }, [messages.length, busy, open, reducedMotion]);

  const setOpen = (o: boolean) => setState((s) => ({ ...s, open: o }));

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
        // Access was removed while the widget was open: re-check, which hides it
        if (e instanceof ApiError && e.code === "ai_feature_disabled") window.dispatchEvent(new Event(AI_FEATURES_CHANGED));
        const text = e instanceof ApiError && e.status === 429 ? e.message : errorText(e);
        setState((s) => ({ ...s, messages: [...s.messages, { id: `e${Date.now()}`, sender: "assistant", text, mode: "error" }] }));
      } finally {
        setBusy(false);
        setTimeout(() => inputRef.current?.focus(), 0);
      }
    },
    [busy, conversationId],
  );

  async function resolveAction(m: Msg, decision: "confirm" | "cancel") {
    if (busy) return;
    setBusy(true);
    const echo: Msg = { id: `u${Date.now()}`, sender: "user", text: decision === "confirm" ? m.action!.label : "Cancel" };
    setState((s) => ({ ...s, messages: [...s.messages, echo] }));
    try {
      const r = await api<{ message: Msg; suggestions: string[] }>(`/api/assistant/actions/${m.id}`, {
        method: "POST",
        body: JSON.stringify({ decision }),
      });
      setState((s) => ({
        ...s,
        messages: [...setActionState(s.messages, m.id, decision === "confirm" ? "sent" : "cancelled"), r.message],
        suggestions: r.suggestions ?? [],
      }));
    } catch (e) {
      const code = e instanceof ApiError ? e.code : "";
      const state = code === "action_sent" ? "sent" : code === "action_cancelled" ? "cancelled" : code === "action_expired" ? "expired" : null;
      setState((s) => ({
        ...s,
        messages: [...(state ? setActionState(s.messages, m.id, state) : s.messages),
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
  const awaitingConfirm = messages.some((m) => m.action?.state === "pending");
  const suggestions = awaitingConfirm ? [] : state.suggestions.length ? state.suggestions : status?.suggestions ?? [];
  const firstName = user.first_name || user.full_name.split(" ")[0];

  if (!allowed) return null;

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
            style={{ transformOrigin: "bottom right" }}
            className="fixed z-[65] bottom-24 right-2 left-2 sm:left-auto sm:right-5 sm:w-[390px] h-[min(620px,calc(100dvh-120px))] flex flex-col rounded-3xl overflow-hidden border border-[color:var(--line)] bg-surface text-ink shadow-glass"
          >
            {/* Header */}
            <header className="relative shrink-0 text-white bg-gradient-to-br from-[#0B9B6C] to-[#077D57] px-4 pt-4 pb-6">
              <div className="flex items-center gap-3">
                <span className="relative w-10 h-10 rounded-2xl bg-white/15 ring-1 ring-white/30 flex items-center justify-center">
                  <Bot className="w-5 h-5" aria-hidden="true" />
                  <span className="absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full bg-[#34D399] ring-2 ring-[#077D57]" aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="font-extrabold text-[15px] leading-tight">CareGuard Assistant</div>
                  <div className="text-[11px] text-white/85 truncate">
                    {status ? "Online" : "Connecting…"}
                  </div>
                </div>
                <button type="button" onClick={() => setShowInfo((v) => !v)} className="p-1.5 rounded-lg hover:bg-white/15" aria-label="How the assistant is protected" title="Guardrails">
                  <ShieldCheck className="w-4 h-4" />
                </button>
                <button type="button" onClick={newChat} className="p-1.5 rounded-lg hover:bg-white/15" aria-label="Start a new chat" title="New chat">
                  <RotateCcw className="w-4 h-4" />
                </button>
                <button type="button" onClick={() => setOpen(false)} className="p-1.5 rounded-lg hover:bg-white/15" aria-label="Minimise assistant" title="Minimise">
                  <ChevronDown className="w-4 h-4" />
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
                  Hi {firstName}! I'm the CareGuard assistant. I can look up patients, workload, beds and the risk model, limited to what your role can see.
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
                      {m.action && (
                        m.action.state === "pending" ? (
                          <div className="flex flex-wrap gap-1.5 mt-2.5" role="group" aria-label="Confirm action">
                            <button type="button" disabled={busy} onClick={() => resolveAction(m, "confirm")}
                                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-bold text-white bg-[#0B9B6C] hover:bg-[#077D57] disabled:opacity-50">
                              <SendHorizontal className="w-3.5 h-3.5" /> Confirm: {m.action.label}
                            </button>
                            <button type="button" disabled={busy} onClick={() => resolveAction(m, "cancel")}
                                    className="px-3 py-1.5 rounded-full text-xs font-semibold border border-[color:var(--line-strong)] bg-surface text-ink hover:bg-surface-2 disabled:opacity-50">
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <div className="mt-2 text-[11px] font-semibold text-ink-2">
                            {{ sent: "✓ Sent after your confirmation", cancelled: "Cancelled: nothing was sent", expired: "Expired: ask again to prepare a new list" }[m.action.state]}
                          </div>
                        )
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
                    Assistant is thinking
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

      {/* Launcher: always visible, bottom-right, on every screen */}
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-label={open ? "Close assistant" : "Open CareGuard assistant"}
        title={open ? "Close assistant" : "Ask CareGuard Assistant"}
        className="fixed z-[66] bottom-5 right-5 w-14 h-14 rounded-full text-white bg-gradient-to-br from-[#10B981] to-[#077D57] shadow-[0_10px_30px_rgba(11,155,108,0.45)] flex items-center justify-center hover:scale-105 active:scale-95 transition-transform focus:outline-none focus-visible:ring-4 focus-visible:ring-[var(--role-accent-tint)]"
      >
        {open ? <X className="w-6 h-6" /> : <MessageCircle className="w-6 h-6" />}
        {!open && <span className="absolute top-1 right-1 w-3 h-3 rounded-full bg-[#34D399] ring-2 ring-white" aria-hidden="true" />}
      </button>
    </>
  );
}
