import { BrowserRouter, Link, Route, Routes } from "react-router-dom";
import { ServerGate } from "./components/ServerGate";
import type { Health } from "./api";

function SimulatedTimeBanner({ health }: { health: Health }) {
  if (!health.clock_offset_seconds) return null;
  const hours = (health.clock_offset_seconds / 3600).toFixed(1);
  return (
    <div className="banner-simtime" role="status">
      SIMULATED TIME: clock is {hours} h ahead of real time
    </div>
  );
}

function HealthPage({ health }: { health: Health }) {
  return (
    <section className="card">
      <h1>System status</h1>
      <dl className="kv">
        <dt>Status</dt><dd>{health.status}</dd>
        <dt>API version</dt><dd>{health.version}</dd>
        <dt>Model version</dt><dd>{health.model_version ?? "not trained yet"}</dd>
        <dt>Explainer</dt><dd>{health.explainer}</dd>
        <dt>Channel mode</dt><dd>{health.channel_mode}</dd>
        <dt>Database</dt><dd>{health.database.status} ({health.database.dialect})</dd>
        <dt>Memory (RSS)</dt><dd>{health.memory_rss_mb} MB</dd>
        <dt>Last tick</dt><dd>{health.last_tick_at ?? "never"}</dd>
        <dt>Server time</dt><dd>{new Date(health.now).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</dd>
      </dl>
    </section>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <div className="app-shell">
        <ServerGate>
          {(health) => (
            <>
              <SimulatedTimeBanner health={health} />
              <header className="topbar">
                <Link to="/" className="brand">CareGuard AI</Link>
                {health.demo_mode && <span className="badge-synthetic">Demo · synthetic data</span>}
              </header>
              <main className="main">
                <Routes>
                  <Route path="*" element={<HealthPage health={health} />} />
                </Routes>
              </main>
            </>
          )}
        </ServerGate>
        <footer className="footer">
          Decision support prototype. Not a medical device. Clinicians decide.
        </footer>
      </div>
    </BrowserRouter>
  );
}
