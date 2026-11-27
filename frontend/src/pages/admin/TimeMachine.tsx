import { useState } from "react";
import { errorText, post, useApi } from "../../api";
import { ErrorBox, Field, Loading, PageHeader, Section, useToast } from "../../components/ui";

interface ClockState { offset_seconds: number; offset_hours: number; real_now: string; now: string; simulated: boolean; demo_mode: boolean }

const fmt = (iso: string) => new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

export function clockChanged() {
  window.dispatchEvent(new Event("careguard:clock"));
}

/** U35: move the app clock forward so overdue work, SLAs and 30-day outcomes can be tested now. */
export function TimeMachinePage() {
  const { data, error, loading, reload } = useApi<ClockState>("/api/demo/clock");
  const [custom, setCustom] = useState("12");
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  async function run(path: string, body?: unknown, msg?: string) {
    setBusy(true);
    try {
      await post(path, body);
      reload();
      clockChanged();
      if (msg) toast("ok", msg);
    } catch (e) {
      toast("error", errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const advance = (hours: number, label: string) => run("/api/demo/advance", { hours }, `Clock moved forward ${label}`);

  if (loading && !data) return <Loading />;
  if (error || !data) return <ErrorBox message={error ?? "Unavailable"} onRetry={reload} />;
  const days = data.offset_hours / 24;
  return (
    <>
      <PageHeader title="Time Machine" subtitle="For testing only. Move the application's clock forward to see what happens over the 30 days after discharge, without waiting." />
      {!data.demo_mode && <p className="notice warn">Demo mode is off, so the clock cannot be changed.</p>}
      <div className="grid-2">
        <Section title="Clock">
          <dl className="kv">
            <dt>Real time</dt><dd>{fmt(data.real_now)}</dd>
            <dt>Application time</dt><dd><strong>{fmt(data.now)}</strong></dd>
            <dt>Ahead by</dt><dd>{data.simulated ? `${days >= 1 ? `${days.toFixed(1)} days` : `${data.offset_hours} hours`}` : "Not moved (real time)"}</dd>
          </dl>
          <div className="row" style={{ marginTop: 16 }}>
            <button className="btn" disabled={busy || !data.demo_mode} onClick={() => advance(1, "1 hour")}>+1 hour</button>
            <button className="btn" disabled={busy || !data.demo_mode} onClick={() => advance(24, "1 day")}>+1 day</button>
            <button className="btn" disabled={busy || !data.demo_mode} onClick={() => advance(24 * 7, "7 days")}>+7 days</button>
            <button className="btn" disabled={busy || !data.demo_mode} onClick={() => advance(24 * 31, "31 days")}>+31 days</button>
          </div>
          <div className="row" style={{ marginTop: 12, alignItems: "end" }}>
            <Field label="Custom (hours)"><input type="number" min={1} max={2160} value={custom} onChange={(e) => setCustom(e.target.value)} style={{ width: 120 }} /></Field>
            <button className="btn" disabled={busy || !data.demo_mode || !(Number(custom) > 0)} onClick={() => advance(Number(custom), `${custom} hours`)}>Move forward</button>
            <span className="spacer" />
            <button className="btn danger" disabled={busy || !data.simulated} onClick={() => run("/api/demo/clock/reset", undefined, "Clock back to real time")}>Back to real time</button>
          </div>
        </Section>
        <Section title="What this affects">
          <ul>
            <li>Activities pass their due date and show as <strong>Overdue</strong>.</li>
            <li>Escalations pass their acknowledgement time (RED 10 minutes, AMBER 2 hours).</li>
            <li>"Days since discharge" moves on, so you can record verified 30-day outcomes.</li>
            <li>New actions are stamped with the application time.</li>
          </ul>
          <p className="muted">Sign-in sessions use real time, so nobody is signed out. A banner shows on every screen while the clock is ahead. Every change is recorded in the audit history.</p>
        </Section>
      </div>
    </>
  );
}
