import type { ReactNode } from "react";
import * as RadixTooltip from "@radix-ui/react-tooltip";
import {
  AlertCircle,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  FlaskConical,
  Minus,
  ShieldAlert,
} from "lucide-react";
import type { Band } from "../../types";
import { useTheme } from "../../theme";

const BAND_META: Record<Band, { cls: string; icon: ReactNode; label: string }> = {
  HIGH: {
    cls: "bg-[var(--red-soft)] text-[var(--red-text)] border-[var(--red-border)]",
    icon: <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />,
    label: "High",
  },
  MEDIUM: {
    cls: "bg-[var(--amber-soft)] text-[var(--amber-text)] border-[var(--amber-border)]",
    icon: <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />,
    label: "Medium",
  },
  LOW: {
    cls: "bg-[var(--green-soft)] text-[var(--green-text)] border-[var(--green-border)]",
    icon: <ArrowDownRight className="w-3.5 h-3.5" aria-hidden="true" />,
    label: "Low",
  },
};

export function RiskBadge({ band, probability }: { band: Band | null | undefined; probability?: number }) {
  if (!band) {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-surface-2 text-ink-2 border border-[color:var(--line)]"
            title="Risk appears after the doctor selects Evaluate for discharge">
        <Minus className="w-3 h-3" aria-hidden="true" /> Awaiting evaluation
      </span>
    );
  }
  const m = BAND_META[band];
  return (
    <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold border whitespace-nowrap ${m.cls}`}>
      {m.icon}
      <span>{m.label}</span>
      {probability != null && <span className="tabular-nums font-bold ml-0.5">{(probability * 100).toFixed(1)}%</span>}
    </span>
  );
}

const STATUS_TONE: Record<string, "ok" | "info" | "warn" | "alert" | "neutral"> = {
  COMPLETED: "ok",
  RESOLVED: "ok",
  APPROVED: "ok",
  MODIFIED: "ok",
  FIT_FOR_DISCHARGE: "ok",
  DONE: "ok",
  DELIVERED: "ok",
  READ: "ok",
  GRANTED: "ok",
  ASSIGNED: "info",
  IN_PROGRESS: "info",
  ADMITTED: "info",
  SENT: "info",
  BOOKED: "info",
  AWAITING_APPROVAL: "warn",
  PENDING: "warn",
  RECOMMENDED: "warn",
  NOT_ASSESSED: "warn",
  DISCHARGE_POSTPONED: "warn",
  "UNDER REVIEW": "warn",
  NOT_STARTED: "warn",
  OVERDUE: "alert",
  ESCALATED: "alert",
  READMITTED: "alert",
  OPEN: "alert",
  NOT_FIT_FOR_DISCHARGE: "alert",
  BLOCKED: "alert",
  FAILED: "alert",
  MISSED: "alert",
  REVOKED: "alert",
  REJECTED: "neutral",
  CANCELLED: "neutral",
  DISCHARGED: "neutral",
  CLOSED: "neutral",
  NA: "neutral",
};

const TONE_CLS = {
  ok: "bg-[var(--green-soft)] text-[var(--green-text)] border-[var(--green-border)]",
  info: "bg-[var(--info-soft)] text-[var(--info)] border-[var(--info-border)]",
  warn: "bg-[var(--amber-soft)] text-[var(--amber-text)] border-[var(--amber-border)]",
  alert: "bg-[var(--red-soft)] text-[var(--red-text)] border-[var(--red-border)]",
  neutral: "bg-surface-2 text-ink-2 border-[color:var(--line)]",
};

function ToneIcon({ tone }: { tone: "ok" | "info" | "warn" | "alert" | "neutral" }) {
  if (tone === "ok") return <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
  if (tone === "warn") return <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
  if (tone === "alert") return <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
  if (tone === "info") return <span className="w-2 h-2 rounded-full bg-current shrink-0" aria-hidden="true" />;
  return <Minus className="w-3 h-3 shrink-0" aria-hidden="true" />;
}

export function StatusChip({ status, label }: { status: string; label?: string }) {
  const tone = STATUS_TONE[status.toUpperCase()] ?? "neutral";
  const text = label ?? status.toLowerCase().replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
  return (
    <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold border whitespace-nowrap ${TONE_CLS[tone]}`}>
      <ToneIcon tone={tone} />
      <span>{text}</span>
    </span>
  );
}

export function SeverityChip({ severity }: { severity: "RED" | "AMBER" | "GREEN" }) {
  const map = {
    RED: { cls: "bg-[#D92D20] text-white border-[#D92D20]", icon: <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" /> },
    AMBER: { cls: "bg-[#F79009] text-slate-950 border-[#F79009]", icon: <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" /> },
    GREEN: { cls: "bg-[#12B76A] text-white border-[#12B76A]", icon: <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" /> },
  }[severity];
  return (
    <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold border whitespace-nowrap ${map.cls}`}>
      {map.icon}
      <span>{severity}</span>
    </span>
  );
}

export function SyntheticBadge({ label = "SYNTHETIC" }: { label?: string }) {
  return (
    <span
      title="Synthetic demo record"
      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold tracking-wide border border-dashed border-[color:var(--line-strong)] bg-surface-2 text-ink-2 whitespace-nowrap"
    >
      <FlaskConical className="w-3 h-3 text-brand-indigo" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

export function RiskRing({
  probability,
  band,
  timesBaseline,
  size = 96,
}: {
  probability: number;
  band: Band;
  timesBaseline?: number | null;
  size?: number;
}) {
  const { reducedMotion } = useTheme();
  const r = (size - 12) / 2;
  const circ = 2 * Math.PI * r;
  const clamped = Math.max(0.02, Math.min(1, probability));
  // Scale visually to 0.50 max calibrated prob so bars look meaningful without overstating probability
  const visualFill = Math.min(1, clamped / 0.45);
  const offset = circ * (1 - visualFill);
  const color = band === "HIGH" ? "#D92D20" : band === "MEDIUM" ? "#F79009" : "#12B76A";

  return (
    <div className="inline-flex items-center gap-3">
      <div className="relative inline-flex items-center justify-center" style={{ width: size, height: size }}>
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90" role="img" aria-label={`Risk probability ${(probability * 100).toFixed(1)} percent (${band})`}>
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--surface-2)" strokeWidth="8" />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke={color}
            strokeWidth="8"
            strokeLinecap="round"
            strokeDasharray={circ}
            strokeDashoffset={offset}
            style={{ transition: reducedMotion ? "none" : "stroke-dashoffset 0.5s ease-out" }}
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="text-lg font-extrabold tabular-nums text-ink leading-none">
            {(probability * 100).toFixed(1)}%
          </span>
          <span className="text-[10px] font-bold uppercase tracking-wider text-ink-2 mt-0.5">{band}</span>
        </div>
      </div>
      {timesBaseline != null && (
        <div className="text-xs">
          <div className="font-bold text-ink tabular-nums">{timesBaseline.toFixed(1)}× baseline</div>
          <div className="text-ink-2">30-day risk score</div>
        </div>
      )}
    </div>
  );
}

export interface RibbonSegment {
  day: number;
  status: "done" | "pending" | "overdue" | "future" | "milestone";
  label?: string;
}

export function ThirtyDayRibbon({
  daysElapsed = 0,
  segments,
  title = "30-day post-discharge care ribbon",
}: {
  daysElapsed?: number;
  segments?: RibbonSegment[];
  title?: string;
}) {
  const defaultMilestones: Record<number, string> = {
    1: "Day 1: Guide delivered",
    2: "Day 2: 48h check-in call",
    7: "Day 7: Follow-up visit",
    14: "Day 14: Mid-window check-in",
    30: "Day 30: Outcome verified",
  };
  const items: RibbonSegment[] =
    segments ??
    Array.from({ length: 30 }, (_, idx) => {
      const day = idx + 1;
      const milestone = defaultMilestones[day];
      if (day < daysElapsed) return { day, status: "done", label: milestone };
      if (day === Math.round(daysElapsed)) return { day, status: "milestone", label: milestone ?? `Day ${day} (today)` };
      return { day, status: milestone ? "milestone" : "future", label: milestone };
    });

  const colorMap: Record<RibbonSegment["status"], string> = {
    done: "bg-[#12B76A]",
    pending: "bg-[#F79009]",
    overdue: "bg-[#D92D20]",
    milestone: "bg-[image:var(--brand-gradient)] ring-2 ring-brand-indigo/30",
    future: "bg-surface-2",
  };

  return (
    <div className="space-y-2" aria-label={title}>
      <div className="flex items-center justify-between text-xs text-ink-2">
        <span className="font-semibold">{title}</span>
        <span className="tabular-nums">Day {Math.min(30, Math.max(0, Math.round(daysElapsed)))} of 30</span>
      </div>
      <div className="grid grid-cols-15 sm:grid-cols-30 gap-1" role="list">
        {items.map((s) => (
          <div
            key={s.day}
            role="listitem"
            title={s.label ? s.label : `Day ${s.day}`}
            className={`h-3 rounded-sm transition-all ${colorMap[s.status]}`}
          />
        ))}
      </div>
      <div className="flex items-center gap-4 flex-wrap text-[11px] text-ink-2">
        <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-[#12B76A]" /> Completed</span>
        <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-[image:var(--brand-gradient)]" /> Milestone (D2 / D7 / D14 / D30)</span>
        <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-[#F79009]" /> Pending</span>
        <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-[#D92D20]" /> Overdue</span>
      </div>
    </div>
  );
}

export function Tooltip({ content, children }: { content: ReactNode; children: ReactNode }) {
  return (
    <RadixTooltip.Provider delayDuration={180}>
      <RadixTooltip.Root>
        <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
        <RadixTooltip.Portal>
          <RadixTooltip.Content
            sideOffset={6}
            className="z-[90] rounded-xl bg-slate-900 text-white px-3 py-1.5 text-xs font-medium shadow-glass max-w-xs"
          >
            {content}
            <RadixTooltip.Arrow className="fill-slate-900" />
          </RadixTooltip.Content>
        </RadixTooltip.Portal>
      </RadixTooltip.Root>
    </RadixTooltip.Provider>
  );
}
