import { useEffect, useMemo, useState } from "react";
import { api, ApiError } from "../api";
import { useAuth } from "../auth";

interface Row {
  top_fraction: number;
  cutoff: number;
  tp: number;
  fp: number;
  fn: number;
  tn: number;
  flagged_per_100: number;
  precision: number | null;
  recall: number | null;
  flagged_per_readmission_found: number | null;
}
interface Table {
  label: string;
  n: number;
  positives: number;
  base_rate: number;
  rows: Row[];
}
interface Bands {
  mode: "percentile" | "fixed";
  high_top_fraction: number;
  medium_next_fraction: number;
  high_cutoff: number;
  medium_cutoff: number;
}

const pct = (v: number | null, d = 0) => (v == null ? "—" : `${(v * 100).toFixed(d)}%`);

export function ThresholdTunerPage() {
  const { user } = useAuth();
  const canSave = user?.role === "leader" || user?.role === "admin";
  const [table, setTable] = useState<Table | null>(null);
  const [bands, setBands] = useState<Bands | null>(null);
  const [top, setTop] = useState(10);
  const [medium, setMedium] = useState(20);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([api<Table>("/api/model/threshold-table"), api<Bands>("/api/settings/bands")])
      .then(([t, b]) => {
        setTable(t);
        setBands(b);
        setTop(Math.round(b.high_top_fraction * 100));
        setMedium(Math.round(b.medium_next_fraction * 100));
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : "Failed to load"));
  }, []);

  const row = useMemo(
    () => table?.rows.find((r) => Math.round(r.top_fraction * 100) === top) ?? null,
    [table, top],
  );

  async function save() {
    setSaved(null);
    setError(null);
    try {
      const b = await api<Bands>("/api/settings/bands", {
        method: "PUT",
        body: JSON.stringify({
          mode: "percentile",
          high_top_fraction: top / 100,
          medium_next_fraction: medium / 100,
        }),
      });
      setBands(b);
      setSaved("Saved and recorded in the audit log. Applies to new scores.");
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Save failed");
    }
  }

  if (error && !table) return <p className="error-text" role="alert">{error}</p>;
  if (!table || !bands) return <div className="skeleton" aria-busy="true">Loading threshold table…</div>;

  return (
    <section>
      <h1>Capacity-based threshold tuner</h1>
      <p className="label-offline">{table.label}</p>

      <div className="card tuner" data-tour="tuner">
        <label className="field">
          <span>Flag the top <strong>{top}%</strong> of discharges as High risk</span>
          <input type="range" min={1} max={50} step={1} value={top}
                 onChange={(e) => setTop(Number(e.target.value))}
                 aria-valuetext={`top ${top} percent`} />
        </label>
        <label className="field">
          <span>Next <strong>{medium}%</strong> as Medium</span>
          <input type="range" min={0} max={Math.min(60, 95 - top)} step={1} value={medium}
                 onChange={(e) => setMedium(Number(e.target.value))}
                 aria-valuetext={`next ${medium} percent`} />
        </label>

        {row && (
          <div className="stat-grid" aria-live="polite">
            <Stat label="Patients flagged per 100 discharges" value={row.flagged_per_100.toFixed(1)} />
            <Stat label="Precision (flagged who were readmitted)" value={pct(row.precision, 1)} />
            <Stat label="Recall (readmissions caught)" value={pct(row.recall, 1)} />
            <Stat label="Flagged patients per readmission found"
                  value={row.flagged_per_readmission_found?.toFixed(1) ?? "—"} />
            <Stat label="High-risk cutoff (calibrated probability)" value={row.cutoff.toFixed(3)} />
            <Stat label="Readmissions missed per 100 discharges"
                  value={((100 * row.fn) / table.n).toFixed(1)} />
          </div>
        )}

        <p className="muted">
          Test split: {table.n.toLocaleString()} encounters, {table.positives.toLocaleString()} readmitted
          within 30 days (base rate {pct(table.base_rate, 1)}). The PRD's fixed 0.70 / 0.40 cutoffs would
          flag almost no one with this model, so bands are set by capacity instead.
        </p>
        <p className="muted">
          Current saved setting: High = top {pct(bands.high_top_fraction)} (≥ {bands.high_cutoff.toFixed(3)}),
          Medium = next {pct(bands.medium_next_fraction)} (≥ {bands.medium_cutoff.toFixed(3)}).
        </p>

        {canSave ? (
          <button className="btn primary" onClick={save}>Save bands</button>
        ) : (
          <p className="muted">Only leaders and administrators can save bands.</p>
        )}
        {saved && <p className="success-text" role="status">{saved}</p>}
        {error && <p className="error-text" role="alert">{error}</p>}
      </div>
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="stat">
      <div className="stat-value">{value}</div>
      <div className="stat-label">{label}</div>
    </div>
  );
}
