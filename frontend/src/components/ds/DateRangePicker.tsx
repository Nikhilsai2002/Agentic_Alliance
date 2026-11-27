import { Calendar } from "lucide-react";

export type DatePreset = "7d" | "30d" | "90d" | "custom";

export interface DateRangeValue {
  preset: DatePreset;
  startDate: string;
  endDate: string;
}

export function dateRangeQuery(v: DateRangeValue): string {
  const qs = new URLSearchParams();
  if (v.preset === "custom") {
    if (v.startDate) qs.set("start_date", v.startDate);
    if (v.endDate) qs.set("end_date", v.endDate);
  } else {
    qs.set("days", v.preset === "7d" ? "7" : v.preset === "90d" ? "90" : "30");
  }
  return qs.toString();
}

export function DateRangePicker({
  value,
  onChange,
}: {
  value: DateRangeValue;
  onChange: (next: DateRangeValue) => void;
}) {
  const presets: { id: DatePreset; label: string }[] = [
    { id: "7d", label: "7d" },
    { id: "30d", label: "30d" },
    { id: "90d", label: "90d" },
    { id: "custom", label: "Custom" },
  ];

  return (
    <div className="inline-flex items-center gap-2 flex-wrap" role="group" aria-label="Date range filter">
      <div className="inline-flex items-center rounded-xl border border-[color:var(--line-strong)] bg-surface p-0.5">
        <span className="px-2 text-ink-2 hidden sm:inline-flex" aria-hidden="true">
          <Calendar className="w-3.5 h-3.5" />
        </span>
        {presets.map((p) => {
          const active = value.preset === p.id;
          return (
            <button
              key={p.id}
              type="button"
              aria-pressed={active}
              onClick={() => onChange({ ...value, preset: p.id })}
              className={`px-2.5 py-1 text-xs font-semibold rounded-lg transition-colors ${
                active ? "bg-[image:var(--role-gradient)] text-white" : "text-ink-2 hover:text-ink"
              }`}
            >
              {p.label}
            </button>
          );
        })}
      </div>
      {value.preset === "custom" && (
        <div className="inline-flex items-center gap-1.5 text-xs">
          <input
            type="date"
            aria-label="Start date"
            value={value.startDate}
            onChange={(e) => onChange({ ...value, startDate: e.target.value })}
            className="px-2 py-1 text-xs rounded-lg border border-[color:var(--line-strong)] bg-surface text-ink"
          />
          <span className="text-ink-2">to</span>
          <input
            type="date"
            aria-label="End date"
            value={value.endDate}
            onChange={(e) => onChange({ ...value, endDate: e.target.value })}
            className="px-2 py-1 text-xs rounded-lg border border-[color:var(--line-strong)] bg-surface text-ink"
          />
        </div>
      )}
    </div>
  );
}
