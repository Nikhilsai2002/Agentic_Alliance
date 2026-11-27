import { useState, type ReactNode } from "react";
import { BarChart3, Table as TableIcon } from "lucide-react";
import { Card } from "./Card";

/** Colour-blind-safe emerald & slate palette. */
export const CHART_PALETTE = ["#0B9B6C", "#243442", "#14B8A6", "#F79009", "#D92D20"] as const;

export function ChartCard({
  title,
  subtitle,
  actions,
  chart,
  table,
  footer,
  id,
  tour,
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  chart: ReactNode;
  table: ReactNode;
  footer?: ReactNode;
  id?: string;
  tour?: string;
}) {
  const [view, setView] = useState<"chart" | "table">("chart");
  return (
    <Card id={id} tour={tour} className="flex flex-col gap-3">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2 sm:gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-bold text-ink m-0 leading-snug">{title}</h2>
          {subtitle && <p className="text-xs text-ink-2 mt-0.5 m-0 leading-snug">{subtitle}</p>}
        </div>
        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          {actions}
          <div className="inline-flex rounded-xl border border-[color:var(--line-strong)] bg-surface-2 p-0.5" role="group" aria-label={`Switch ${title} view`}>
            <button
              type="button"
              aria-pressed={view === "chart"}
              onClick={() => setView("chart")}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors ${
                view === "chart" ? "bg-surface text-ink shadow-sm" : "text-ink-2 hover:text-ink"
              }`}
            >
              <BarChart3 className="w-3.5 h-3.5" aria-hidden="true" /> Chart
            </button>
            <button
              type="button"
              aria-pressed={view === "table"}
              onClick={() => setView("table")}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors ${
                view === "table" ? "bg-surface text-ink shadow-sm" : "text-ink-2 hover:text-ink"
              }`}
            >
              <TableIcon className="w-3.5 h-3.5" aria-hidden="true" /> Table
            </button>
          </div>
        </div>
      </div>
      <div>{view === "chart" ? chart : table}</div>
      {footer && <div className="text-xs text-ink-2 border-t border-[color:var(--line)]/60 pt-2">{footer}</div>}
    </Card>
  );
}
