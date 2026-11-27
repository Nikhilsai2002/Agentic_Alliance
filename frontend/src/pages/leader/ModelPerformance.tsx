import { Link } from "react-router-dom";
import { useApi } from "../../api";
import { ErrorBox, Kpi, KpiRow, Loading, PageHeader, Section } from "../../components/ui";
import { num, pct } from "../../format";

interface Metrics {
  label: string;
  test_rows: number;
  test_base_rate: number;
  random_forest: { roc_auc: number; pr_auc: number; brier_sigmoid: number; max_calibrated_probability: number; share_above_0_40: number; share_above_0_70: number;
    calibration_curve: { bin: number; n: number; mean_predicted: number; observed_rate: number }[] };
  logistic_regression: { roc_auc: number; pr_auc: number };
  at_top_10pct: { tp: number; fp: number; fn: number; tn: number; precision: number; recall: number; accuracy: number; f1: number; cutoff_probability: number };
  note: string;
}

export function ModelPerformance() {
  const { data, error, loading, reload } = useApi<Metrics>("/api/model/metrics");
  if (loading && !data) return <Loading />;
  if (error || !data) return <ErrorBox message={error ?? "No data"} onRetry={reload} />;
  const t = data.at_top_10pct;
  const rf = data.random_forest;
  return (
    <>
      <PageHeader title="Model performance" subtitle="Calibrated Random Forest trained on the UCI Diabetes 130-US Hospitals data, evaluated on a held-out, patient-grouped test split."
                  actions={<Link className="btn" to="/tuner">Threshold tuner</Link>} />
      <p className="label-offline">{data.label} No live evaluation process has been run.</p>
      <KpiRow>
        <Kpi label="ROC-AUC" value={rf.roc_auc.toFixed(3)} hint={`Baseline logistic regression ${data.logistic_regression.roc_auc.toFixed(3)}`} />
        <Kpi label="PR-AUC" value={rf.pr_auc.toFixed(3)} hint={`Base rate ${pct(data.test_base_rate)}`} />
        <Kpi label="Precision (top 10%)" value={pct(t.precision)} hint="Flagged who were readmitted" />
        <Kpi label="Recall (top 10%)" value={pct(t.recall)} hint="Readmissions caught" />
        <Kpi label="F1-score (top 10%)" value={t.f1.toFixed(3)} />
        <Kpi label="Accuracy (top 10%)" value={pct(t.accuracy)} hint="Misleading alone: see note" />
      </KpiRow>
      <div className="grid-2">
        <Section title="Confusion matrix (top 10% flagged as High)" tour="confusion">
          <table className="data matrix">
            <thead><tr><th></th><th>Predicted: not flagged</th><th>Predicted: flagged</th></tr></thead>
            <tbody>
              <tr><th>Actual: not readmitted</th><td>{num(t.tn)} <span className="cell-sub">true negatives</span></td><td>{num(t.fp)} <span className="cell-sub">false positives</span></td></tr>
              <tr><th>Actual: readmitted</th><td>{num(t.fn)} <span className="cell-sub">missed readmissions</span></td><td>{num(t.tp)} <span className="cell-sub">caught</span></td></tr>
            </tbody>
          </table>
          <p className="muted" style={{ marginTop: 8 }}>Cutoff probability {t.cutoff_probability.toFixed(3)} on {num(data.test_rows)} test encounters. {data.note}</p>
        </Section>
        <Section title="Calibration (test split, by decile)">
          <table className="data">
            <thead><tr><th>Decile</th><th className="num">n</th><th className="num">Mean predicted</th><th className="num">Observed</th></tr></thead>
            <tbody>{rf.calibration_curve.map((c) => <tr key={c.bin}><td>{c.bin + 1}</td><td className="num">{num(c.n)}</td><td className="num">{pct(c.mean_predicted)}</td><td className="num">{pct(c.observed_rate)}</td></tr>)}</tbody>
          </table>
          <p className="muted" style={{ marginTop: 8 }}>Brier score {rf.brier_sigmoid.toFixed(4)}. Highest predicted probability {pct(rf.max_calibrated_probability)}; {pct(rf.share_above_0_40, 2)} of patients score above 40% and {pct(rf.share_above_0_70, 2)} above 70%, which is why bands are set by capacity.</p>
        </Section>
      </div>
      <Section title="What these numbers mean">
        <p>The model separates higher- and lower-risk patients only modestly (ROC-AUC about 0.65), which matches published work on this dataset. It is useful for ordering a worklist, not for deciding care. It has not been clinically validated.</p>
      </Section>
    </>
  );
}
