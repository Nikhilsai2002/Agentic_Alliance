import { useEffect, useState } from "react";
import { BrowserRouter, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { Tour } from "./components/Tour";
import { Icd9Finder, openIcd9Finder } from "./components/icd9";
import { HandoversPage } from "./pages/coordinator/Handovers";
import { tourSteps } from "./tourSteps";
import type { Health } from "./api";
import { api, post, useApi } from "./api";
import { NewAdmissionPage } from "./pages/NewAdmission";
import { TimeMachinePage } from "./pages/admin/TimeMachine";
import { AuthProvider, ROLE_LABEL, useAuth, type Role } from "./auth";
import { AiGovernancePage } from "./pages/admin/AiGovernance";
import { StaffPerformancePage } from "./pages/admin/StaffPerformance";
import { DoctorDashboard, DoctorQueue } from "./pages/clinician/DoctorQueue";
import { FrontDeskDashboard } from "./pages/frontdesk/FrontDeskDashboard";
import { ServerGate } from "./components/ServerGate";
import { ToastProvider } from "./components/ui";
import { AdminDashboard } from "./pages/admin/AdminDashboard";
import { AuditHistoryPage } from "./pages/admin/AuditHistory";
import { DepartmentsPage } from "./pages/admin/Departments";
import { UsersPage } from "./pages/admin/Users";
import { PatientRecord } from "./pages/clinician/PatientRecord";
import { ReviewQueue } from "./pages/clinician/ReviewQueue";
import { CarePlanPage } from "./pages/coordinator/CarePlan";
import { CoordinatorDashboard } from "./pages/coordinator/CoordinatorDashboard";
import { WorklistPage } from "./pages/coordinator/Worklist";
import { EscalationsPage } from "./pages/Escalations";
import { LeadershipOverview } from "./pages/leader/LeadershipOverview";
import { ModelPerformance } from "./pages/leader/ModelPerformance";
import { ChangePasswordPage } from "./pages/ChangePassword";
import { LoginPage } from "./pages/Login";
import { PatientsPage } from "./pages/Patients";

interface NavItem { to: string; label: string }
const NAV: Record<Role, { home: string; groups: { title: string; items: NavItem[] }[] }> = {
  admin: { home: "/admin", groups: [
    { title: "Hospital", items: [
      { to: "/admin", label: "Overview" }, { to: "/admin/performance", label: "Staff performance" },
      { to: "/patients", label: "Patients" }] },
    { title: "Governance", items: [
      { to: "/admin/users", label: "Users and roles" }, { to: "/admin/departments", label: "Departments and beds" },
      { to: "/admin/ai", label: "AI Governance" }, { to: "/admin/audit", label: "Audit and predictions" }] },
    { title: "System", items: [{ to: "/admin/time-machine", label: "Time Machine" }, { to: "/status", label: "System status" }] },
  ] },
  front_desk: { home: "/front-desk", groups: [
    { title: "Front desk", items: [
      { to: "/front-desk", label: "Dashboard" }, { to: "/admissions/new", label: "Admit patient" },
      { to: "/patients", label: "Patients and reports" }] },
  ] },
  clinician: { home: "/doctor", groups: [
    { title: "Clinical", items: [
      { to: "/doctor", label: "Dashboard" }, { to: "/doctor/queue", label: "My patients" },
      { to: "/escalations", label: "Escalations" }, { to: "/patients", label: "All patients" }] },
  ] },
  coordinator: { home: "/coordinator", groups: [
    { title: "Care coordination", items: [
      { to: "/coordinator", label: "Dashboard" }, { to: "/handovers", label: "Discharge handovers" }, { to: "/worklist", label: "Worklist" },
      { to: "/escalations", label: "Escalations" }] },
  ] },
  leader: { home: "/leadership", groups: [
    { title: "Performance", items: [
      { to: "/leadership", label: "Overview" }, { to: "/model", label: "Model performance" },
      { to: "/escalations", label: "Escalations" }] },
  ] },
};

/** Live banner while the Time Machine has moved the clock (refreshes on change and every minute). */
function SimulatedTimeBanner({ health }: { health: Health }) {
  const [offset, setOffset] = useState(health.clock_offset_seconds);
  useEffect(() => {
    const refresh = () => api<Health>("/api/health").then((h) => setOffset(h.clock_offset_seconds)).catch(() => {});
    window.addEventListener("careguard:clock", refresh);
    const t = setInterval(refresh, 60_000);
    return () => {
      window.removeEventListener("careguard:clock", refresh);
      clearInterval(t);
    };
  }, []);
  if (!offset) return null;
  const hours = offset / 3600;
  const label = hours >= 24 ? `${(hours / 24).toFixed(1)} days` : `${hours.toFixed(1)} hours`;
  return <div className="banner-simtime" role="status">SIMULATED TIME: the application clock is {label} ahead of real time (Time Machine)</div>;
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
        <dt>Server time</dt><dd>{new Date(health.now).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</dd>
      </dl>
    </section>
  );
}

function Guard({ roles, children }: { roles: Role[]; children: React.ReactElement }) {
  const { user } = useAuth();
  if (!user || !roles.includes(user.role)) {
    return <div className="empty"><strong>Not available for your role.</strong><span className="muted">Use the menu to find your pages.</span></div>;
  }
  return children;
}

interface Note { id: number; kind: string; title: string; ref: string | null; created_at: string; read: boolean }

/** Where a notification leads: handovers → coordinator's care page, escalations → list. */
function noteLink(ref: string | null, role: Role): string {
  const [kind, id] = (ref ?? "").split(":");
  if (kind === "handover") return `/care/${id}`;
  if (kind === "encounter") return role === "clinician" ? `/patients/${id}?tab=discharge` : `/patients/${id}`;
  if (kind === "escalation") return "/escalations";
  return "/";
}

function NotificationsBell({ role }: { role: Role }) {
  const { data, reload } = useApi<{ items: Note[]; unread: number }>("/api/notifications");
  const [open, setOpen] = useState(false);
  const nav = useNavigate();
  const loc = useLocation();
  useEffect(() => { reload(); }, [loc.pathname]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const t = setInterval(reload, 30_000);
    return () => clearInterval(t);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!data) return null;
  async function go(n: Note) {
    setOpen(false);
    if (!n.read) await post(`/api/notifications/${n.id}/read`).catch(() => {});
    reload();
    nav(noteLink(n.ref, role));
  }
  return (
    <span className="notif-wrap">
      <button className={`btn small ${data.unread ? "primary" : ""}`} aria-expanded={open} onClick={() => setOpen(!open)}>
        🔔 {data.unread ? `${data.unread} new` : "Notifications"}
      </button>
      {open && (
        <div className="notif-menu" role="menu">
          <div className="row" style={{ justifyContent: "space-between" }}>
            <strong>Notifications</strong>
            {data.unread > 0 && <button className="btn small ghost" onClick={() => post("/api/notifications/read-all").then(reload)}>Mark all read</button>}
          </div>
          {!data.items.length ? <p className="muted">Nothing yet.</p> : (
            <ul className="checklist">{data.items.slice(0, 12).map((n) => (
              <li key={n.id} className={n.read ? "" : "unread"} role="menuitem" tabIndex={0} onClick={() => go(n)} onKeyDown={(e) => e.key === "Enter" && go(n)}>
                <span className="grow">{n.read ? n.title : <strong>{n.title}</strong>}<span className="cell-sub">{new Date(n.created_at).toLocaleString("en-IN")}</span></span>
              </li>
            ))}</ul>
          )}
        </div>
      )}
    </span>
  );
}

/** Scroll to #section links (e.g. KPI cards on the leadership page); otherwise to the top. */
function ScrollManager() {
  const loc = useLocation();
  useEffect(() => {
    if (!loc.hash) {
      window.scrollTo(0, 0);
      return;
    }
    const id = decodeURIComponent(loc.hash.slice(1));
    let tries = 0;
    const smooth = !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const t = setInterval(() => {
      const el = document.getElementById(id);
      if (el || ++tries > 30) {
        clearInterval(t);
        el?.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "start" });
      }
    }, 100);
    return () => clearInterval(t);
  }, [loc.pathname, loc.hash]);
  return null;
}

function Shell({ health }: { health: Health }) {
  const { user, loading, logout, setTourCompleted } = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  const loc = useLocation();

  // First login for this user: start the guide. Completion is stored on the server per user.
  // (Only after a permanent password is set: the forced change screen comes first.)
  useEffect(() => {
    if (user && !user.must_change_password && !user.tour_completed) setTourOpen(true);
    if (!user) setTourOpen(false);
  }, [user?.id, user?.must_change_password]); // eslint-disable-line react-hooks/exhaustive-deps

  function closeTour() {
    setTourOpen(false);
    // Finishing or skipping both count: the same user is not shown the guide again.
    if (user && !user.tour_completed) setTourCompleted(true).catch(() => {});
  }

  if (loading) return null;
  const nav = user ? NAV[user.role] : null;
  const all: Role[] = ["admin", "front_desk", "clinician", "coordinator", "leader"];

  return (
    <>
      <SimulatedTimeBanner health={health} />
      <header className="topbar">
        {user && <button className="btn ghost menu-toggle" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>☰ Menu</button>}
        <NavLink to="/" className="brand">CareGuard AI</NavLink>
        {health.demo_mode && <span className="badge-synthetic">Demo · synthetic data</span>}
        {user && (
          <>
            {!user.must_change_password && (user.role === "front_desk" || user.role === "clinician") && (
              <button className="btn small" onClick={() => openIcd9Finder()} title="Look up ICD-9 codes by disease or code">ICD-9 codes</button>
            )}
            {!user.must_change_password && user.role !== "front_desk" && <NotificationsBell role={user.role} />}
            {/* Department-scoped staff show their department (e.g. "Cardiology"), others their role */}
            <span className="who" title={`${ROLE_LABEL[user.role]}${user.department_name ? ` · ${user.department_name}` : ""}`}>
              {user.full_name}<small>{user.department_name ?? ROLE_LABEL[user.role]}</small>
            </span>
            {!user.must_change_password && (
              <>
                <button className="btn small" data-tour="guide" onClick={() => setTourOpen(true)} aria-label="Open the guided tour">? Guide</button>
                <NavLink className="btn small" to="/account/password">Password</NavLink>
              </>
            )}
            <button className="btn small" onClick={logout}>Sign out</button>
          </>
        )}
      </header>
      {!user ? (
        <main className="main" style={{ margin: "0 auto" }}><LoginPage demoMode={health.demo_mode} /></main>
      ) : user.must_change_password ? (
        <main className="main" style={{ margin: "0 auto" }}><ChangePasswordPage forced /></main>
      ) : (
        <div className="layout">
          <nav className={`sidebar ${menuOpen ? "open" : ""}`} aria-label="Main" onClick={() => setMenuOpen(false)}>
            {nav!.groups.map((g) => (
              <div key={g.title}>
                <h3>{g.title}</h3>
                {g.items.map((i) => <NavLink key={i.to} to={i.to} end>{i.label}</NavLink>)}
              </div>
            ))}
          </nav>
          <main className="main" key={loc.pathname}>
            <Routes>
              <Route path="/" element={<Navigate to={nav!.home} replace />} />
              <Route path="/admin" element={<Guard roles={["admin"]}><AdminDashboard /></Guard>} />
              <Route path="/admin/departments" element={<Guard roles={["admin"]}><DepartmentsPage /></Guard>} />
              <Route path="/admin/users" element={<Guard roles={["admin"]}><UsersPage /></Guard>} />
              <Route path="/admin/audit" element={<Guard roles={["admin"]}><AuditHistoryPage /></Guard>} />
              <Route path="/admin/time-machine" element={<Guard roles={["admin"]}><TimeMachinePage /></Guard>} />
              <Route path="/admin/performance" element={<Guard roles={["admin"]}><StaffPerformancePage /></Guard>} />
              <Route path="/admin/ai" element={<Guard roles={["admin"]}><AiGovernancePage /></Guard>} />
              <Route path="/front-desk" element={<Guard roles={["front_desk"]}><FrontDeskDashboard /></Guard>} />
              <Route path="/admissions/new" element={<Guard roles={["front_desk"]}><NewAdmissionPage /></Guard>} />
              <Route path="/doctor" element={<Guard roles={["clinician", "admin"]}><DoctorDashboard /></Guard>} />
              <Route path="/doctor/queue" element={<Guard roles={["clinician", "admin"]}><DoctorQueue /></Guard>} />
              <Route path="/clinician" element={<Navigate to="/doctor" replace />} />
              <Route path="/reviews" element={<Guard roles={["clinician", "admin"]}><ReviewQueue /></Guard>} />
              <Route path="/patients" element={<Guard roles={["clinician", "admin", "coordinator", "front_desk"]}><PatientsPage /></Guard>} />
              <Route path="/patients/:id" element={<Guard roles={all}><PatientRecord /></Guard>} />
              <Route path="/escalations" element={<Guard roles={["clinician", "admin", "coordinator", "leader"]}><EscalationsPage /></Guard>} />
              <Route path="/coordinator" element={<Guard roles={["coordinator", "admin"]}><CoordinatorDashboard /></Guard>} />
              <Route path="/handovers" element={<Guard roles={["coordinator", "admin"]}><HandoversPage /></Guard>} />
              <Route path="/worklist" element={<Guard roles={["coordinator", "admin", "clinician"]}><WorklistPage /></Guard>} />
              <Route path="/care/:id" element={<Guard roles={["coordinator", "admin", "clinician"]}><CarePlanPage /></Guard>} />
              <Route path="/leadership" element={<Guard roles={["leader", "admin"]}><LeadershipOverview /></Guard>} />
              <Route path="/model" element={<Guard roles={["leader", "admin", "clinician", "coordinator"]}><ModelPerformance /></Guard>} />
              <Route path="/tuner" element={<Navigate to="/admin/ai?tab=thresholds" replace />} />
              <Route path="/status" element={<StatusPage health={health} />} />
              <Route path="/account/password" element={<ChangePasswordPage />} />
              <Route path="*" element={<div className="empty"><strong>Page not found.</strong></div>} />
            </Routes>
          </main>
          <ScrollManager />
          {(user.role === "front_desk" || user.role === "clinician") && <Icd9Finder />}
          {tourOpen && <Tour steps={tourSteps(user.role, user.full_name)} onClose={closeTour} />}
        </div>
      )}
    </>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <ToastProvider>
        <div className="app-shell">
          <ServerGate>
            {(health) => (
              <AuthProvider>
                <Shell health={health} />
              </AuthProvider>
            )}
          </ServerGate>
          <footer className="footer">Decision support prototype. Not a medical device. Clinicians decide.</footer>
        </div>
      </ToastProvider>
    </BrowserRouter>
  );
}
