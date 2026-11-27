import type { ReactNode } from "react";
import {
  Button,
  EmptyState,
  ErrorState,
  KpiCard,
  Modal,
  RiskBadge,
  SeverityChip,
  Skeleton,
  StatusChip,
  SyntheticBadge,
  Tabs,
  ToastProvider,
  useToast,
} from "./ds";

export { RiskBadge, SeverityChip, StatusChip, Tabs, ToastProvider, useToast };

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 mb-5">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight text-ink m-0">{title}</h1>
        {subtitle && <p className="text-sm text-ink-2 mt-1 m-0 max-w-3xl">{subtitle}</p>}
      </div>
      {actions && <div className="flex items-center gap-2 flex-wrap">{actions}</div>}
    </div>
  );
}

export function Loading({ label = "Loading…" }: { label?: string }) {
  return <Skeleton className="h-28 w-full" label={label} />;
}

export function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return <ErrorState message={message} onRetry={onRetry} />;
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return <EmptyState title={title} description={children} />;
}

export function Section({
  title,
  actions,
  children,
  tour,
  id,
}: {
  title: string;
  actions?: ReactNode;
  children: ReactNode;
  tour?: string;
  id?: string;
}) {
  return (
    <section
      id={id}
      data-tour={tour}
      className="rounded-2xl bg-surface border border-[color:var(--line)] shadow-soft p-4 sm:p-5 mb-4 min-w-0"
    >
      <div className="flex items-center justify-between gap-3 flex-wrap mb-3">
        <h2 className="text-base font-bold text-ink m-0">{title}</h2>
        {actions}
      </div>
      {children}
    </section>
  );
}

export function Kpi({
  label,
  value,
  hint,
  tone,
  to,
}: {
  label: string;
  value: ReactNode;
  hint?: string;
  tone?: "alert" | "warn" | "ok";
  to?: string;
}) {
  const num = typeof value === "number" ? value : undefined;
  return <KpiCard label={label} value={value} numericValue={num} hint={hint} tone={tone} to={to} />;
}

export function KpiRow({ children }: { children: ReactNode }) {
  return (
    <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3 mb-4" data-tour="kpis">
      {children}
    </div>
  );
}

export function Synthetic() {
  return <SyntheticBadge />;
}

export function Dialog({
  title,
  open,
  onClose,
  children,
  footer,
}: {
  title: string;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <Modal title={title} open={open} onClose={onClose} footer={footer}>
      {children}
    </Modal>
  );
}

export function Field({
  label,
  children,
  hint,
  error,
}: {
  label: string;
  children: ReactNode;
  hint?: string;
  error?: string | null;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small className="muted">{hint}</small>}
      {error && <small className="error-text">{error}</small>}
    </label>
  );
}

export interface BarDatum {
  label: string;
  value: number | null;
  note?: string;
}

export function BarChart({
  data,
  format,
  max,
  ariaLabel,
}: {
  data: BarDatum[];
  format: (v: number) => string;
  max?: number;
  ariaLabel: string;
}) {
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
            <strong>{d.label}</strong>: {d.value == null ? "no data" : format(d.value)}
            {d.note ? ` · ${d.note}` : ""}
          </span>
        </div>
      ))}
    </div>
  );
}

export function PairedBarChart({
  data,
  seriesNames,
  format,
  ariaLabel,
}: {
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
                    {d[k] != null && (
                      <span className={`hbar-fill ${cls}`} style={{ width: `${Math.max(1, ((d[k] as number) / top) * 100)}%` }} />
                    )}
                  </span>
                  <span className="hbar-value">{d[k] == null ? "no data" : format(d[k] as number)}</span>
                </div>
              ))}
            </div>
            <span className="tooltip" role="tooltip">
              <strong>{d.label}</strong> · {seriesNames[0]}: {d.a == null ? "—" : format(d.a)} · {seriesNames[1]}:{" "}
              {d.b == null ? "—" : format(d.b)}
              {d.note ? ` · ${d.note}` : ""}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export { Button };
