import type { ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import { Button, DateRangePicker, type DateRangeValue } from "./ds";
import type { Department } from "../types";

export function DashboardToolbar({
  range,
  onRangeChange,
  departmentId,
  onDepartmentChange,
  departments,
  lastUpdated,
  onRefresh,
  extra,
}: {
  range: DateRangeValue;
  onRangeChange: (next: DateRangeValue) => void;
  departmentId?: string;
  onDepartmentChange?: (id: string) => void;
  departments?: Department[] | null;
  lastUpdated: Date | null;
  onRefresh: () => void;
  extra?: ReactNode;
}) {
  return (
    <div className="rounded-2xl bg-surface border border-[color:var(--line)] shadow-soft px-4 py-3 mb-5 flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <DateRangePicker value={range} onChange={onRangeChange} />
        {onDepartmentChange && departments && (
          <select
            aria-label="Filter by department"
            value={departmentId ?? ""}
            onChange={(e) => onDepartmentChange(e.target.value)}
            className="px-3 py-1.5 text-xs font-semibold rounded-xl border border-[color:var(--line-strong)] bg-surface text-ink"
          >
            <option value="">All departments</option>
            {departments
              .filter((d) => d.is_active)
              .map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
          </select>
        )}
        {extra}
      </div>
      <div className="flex items-center gap-3 text-xs text-ink-2">
        {lastUpdated && (
          <span className="tabular-nums" aria-live="polite">
            Last updated{" "}
            {lastUpdated.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
            {" · auto-refresh 30s"}
          </span>
        )}
        <Button size="sm" variant="secondary" icon={<RefreshCw className="w-3.5 h-3.5" />} onClick={onRefresh}>
          Refresh
        </Button>
      </div>
    </div>
  );
}
