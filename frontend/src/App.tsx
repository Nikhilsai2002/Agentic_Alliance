import { BrowserRouter, Navigate, NavLink, Route, Routes } from "react-router-dom";
import { ServerGate } from "./components/ServerGate";
import type { Health } from "./api";
import { AuthProvider, useAuth, type Role } from "./auth";
import { LoginPage } from "./pages/Login";
import { ThresholdTunerPage } from "./pages/ThresholdTuner";

function SimulatedTimeBanner({ health }: { health: Health }) {
  if (!health.clock_offset_seconds) return null;
  const hours = (health.clock_offset_seconds / 3600).toFixed(1);
  return (
    <div className="banner-simtime" role="status">
      SIMULATED TIME: clock is {hours} h ahead of real time
    </div>
  );
}

function StatusPage({ health }: { health: Health }) {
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
        <dt>Server time</dt>
        <dd>{new Date(health.now).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</dd>
      </dl>
    </section>
  );
}

const NAV: { to: string; label: string; roles: Role[] }[] = [
  { to: "/tuner", label: "Threshold tuner", roles: ["leader", "admin", "coordinator"] },
  { to: "/status", label: "System status", roles: ["admin", "clinician", "coordinator", "leader"] },
];

function Shell({ health }: { health: Health }) {
  const { user, loading, logout } = useAuth();
  if (loading) return null;
  const links = user ? NAV.filter((n) => n.roles.includes(user.role)) : [];
  const home = links[0]?.to ?? "/status";

  return (
    <>
      <SimulatedTimeBanner health={health} />
      <header className="topbar">
        <NavLink to="/" className="brand">CareGuard AI</NavLink>
        {health.demo_mode && <span className="badge-synthetic">Demo · synthetic data</span>}
        {user && (
          <>
            <nav className="nav" aria-label="Main">
              {links.map((l) => (
                <NavLink key={l.to} to={l.to}>{l.label}</NavLink>
              ))}
            </nav>
            <span className="who">{user.full_name} · {user.role}</span>
            <button className="btn" onClick={logout}>Sign out</button>
          </>
        )}
      </header>
      <main className="main">
        {!user ? (
          <LoginPage demoMode={health.demo_mode} />
        ) : (
          <Routes>
            <Route path="/" element={<Navigate to={home} replace />} />
            <Route path="/tuner" element={<ThresholdTunerPage />} />
            <Route path="/status" element={<StatusPage health={health} />} />
            <Route path="*" element={<p>Page not found.</p>} />
          </Routes>
        )}
      </main>
    </>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <div className="app-shell">
        <ServerGate>
          {(health) => (
            <AuthProvider>
              <Shell health={health} />
            </AuthProvider>
          )}
        </ServerGate>
        <footer className="footer">
          Decision support prototype. Not a medical device. Clinicians decide.
        </footer>
      </div>
    </BrowserRouter>
  );
}
