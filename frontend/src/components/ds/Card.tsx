import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { motion } from "framer-motion";
import { AlertTriangle, ArrowRight, Inbox, RefreshCw, TrendingDown, TrendingUp } from "lucide-react";
import { useTheme } from "../../theme";
import { Button } from "./Button";

export function Card({
  children,
  className = "",
  gradientBorder = false,
  glass = false,
  hoverLift = false,
  id,
  tour,
}: {
  children: ReactNode;
  className?: string;
  gradientBorder?: boolean;
  glass?: boolean;
  hoverLift?: boolean;
  id?: string;
  tour?: string;
}) {
  const base = glass
    ? "bg-[var(--surface-glass)] backdrop-blur-md border border-white/20 dark:border-white/10 shadow-glass"
    : "bg-surface border border-[color:var(--line)] shadow-soft";
  const lift = hoverLift ? "transition-all duration-200 hover:-translate-y-0.5 hover:shadow-lift" : "";
  if (gradientBorder) {
    return (
      <div
        id={id}
        data-tour={tour}
        className={`rounded-2xl p-[1px] bg-[image:var(--brand-gradient)] shadow-soft min-w-0 ${lift} ${className}`}
      >
        <div className="rounded-[calc(1rem-1px)] bg-surface p-4 h-full min-w-0">{children}</div>
      </div>
    );
  }
  return (
    <section id={id} data-tour={tour} className={`rounded-2xl p-4 min-w-0 ${base} ${lift} ${className}`}>
      {children}
    </section>
  );
}

function AnimatedNumber({ target }: { target: number }) {
  const { reducedMotion } = useTheme();
  const [val, setVal] = useState(reducedMotion ? target : 0);

  useEffect(() => {
    if (reducedMotion) {
      setVal(target);
      return;
    }
    const start = performance.now();
    const duration = 450;
    let raf = 0;
    const step = (now: number) => {
      const p = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      setVal(target * eased);
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, reducedMotion]);

  const isInt = Number.isInteger(target);
  return <>{isInt ? Math.round(val).toLocaleString("en-IN") : val.toFixed(1)}</>;
}

function Sparkline({ points, tone }: { points: number[]; tone?: "alert" | "warn" | "ok" }) {
  if (points.length < 2) return null;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const w = 72;
  const h = 24;
  const coords = points
    .map((v, i) => {
      const x = (i / (points.length - 1)) * w;
      const y = h - 3 - ((v - min) / span) * (h - 6);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const stroke =
    tone === "alert" ? "#D92D20" : tone === "warn" ? "#F79009" : tone === "ok" ? "#12B76A" : "var(--role-accent)";
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true" className="shrink-0">
      <polyline fill="none" stroke={stroke} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" points={coords} />
    </svg>
  );
}

export interface KpiCardProps {
  label: string;
  value: ReactNode;
  numericValue?: number;
  hint?: string;
  delta?: { value: string; positive?: boolean };
  sparkline?: number[];
  icon?: ReactNode;
  tone?: "alert" | "warn" | "ok";
  hero?: boolean;
  to?: string;
}

export function KpiCard({
  label,
  value,
  numericValue,
  hint,
  delta,
  sparkline,
  icon,
  tone,
  hero = false,
  to,
}: KpiCardProps) {
  const { reducedMotion } = useTheme();
  const topBorder =
    tone === "alert"
      ? "border-t-[#D92D20]"
      : tone === "warn"
      ? "border-t-[#F79009]"
      : tone === "ok"
      ? "border-t-[#12B76A]"
      : "border-t-[var(--role-accent)]";

  const content = (
    <div className="flex flex-col justify-between h-full gap-2">
      <div className="flex items-start justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wider text-ink-2">{label}</span>
        {icon && (
          <span className="p-1.5 rounded-xl bg-role-soft text-role shrink-0" aria-hidden="true">
            {icon}
          </span>
        )}
      </div>
      <div className="flex items-end justify-between gap-2">
        <div>
          <div className="text-2xl sm:text-3xl font-extrabold tabular-nums tracking-tight text-ink">
            {numericValue != null ? <AnimatedNumber target={numericValue} /> : value}
          </div>
          {delta && (
            <div
              className={`inline-flex items-center gap-1 text-xs font-semibold mt-1 ${
                delta.positive ? "text-[var(--green-text)]" : "text-[var(--red-text)]"
              }`}
            >
              {delta.positive ? <TrendingUp className="w-3.5 h-3.5" aria-hidden="true" /> : <TrendingDown className="w-3.5 h-3.5" aria-hidden="true" />}
              <span>{delta.value}</span>
            </div>
          )}
        </div>
        {sparkline && <Sparkline points={sparkline} tone={tone} />}
      </div>
      {(hint || to) && (
        <div className="flex items-center justify-between gap-2 pt-1 border-t border-[color:var(--line)]/60">
          <span className="text-xs text-[var(--ink-muted)] truncate">{hint ?? ""}</span>
          {to && (
            <span className="inline-flex items-center gap-1 text-xs font-semibold text-role shrink-0">
              View <ArrowRight className="w-3 h-3" aria-hidden="true" />
            </span>
          )}
        </div>
      )}
    </div>
  );

  const wrapperCls = hero
    ? "rounded-2xl p-[1.5px] bg-[image:var(--brand-gradient)] shadow-soft hover:shadow-lift transition-all duration-200 hover:-translate-y-0.5"
    : `rounded-2xl bg-surface border border-[color:var(--line)] border-t-[3px] ${topBorder} p-4 shadow-soft ${
        to ? "hover:shadow-lift hover:border-role transition-all duration-200 hover:-translate-y-0.5" : ""
      }`;

  const inner = hero ? <div className="rounded-[calc(1rem-1.5px)] bg-surface p-4 h-full">{content}</div> : content;

  if (to) {
    return (
      <motion.div
        initial={reducedMotion ? false : { opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.28 }}
        className="h-full"
      >
        <Link
          to={to}
          className={`block h-full no-underline text-inherit ${wrapperCls}`}
          aria-label={`${label}: ${typeof value === "string" || typeof value === "number" ? value : ""}. View details`}
        >
          {inner}
        </Link>
      </motion.div>
    );
  }

  return (
    <motion.div
      initial={reducedMotion ? false : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.28 }}
      className={wrapperCls}
    >
      {inner}
    </motion.div>
  );
}

export function Skeleton({ className = "h-24 w-full", label }: { className?: string; label?: string }) {
  return (
    <div
      className={`rounded-2xl bg-surface-2 animate-pulse border border-[color:var(--line)] flex items-center justify-center text-xs text-ink-2 ${className}`}
      aria-busy="true"
      aria-label={label ?? "Loading"}
    >
      {label}
    </div>
  );
}

export function DashboardSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading dashboard">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-28" />
        ))}
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Skeleton className="h-64" />
        <Skeleton className="h-64" />
      </div>
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
  icon,
}: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <div className="rounded-2xl border border-dashed border-[color:var(--line-strong)] bg-surface-2/60 p-8 text-center flex flex-col items-center justify-center gap-2">
      <div className="w-10 h-10 rounded-xl bg-surface border border-[color:var(--line)] flex items-center justify-center text-ink-2">
        {icon ?? <Inbox className="w-5 h-5" aria-hidden="true" />}
      </div>
      <strong className="text-sm font-semibold text-ink">{title}</strong>
      {description && <div className="text-xs text-ink-2 max-w-md">{description}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div
      role="alert"
      className="rounded-2xl border border-[var(--red-border)] bg-[var(--red-soft)] text-[var(--red-text)] p-4 flex items-center justify-between gap-3 flex-wrap"
    >
      <div className="flex items-center gap-2.5">
        <AlertTriangle className="w-5 h-5 shrink-0" aria-hidden="true" />
        <div>
          <strong className="text-sm font-semibold">Unable to load data.</strong>{" "}
          <span className="text-sm">{message}</span>
        </div>
      </div>
      {onRetry && (
        <Button size="sm" variant="secondary" icon={<RefreshCw className="w-3.5 h-3.5" />} onClick={onRetry}>
          Retry
        </Button>
      )}
    </div>
  );
}
