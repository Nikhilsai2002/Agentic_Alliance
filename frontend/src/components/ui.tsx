import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { Band } from "../types";

/* ---------------------------------------------------------------- page scaffolding */
export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-header">
      <div>
        <h1>{title}</h1>
        {subtitle && <p className="muted">{subtitle}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </div>
  );
}

export function Loading({ label = "Loading…" }: { label?: string }) {
  return <div className="skeleton" aria-busy="true">{label}</div>;
}

export function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="error-box" role="alert">
      <strong>Something went wrong.</strong> {message}
      {onRetry && <button className="btn small" onClick={onRetry}>Retry</button>}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <strong>{title}</strong>
      {children && <div className="muted">{children}</div>}
    </div>
  );
}

export function Section({ title, actions, children, tour, id }: { title: string; actions?: ReactNode; children: ReactNode; tour?: string; id?: string }) {
  return (
    <section className="card section" data-tour={tour} id={id}>
      <div className="section-head">
        <h2>{title}</h2>
        {actions}
      </div>
      {children}
    </section>
  );
}

/* ---------------------------------------------------------------- KPIs */
/** KPI card. With `to`, the whole card is a link to the page (and filters) behind the number. */
export function Kpi({ label, value, hint, tone, to }: { label: string; value: ReactNode; hint?: string; tone?: "alert" | "warn" | "ok"; to?: string }) {
  const body = (
    <>
      <div className="kpi-value">{value}</div>
      <div className="kpi-label">{label}</div>
      {hint && <div className="kpi-hint">{hint}</div>}
      {to && <div className="kpi-go" aria-hidden="true">View →</div>}
    </>
  );
  if (!to) return <div className={`kpi ${tone ?? ""}`}>{body}</div>;
  return (
    <Link to={to} className={`kpi kpi-link ${tone ?? ""}`} aria-label={`${label}: ${typeof value === "string" || typeof value === "number" ? value : ""}. View details`}>
      {body}
    </Link>
  );
}

export function KpiRow({ children }: { children: ReactNode }) {
  return <div className="kpi-row" data-tour="kpis">{children}</div>;
}

/* ---------------------------------------------------------------- badges (never colour alone) */
const BAND_ICON: Record<Band, string> = { HIGH: "▲", MEDIUM: "◆", LOW: "▼" };

export function RiskBadge({ band, probability }: { band: Band | null | undefined; probability?: number }) {
  if (!band) return <span className="badge neutral">Not scored</span>;
  return (
    <span className={`badge band-${band.toLowerCase()}`}>
      <span aria-hidden="true">{BAND_ICON[band]}</span> {band.charAt(0) + band.slice(1).toLowerCase()}
      {probability != null && <span className="badge-num">{(probability * 100).toFixed(1)}%</span>}
    </span>
  );
}

const STATUS_TONE: Record<string, string> = {
  COMPLETED: "ok", RESOLVED: "ok", APPROVED: "ok", MODIFIED: "ok", ASSIGNED: "info",
  IN_PROGRESS: "info", AWAITING_APPROVAL: "warn", PENDING: "warn", RECOMMENDED: "warn",
  OVERDUE: "alert", ESCALATED: "alert", OPEN: "alert", REJECTED: "neutral", CANCELLED: "neutral",
  FIT_FOR_DISCHARGE: "ok", NOT_ASSESSED: "warn", DISCHARGE_POSTPONED: "warn",
  NOT_FIT_FOR_DISCHARGE: "alert", ADMITTED: "info", DISCHARGED: "neutral",
  "UNDER REVIEW": "warn", DONE: "ok", NOT_STARTED: "warn", NA: "neutral", BLOCKED: "alert",
};
const STATUS_ICON: Record<string, string> = { ok: "✓", info: "•", warn: "◷", alert: "!", neutral: "–" };

export function StatusChip({ status, label }: { status: string; label?: string }) {
  const tone = STATUS_TONE[status.toUpperCase()] ?? "neutral";
  const text = label ?? status.toLowerCase().replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
  return (
    <span className={`chip-status ${tone}`}>
      <span aria-hidden="true">{STATUS_ICON[tone]}</span> {text}
    </span>
  );
}

export function SeverityChip({ severity }: { severity: "RED" | "AMBER" | "GREEN" }) {
  const icon = { RED: "⛔", AMBER: "⚠", GREEN: "✓" }[severity];
  return <span className={`sev sev-${severity.toLowerCase()}`}><span aria-hidden="true">{icon}</span> {severity}</span>;
}

export function Synthetic() {
  return <span className="badge-synthetic" title="Synthetic demo record">Synthetic</span>;
}

/* ---------------------------------------------------------------- tabs */
export function Tabs({ tabs, active, onChange }: { tabs: { id: string; label: string; count?: number }[]; active: string; onChange: (id: string) => void }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => (
        <button key={t.id} role="tab" aria-selected={active === t.id} className={active === t.id ? "tab active" : "tab"}
                onClick={() => onChange(t.id)}>
          {t.label}{t.count != null && <span className="tab-count">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

/* ---------------------------------------------------------------- dialog */
export function Dialog({ title, open, onClose, children, footer }: { title: string; open: boolean; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className="dialog" onClose={onClose} aria-labelledby="dialog-title">
      <div className="dialog-head">
        <h2 id="dialog-title">{title}</h2>
        <button className="btn ghost" onClick={onClose} aria-label="Close">✕</button>
      </div>
      <div className="dialog-body">{children}</div>
      {footer && <div className="dialog-foot">{footer}</div>}
    </dialog>
  );
}

/* ---------------------------------------------------------------- toasts */
interface Toast { id: number; kind: "ok" | "error"; text: string }
const ToastCtx = createContext<(kind: Toast["kind"], text: string) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((kind: Toast["kind"], text: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, kind, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "error" ? 7000 : 4000);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`} role={t.kind === "error" ? "alert" : "status"}>{t.text}</div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export const useToast = () => useContext(ToastCtx);

/* ---------------------------------------------------------------- form bits */
export function Field({ label, children, hint, error }: { label: string; children: ReactNode; hint?: string; error?: string | null }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small className="muted">{hint}</small>}
      {error && <small className="error-text">{error}</small>}
    </label>
  );
}

/* ---------------------------------------------------------------- charts
   Palette validated with the dataviz validator (light surface): series-1 emerald #059669,
   series-2 blue #257de0 — all checks pass. Every bar still carries a visible value label
   and each chart has a table view next to it. */
export interface BarDatum { label: string; value: number | null; note?: string }

export function BarChart({ data, format, max, ariaLabel }: { data: BarDatum[]; format: (v: number) => string; max?: number; ariaLabel: string }) {
  const top = max ?? Math.max(0.0001, ...data.map((d) => d.value ?? 0));
  return (
    <div className="hbar" role="img" aria-label={ariaLabel}>
      {data.map((d) => (
        <div className="hbar-row" key={d.label} tabIndex={0}>
          <span className="hbar-label">{d.label}</span>
          <span className="hbar-track">
            {d.value != null && (
              <span className="hbar-fill s1" style={{ width: `${Math.max(1, (d.value / top) * 100)}%` }} />
            )}
          </span>
          <span className="hbar-value">{d.value == null ? "no data" : format(d.value)}</span>
          <span className="tooltip" role="tooltip">
            <strong>{d.label}</strong>: {d.value == null ? "no data" : format(d.value)}{d.note ? ` · ${d.note}` : ""}
          </span>
        </div>
      ))}
    </div>
  );
}

export function PairedBarChart({ data, seriesNames, format, ariaLabel }: {
  data: { label: string; a: number | null; b: number | null; note?: string }[];
  seriesNames: [string, string];
  format: (v: number) => string;
  ariaLabel: string;
}) {
  const top = Math.max(0.0001, ...data.flatMap((d) => [d.a ?? 0, d.b ?? 0]));
  return (
    <div role="img" aria-label={ariaLabel}>
      <div className="legend">
        <span><i className="swatch s1" /> {seriesNames[0]}</span>
        <span><i className="swatch s2" /> {seriesNames[1]}</span>
      </div>
      <div className="hbar">
        {data.map((d) => (
          <div className="hbar-group" key={d.label} tabIndex={0}>
            <span className="hbar-label">{d.label}</span>
            <div className="hbar-pair">
              {([["a", "s1"], ["b", "s2"]] as const).map(([k, cls]) => (
                <div className="hbar-line" key={k}>
                  <span className="hbar-track">
                    {d[k] != null && <span className={`hbar-fill ${cls}`} style={{ width: `${Math.max(1, ((d[k] as number) / top) * 100)}%` }} />}
                  </span>
                  <span className="hbar-value">{d[k] == null ? "no data" : format(d[k] as number)}</span>
                </div>
              ))}
            </div>
            <span className="tooltip" role="tooltip">
              <strong>{d.label}</strong> · {seriesNames[0]}: {d.a == null ? "—" : format(d.a)} · {seriesNames[1]}: {d.b == null ? "—" : format(d.b)}
              {d.note ? ` · ${d.note}` : ""}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
