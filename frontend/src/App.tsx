import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BrowserRouter, Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import * as RadixTooltip from "@radix-ui/react-tooltip";
import { AnimatePresence, motion } from "framer-motion";
import {
  Activity,
  BarChart3,
  Bell,
  BookOpen,
  ChevronRight,
  ClipboardCheck,
  Clock,
  Cpu,
  FileSearch,
  HeartPulse,
  HelpCircle,
  Home,
  KeyRound,
  Layers,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Stethoscope,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { Tour } from "./components/Tour";
import { Icd9Finder, openIcd9Finder } from "./components/icd9";
import { tourSteps } from "./tourSteps";
import type { Health } from "./api";
import { api, post, useApi } from "./api";
import { AuthProvider, ROLE_LABEL, useAuth, type Role } from "./auth";
import { ServerGate } from "./components/ServerGate";
import { ChatWidget, openAssistant } from "./components/ChatWidget";
import { useAiFeatures } from "./hooks/useAiFeatures";
import { Avatar, DashboardSkeleton, SyntheticBadge, ThemeToggle, ToastProvider } from "./components/ds";
import { ThemeProvider, useTheme } from "./theme";
import { LoginPage } from "./pages/Login";
import type { EncounterSummary, Paged } from "./types";

// Route-level code splitting
const AdminDashboard = lazy(() => import("./pages/admin/AdminDashboard").then((m) => ({ default: m.AdminDashboard })));
const AiGovernancePage = lazy(() => import("./pages/admin/AiGovernance").then((m) => ({ default: m.AiGovernancePage })));
const AuditHistoryPage = lazy(() => import("./pages/admin/AuditHistory").then((m) => ({ default: m.AuditHistoryPage })));
const DepartmentsPage = lazy(() => import("./pages/admin/Departments").then((m) => ({ default: m.DepartmentsPage })));
const StaffPerformancePage = lazy(() => import("./pages/admin/StaffPerformance").then((m) => ({ default: m.StaffPerformancePage })));
const TimeMachinePage = lazy(() => import("./pages/admin/TimeMachine").then((m) => ({ default: m.TimeMachinePage })));
const UsersPage = lazy(() => import("./pages/admin/Users").then((m) => ({ default: m.UsersPage })));
const FrontDeskDashboard = lazy(() => import("./pages/frontdesk/FrontDeskDashboard").then((m) => ({ default: m.FrontDeskDashboard })));
const NewAdmissionPage = lazy(() => import("./pages/NewAdmission").then((m) => ({ default: m.NewAdmissionPage })));
const DoctorDashboard = lazy(() => import("./pages/clinician/DoctorQueue").then((m) => ({ default: m.DoctorDashboard })));
const DoctorQueue = lazy(() => import("./pages/clinician/DoctorQueue").then((m) => ({ default: m.DoctorQueue })));
const ReviewQueue = lazy(() => import("./pages/clinician/ReviewQueue").then((m) => ({ default: m.ReviewQueue })));
const PatientRecord = lazy(() => import("./pages/clinician/PatientRecord").then((m) => ({ default: m.PatientRecord })));
const CoordinatorDashboard = lazy(() => import("./pages/coordinator/CoordinatorDashboard").then((m) => ({ default: m.CoordinatorDashboard })));
const HandoversPage = lazy(() => import("./pages/coordinator/Handovers").then((m) => ({ default: m.HandoversPage })));
const WorklistPage = lazy(() => import("./pages/coordinator/Worklist").then((m) => ({ default: m.WorklistPage })));
const CarePlanPage = lazy(() => import("./pages/coordinator/CarePlan").then((m) => ({ default: m.CarePlanPage })));
const LeadershipOverview = lazy(() => import("./pages/leader/LeadershipOverview").then((m) => ({ default: m.LeadershipOverview })));
const ModelPerformance = lazy(() => import("./pages/leader/ModelPerformance").then((m) => ({ default: m.ModelPerformance })));
const EscalationsPage = lazy(() => import("./pages/Escalations").then((m) => ({ default: m.EscalationsPage })));
const PatientsPage = lazy(() => import("./pages/Patients").then((m) => ({ default: m.PatientsPage })));
const ChangePasswordPage = lazy(() => import("./pages/ChangePassword").then((m) => ({ default: m.ChangePasswordPage })));

interface NavItem {
  to: string;
  label: string;
  icon: typeof Home;
}

const NAV: Record<Role, { home: string; accentLabel: string; groups: { title: string; items: NavItem[] }[] }> = {
  admin: {
    home: "/admin",
    accentLabel: "Admin · Operations",
    groups: [
      {
        title: "Hospital",
        items: [
          { to: "/admin", label: "Overview", icon: Home },
          { to: "/admin/performance", label: "Staff performance", icon: Activity },
          { to: "/patients", label: "Patients", icon: Users },
        ],
      },
      {
        title: "Governance",
        items: [
          { to: "/admin/users", label: "Users and roles", icon: Users },
          { to: "/admin/departments", label: "Departments and beds", icon: Layers },
          { to: "/admin/ai", label: "AI Governance", icon: Cpu },
          { to: "/admin/audit", label: "Audit and predictions", icon: ShieldCheck },
        ],
      },
      {
        title: "System",
        items: [
          { to: "/admin/time-machine", label: "Time Machine", icon: Clock },
          { to: "/status", label: "System status", icon: Activity },
        ],
      },
    ],
  },
  front_desk: {
    home: "/front-desk",
    accentLabel: "Front Desk · Intake",
    groups: [
      {
        title: "Front desk",
        items: [
          { to: "/front-desk", label: "Dashboard", icon: Home },
          { to: "/admissions/new", label: "Admit patient", icon: UserPlus },
          { to: "/patients", label: "Patients and reports", icon: Users },
        ],
      },
    ],
  },
  clinician: {
    home: "/doctor",
    accentLabel: "Doctor · Clinical",
    groups: [
      {
        title: "Clinical",
        items: [
          { to: "/doctor", label: "Dashboard", icon: Home },
          { to: "/doctor/queue", label: "My patients", icon: Stethoscope },
          { to: "/escalations", label: "Escalations", icon: ShieldAlert },
        ],
      },
    ],
  },
  coordinator: {
    home: "/coordinator",
    accentLabel: "Coordinator · Outreach",
    groups: [
      {
        title: "Care coordination",
        items: [
          { to: "/coordinator", label: "Today", icon: Home },
          { to: "/handovers", label: "Discharges", icon: ClipboardCheck },
          { to: "/worklist", label: "My patients", icon: BookOpen },
          { to: "/escalations", label: "Escalations", icon: ShieldAlert },
          { to: "/patients", label: "Patients", icon: Users },
        ],
      },
    ],
  },
  leader: {
    home: "/leadership",
    accentLabel: "Leadership · Analytics",
    groups: [
      {
        title: "Performance",
        items: [
          { to: "/leadership", label: "Overview", icon: BarChart3 },
          { to: "/model", label: "Model performance", icon: Sparkles },
          { to: "/escalations", label: "Escalations", icon: ShieldAlert },
        ],
      },
    ],
  },
};

const ROUTE_TITLES: Record<string, string> = {
  "/admin": "Overview",
  "/admin/performance": "Staff performance",
  "/admin/users": "Users and roles",
  "/admin/departments": "Departments and beds",
  "/admin/ai": "AI Governance",
  "/admin/audit": "Audit and predictions",
  "/admin/time-machine": "Time Machine",
  "/front-desk": "Front desk dashboard",
  "/admissions/new": "Admit patient",
  "/doctor": "Doctor dashboard",
  "/doctor/queue": "My patients",
  "/reviews": "Review queue",
  "/patients": "Patients",
  "/escalations": "Escalations",
  "/coordinator": "Today",
  "/handovers": "Discharges",
  "/worklist": "My patients",
  "/leadership": "Leadership overview",
  "/model": "Model performance",
  "/status": "System status",
  "/account/password": "Change password",
};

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
  return (
    <div className="banner-simtime" role="status">
      <Clock className="w-4 h-4 shrink-0" aria-hidden="true" />
      <span>SIMULATED TIME: the application clock is {label} ahead of real time (Time Machine)</span>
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
        <dt>Server time</dt><dd>{new Date(health.now).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</dd>
      </dl>
    </section>
  );
}

/** A page another role uses sends the signed-in user to their own home page (e.g. after
 *  switching users on the same browser tab). */
function Guard({ roles, children }: { roles: Role[]; children: React.ReactElement }) {
  const { user } = useAuth();
  if (!user) return null;
  if (!roles.includes(user.role)) return <Navigate to={NAV[user.role].home} replace />;
  return children;
}

/** "Doctor · Cardiology" under the user's name; doctors and coordinators without a
 *  department cover all departments. */
function staffLine(user: { role: Role; department_name: string | null }): string {
  const dept = user.department_name
    ?? (user.role === "clinician" || user.role === "coordinator" ? "All departments" : null);
  return dept ? `${ROLE_LABEL[user.role]} · ${dept}` : ROLE_LABEL[user.role];
}

/** Only same-site paths are followed after sign-in (no "//evil.com" or full URLs). */
function safeNext(search: string): string | null {
  const next = new URLSearchParams(search).get("next");
  return next && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/login") ? next : null;
}

interface Note {
  id: number;
  kind: string;
  title: string;
  ref: string | null;
  created_at: string;
  read: boolean;
}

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
  const wrapRef = useRef<HTMLDivElement>(null);
  const nav = useNavigate();
  const loc = useLocation();

  useEffect(() => {
    reload();
  }, [loc.pathname]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const t = setInterval(() => {
      if (!document.hidden) reload();
    }, 30_000);
    return () => clearInterval(t);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  if (!data) return null;

  async function go(n: Note) {
    setOpen(false);
    if (!n.read) await post(`/api/notifications/${n.id}/read`).catch(() => {});
    reload();
    nav(noteLink(n.ref, role));
  }

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-label={`Notifications${data.unread ? `, ${data.unread} unread` : ""}`}
        onClick={() => setOpen((o) => !o)}
        className={`relative inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-xs font-semibold transition-colors ${
          data.unread
            ? "border-[var(--role-accent)] bg-role-soft text-role"
            : "border-[color:var(--line-strong)] bg-surface text-ink hover:bg-surface-2"
        }`}
      >
        <Bell className="w-4 h-4" aria-hidden="true" />
        {data.unread > 0 && (
          <span className="px-1.5 py-0.2 rounded-full bg-[image:var(--role-gradient)] text-white text-[10px] font-bold tabular-nums">
            {data.unread}
          </span>
        )}
      </button>
      {open && (
        <div
          role="menu"
          className="absolute right-0 mt-2 w-[min(380px,90vw)] rounded-2xl border border-[color:var(--line)] bg-surface shadow-glass p-3 z-50"
        >
          <div className="flex items-center justify-between pb-2 mb-2 border-b border-[color:var(--line)]">
            <strong className="text-sm text-ink">Notifications</strong>
            {data.unread > 0 && (
              <button
                type="button"
                className="text-xs font-semibold text-role hover:underline"
                onClick={() => post("/api/notifications/read-all").then(reload)}
              >
                Mark all read
              </button>
            )}
          </div>
          {!data.items.length ? (
            <p className="text-xs text-ink-2 py-4 text-center m-0">No notifications yet.</p>
          ) : (
            <ul className="divide-y divide-[color:var(--line)] max-h-80 overflow-y-auto list-none p-0 m-0">
              {data.items.slice(0, 12).map((n) => (
                <li
                  key={n.id}
                  role="menuitem"
                  tabIndex={0}
                  onClick={() => go(n)}
                  onKeyDown={(e) => e.key === "Enter" && go(n)}
                  className={`py-2.5 px-2 rounded-lg cursor-pointer hover:bg-surface-2 transition-colors ${
                    n.read ? "opacity-75" : "bg-role-soft/40"
                  }`}
                >
                  <div className={`text-xs ${n.read ? "font-medium text-ink" : "font-bold text-role"}`}>{n.title}</div>
                  <div className="text-[11px] text-ink-2 mt-0.5">{new Date(n.created_at).toLocaleString("en-IN")}</div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function GlobalSearch({ role }: { role: Role }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<EncounterSummary[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const nav = useNavigate();

  // Leadership sees aggregates only — never patient identifiers
  const allowed = role !== "leader";

  useEffect(() => {
    if (!allowed) return;
    const trimmed = q.trim();
    if (trimmed.length < 2) {
      setResults([]);
      return;
    }
    setBusy(true);
    const t = setTimeout(() => {
      api<Paged<EncounterSummary>>(`/api/encounters?search=${encodeURIComponent(trimmed)}&page_size=8`)
        .then((r) => setResults(r.items))
        .catch(() => setResults([]))
        .finally(() => setBusy(false));
    }, 220);
    return () => clearTimeout(t);
  }, [q, allowed]);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  if (!allowed) return null;

  return (
    <div ref={wrapRef} className="relative flex-1 max-w-md hidden md:block">
      <Search className="w-4 h-4 text-ink-3 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
      <input
        type="search"
        value={q}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        placeholder="Search patients, MRN, encounter…"
        aria-label="Global search for patients and encounters"
        className="w-full pl-10 pr-8 py-2 text-xs sm:text-sm rounded-full border border-[color:var(--line)] bg-[#EAF5F0]/75 dark:bg-surface-2/80 focus:bg-surface text-ink placeholder:text-ink-3 transition-colors"
      />
      {q && (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => {
            setQ("");
            setResults([]);
          }}
          className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded text-ink-2 hover:text-ink"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      )}
      {open && q.trim().length >= 2 && (
        <div className="absolute left-0 right-0 mt-1.5 rounded-2xl border border-[color:var(--line)] bg-surface shadow-glass p-2 z-50 max-h-80 overflow-y-auto">
          {busy ? (
            <div className="p-3 text-xs text-ink-2">Searching…</div>
          ) : !results.length ? (
            <div className="p-3 text-xs text-ink-2">No matching patients in your scope.</div>
          ) : (
            <ul className="divide-y divide-[color:var(--line)] list-none p-0 m-0">
              {results.map((e) => (
                <li key={e.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      setQ("");
                      if (role === "admin") {
                        nav(`/patients?search=${encodeURIComponent(e.patient.mrn)}`);
                      } else {
                        nav(role === "clinician" ? `/patients/${e.id}?tab=discharge` : `/patients/${e.id}`);
                      }
                    }}
                    className="w-full text-left px-3 py-2 rounded-xl hover:bg-surface-2 transition-colors flex items-center justify-between gap-2"
                  >
                    <div>
                      <div className="text-xs font-semibold text-ink">{e.patient.full_name}</div>
                      <div className="text-[11px] text-ink-2">
                        {e.patient.mrn} · {e.encounter_code} · {e.department.name}
                      </div>
                    </div>
                    <span className="text-[11px] font-semibold text-role shrink-0">{e.status}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function Breadcrumbs({ home }: { home: string }) {
  const loc = useLocation();
  const title = useMemo(() => {
    if (ROUTE_TITLES[loc.pathname]) return ROUTE_TITLES[loc.pathname];
    if (loc.pathname.startsWith("/patients/")) return "Patient record";
    if (loc.pathname.startsWith("/care/")) return "Care plan & handover";
    return "Workspace";
  }, [loc.pathname]);

  if (loc.pathname === home) return null;

  return (
    <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-xs text-ink-2 mb-3">
      <Link to={home} className="inline-flex items-center gap-1 font-semibold hover:underline">
        <Home className="w-3.5 h-3.5" aria-hidden="true" /> Home
      </Link>
      <ChevronRight className="w-3.5 h-3.5 opacity-60" aria-hidden="true" />
      <span className="font-semibold text-ink">{title}</span>
    </nav>
  );
}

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

/** Label shown to the right of a sidebar icon while the sidebar is minimized. */
function RailTip({ label, show, children }: { label: string; show: boolean; children: React.ReactElement }) {
  if (!show) return children;
  return (
    <RadixTooltip.Root>
      <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
      <RadixTooltip.Portal>
        <RadixTooltip.Content
          side="right"
          sideOffset={10}
          className="z-[90] rounded-lg bg-slate-900 text-white px-3 py-1.5 text-xs font-semibold shadow-glass"
        >
          {label}
          <RadixTooltip.Arrow className="fill-slate-900" />
        </RadixTooltip.Content>
      </RadixTooltip.Portal>
    </RadixTooltip.Root>
  );
}

const SIDEBAR_KEY = "cg-sidebar-open";

function Shell({ health }: { health: Health }) {
  const { user, loading, logout, setTourCompleted } = useAuth();
  const { reducedMotion } = useTheme();
  const [menuOpen, setMenuOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(() => localStorage.getItem(SIDEBAR_KEY) !== "0");
  useEffect(() => {
    localStorage.setItem(SIDEBAR_KEY, sidebarOpen ? "1" : "0");
  }, [sidebarOpen]);
  const [tourOpen, setTourOpen] = useState(false);
  const loc = useLocation();
  const nav = useNavigate();
  // Admin -> AI Governance: CareBot only appears for roles allowed to use it
  const aiFeatures = useAiFeatures(user?.id);
  const carebotOn = !!aiFeatures?.assistant;
  // Set when someone signs out on purpose: the next person starts at /login with no
  // "return to" page, so they never land on the previous user's screen.
  const signedOut = useRef(false);
  const signOut = useCallback(async () => {
    signedOut.current = true;
    await logout();
  }, [logout]);

  useEffect(() => {
    if (user && !user.must_change_password && !user.tour_completed) setTourOpen(true);
    if (!user) setTourOpen(false);
  }, [user?.id, user?.must_change_password]); // eslint-disable-line react-hooks/exhaustive-deps

  function closeTour() {
    setTourOpen(false);
    if (user && !user.tour_completed) setTourCompleted(true).catch(() => {});
  }

  if (loading) return null;
  const roleNav = user ? NAV[user.role] : null;
  // Icon rail on desktop when minimized; the mobile drawer always shows full labels
  const collapsed = !sidebarOpen && !menuOpen;

  if (!user) {
    if (loc.pathname !== "/login") {
      // A link opened while signed out comes back after sign-in; a deliberate sign-out does not.
      const here = loc.pathname + loc.search;
      const next = !signedOut.current && loc.pathname !== "/" ? `?next=${encodeURIComponent(here)}` : "";
      return <Navigate to={`/login${next}`} replace />;
    }
    return (
      <>
        <SimulatedTimeBanner health={health} />
        <LoginPage demoMode={health.demo_mode} />
      </>
    );
  }
  signedOut.current = false;
  if (loc.pathname === "/login") {
    return <Navigate to={safeNext(loc.search) ?? NAV[user.role].home} replace />;
  }

  if (user.must_change_password) {
    return (
      <>
        <SimulatedTimeBanner health={health} />
        <header className="sticky top-0 z-40 border-b border-[color:var(--line)] bg-[var(--surface-glass)] backdrop-blur-md px-5 py-3 flex items-center justify-between">
          <div className="inline-flex items-center gap-2 font-bold text-ink">
            <HeartPulse className="w-5 h-5 text-role" aria-hidden="true" />
            <span>CareGuard AI</span>
          </div>
          <div className="flex items-center gap-2">
            <ThemeToggle compact />
            <button type="button" className="btn small" onClick={signOut}>Sign out</button>
          </div>
        </header>
        <main className="main">
          <Suspense fallback={<DashboardSkeleton />}>
            <ChangePasswordPage forced />
          </Suspense>
        </main>
      </>
    );
  }

  return (
    <div className="app-shell">
      <SimulatedTimeBanner health={health} />

      {/* Main layout: Deep Slate full-height sidebar + White topbar + Mint clinical canvas */}
      <div className="flex flex-1 min-h-0 relative">
        {menuOpen && (
          <div
            className="fixed inset-0 z-30 bg-slate-950/50 backdrop-blur-sm lg:hidden"
            onClick={() => setMenuOpen(false)}
            aria-hidden="true"
          />
        )}

        {/* Expanded: full sidebar. Minimized (desktop): icon rail with hover labels.
            On small screens it opens as a full-width drawer from the menu button. */}
        <RadixTooltip.Provider delayDuration={120}>
        <aside
          aria-label="Main navigation"
          className={`fixed lg:sticky top-0 bottom-0 left-0 z-40 lg:z-20 h-[100dvh] flex flex-col bg-[var(--sidebar-bg)] text-slate-200 border-r border-slate-800/40 transition-[width,transform] duration-200 shrink-0 ${
            menuOpen ? "translate-x-0" : "-translate-x-full lg:translate-x-0"
          } ${collapsed ? "w-[76px]" : "w-[248px]"}`}
        >
          {/* Brand */}
          <div className={`h-16 flex items-center shrink-0 ${collapsed ? "justify-center px-2" : "justify-between gap-2 px-4"}`}>
            <RailTip label="CareGuard home" show={collapsed}>
              <NavLink to="/" onClick={() => setMenuOpen(false)} className="inline-flex items-center gap-2.5 no-underline min-w-0">
                <span className="w-10 h-10 rounded-full bg-[#0B9B6C] flex items-center justify-center text-white shadow-[0_6px_16px_rgba(11,155,108,0.45)] shrink-0">
                  <HeartPulse className="w-5 h-5" aria-hidden="true" />
                </span>
                {!collapsed && (
                  <span className="font-extrabold text-lg tracking-tight text-white truncate">CareGuard</span>
                )}
              </NavLink>
            </RailTip>
            {menuOpen && (
              <button
                type="button"
                onClick={() => setMenuOpen(false)}
                aria-label="Close menu"
                title="Close menu"
                className="lg:hidden p-1.5 rounded-lg text-slate-300 hover:bg-white/10 hover:text-white shrink-0"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            )}
          </div>

          {/* Ask CareBot (only for roles allowed in AI Governance) */}
          {carebotOn && <div className={`shrink-0 pb-3 ${collapsed ? "px-4" : "px-3"}`}>
            <RailTip label="Ask CareBot…" show={collapsed}>
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  openAssistant();
                }}
                aria-label="Ask CareBot, the AI assistant"
                className="ai-glow group block w-full rounded-full"
              >
                <span
                  className={`relative flex items-center rounded-full bg-[var(--sidebar-bg)] text-slate-300 group-hover:text-white transition-colors ${
                    collapsed ? "h-11 justify-center" : "gap-2.5 px-4 py-2.5 text-left text-sm"
                  }`}
                >
                  <Sparkles className="w-4 h-4 shrink-0 ai-sparkle" aria-hidden="true" />
                  {!collapsed && (
                    <>
                      <span className="flex-1 truncate">Ask CareBot…</span>
                      <Search className="w-4 h-4 shrink-0 text-slate-400 group-hover:text-white" aria-hidden="true" />
                    </>
                  )}
                </span>
              </button>
            </RailTip>
          </div>}

          {/* Navigation */}
          <nav className={`flex-1 overflow-y-auto overflow-x-hidden py-1 ${collapsed ? "px-4 space-y-2" : "px-3 space-y-4"}`}>
            {roleNav!.groups.map((g, gi) => (
              <div key={g.title} className="space-y-1">
                {collapsed ? (
                  gi > 0 && <div className="h-px bg-white/10 mx-1 mb-2" aria-hidden="true" />
                ) : (
                  <div className="px-3 pb-1 text-[11px] font-bold uppercase tracking-wider text-slate-400">{g.title}</div>
                )}
                {g.items.map((item) => {
                  const Icon = item.icon;
                  return (
                    <RailTip key={item.to} label={item.label} show={collapsed}>
                      <NavLink
                        to={item.to}
                        end
                        aria-label={collapsed ? item.label : undefined}
                        onClick={() => setMenuOpen(false)}
                        className={({ isActive }) =>
                          `flex items-center rounded-xl font-semibold no-underline transition-all ${
                            collapsed ? "h-11 justify-center" : "gap-3 px-3 py-2 text-sm"
                          } ${
                            isActive
                              ? "bg-[#0B9B6C] text-white shadow-sm"
                              : "text-slate-300 hover:bg-white/10 hover:text-white"
                          }`
                        }
                      >
                        <Icon className={`shrink-0 ${collapsed ? "w-5 h-5" : "w-[18px] h-[18px]"}`} aria-hidden="true" />
                        {!collapsed && <span className="truncate">{item.label}</span>}
                      </NavLink>
                    </RailTip>
                  );
                })}
              </div>
            ))}
          </nav>

          {/* Footer: guided tour + logout */}
          <div className={`py-3 border-t border-white/10 space-y-2 shrink-0 ${collapsed ? "px-4" : "px-3"}`}>
            <RailTip label="Guided tour" show={collapsed}>
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  setTourOpen(true);
                }}
                aria-label="Guided tour"
                className={`w-full rounded-xl text-slate-300 hover:bg-white/10 hover:text-white text-xs font-semibold transition-colors inline-flex items-center ${
                  collapsed ? "h-10 justify-center" : "gap-2 px-3 py-2"
                }`}
              >
                <HelpCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
                {!collapsed && <span>Guided tour</span>}
              </button>
            </RailTip>
            <RailTip label="Logout" show={collapsed}>
              <button
                type="button"
                onClick={signOut}
                aria-label="Logout"
                className={`w-full rounded-xl bg-[#DDF4EA] text-[#077D57] hover:bg-white font-bold transition-colors inline-flex items-center justify-center ${
                  collapsed ? "h-11" : "gap-2 py-2.5 text-sm"
                }`}
              >
                <LogOut className="w-4 h-4 shrink-0" aria-hidden="true" />
                {!collapsed && <span>Logout</span>}
              </button>
            </RailTip>
            {!collapsed && (
              <div className="text-center text-[11px] font-semibold text-slate-400 truncate">{roleNav!.accentLabel}</div>
            )}
          </div>
        </aside>
        </RadixTooltip.Provider>

        <div className="flex-1 flex flex-col min-w-0">
          {/* Topbar */}
          <header className="sticky top-0 z-30 border-b border-[color:var(--line)] bg-[var(--surface-glass)] backdrop-blur-xl px-2.5 sm:px-6 h-16 flex items-center gap-2 sm:gap-3">
            <button
              type="button"
              className="lg:hidden p-1.5 sm:p-2 rounded-xl border border-[color:var(--line-strong)] bg-surface text-ink hover:bg-surface-2 shrink-0"
              aria-expanded={menuOpen}
              aria-label="Toggle navigation menu"
              onClick={() => setMenuOpen((o) => !o)}
            >
              <Menu className="w-4 h-4" />
            </button>

            <button
              type="button"
              className="hidden lg:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-[color:var(--line-strong)] bg-surface text-ink hover:bg-surface-2 shrink-0 text-xs font-semibold"
              aria-expanded={sidebarOpen}
              aria-label={sidebarOpen ? "Minimize sidebar" : "Expand sidebar"}
              title={sidebarOpen ? "Minimize sidebar" : "Expand sidebar"}
              onClick={() => setSidebarOpen((o) => !o)}
            >
              {sidebarOpen ? (
                <PanelLeftClose className="w-4 h-4 text-ink-2" aria-hidden="true" />
              ) : (
                <PanelLeftOpen className="w-4 h-4 text-[#0B9B6C]" aria-hidden="true" />
              )}
            </button>

            <NavLink
              to="/"
              className="inline-flex lg:hidden items-center gap-2 no-underline shrink-0"
            >
              <span className="w-8 h-8 rounded-xl bg-[#0B9B6C] flex items-center justify-center text-white shadow-sm">
                <HeartPulse className="w-4 h-4" aria-hidden="true" />
              </span>
              <span className="font-extrabold text-sm tracking-tight text-ink">CareGuard</span>
            </NavLink>

            <GlobalSearch role={user.role} />

            {health.demo_mode && (
              <span className="hidden xl:inline-flex shrink-0">
                <SyntheticBadge label="DEMO · SYNTHETIC" />
              </span>
            )}

            <div className="ml-auto flex items-center gap-1.5 sm:gap-2 shrink-0">
              {(user.role === "front_desk" || user.role === "clinician") && (
                <button
                  type="button"
                  onClick={() => openIcd9Finder()}
                  title="Look up ICD-9 codes"
                  className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-[color:var(--line-strong)] bg-surface text-ink text-xs font-semibold hover:border-role"
                >
                  <FileSearch className="w-3.5 h-3.5 text-role" aria-hidden="true" />
                  <span>ICD-9</span>
                </button>
              )}

              {user.role !== "front_desk" && <NotificationsBell role={user.role} />}

              <span className="hidden xl:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-role-soft text-role border border-[color:var(--role-accent-tint)]">
                {ROLE_LABEL[user.role]}
                {user.department_name && <span className="opacity-80">· {user.department_name}</span>}
              </span>

              <ThemeToggle compact />

              <DropdownMenu.Root>
                <DropdownMenu.Trigger asChild>
                  <button
                    type="button"
                    aria-label="Open user menu"
                    className="inline-flex items-center gap-2 p-1 sm:pl-1.5 sm:pr-2.5 sm:py-1 rounded-xl border border-[color:var(--line-strong)] bg-surface hover:bg-surface-2 transition-colors"
                  >
                    <Avatar name={user.full_name} size="sm" />
                    <span className="hidden sm:block text-left leading-tight">
                      <span className="block text-xs font-bold text-ink">{user.full_name}</span>
                      <span className="block text-[10px] text-ink-2">{staffLine(user)}</span>
                    </span>
                  </button>
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content
                    align="end"
                    sideOffset={6}
                    className="z-50 min-w-[220px] rounded-2xl border border-[color:var(--line)] bg-surface shadow-glass p-1.5 text-sm"
                  >
                    <div className="px-3 py-2 border-b border-[color:var(--line)] mb-1">
                      <div className="font-bold text-xs text-ink">{user.full_name}</div>
                      <div className="text-[11px] text-ink-2">{staffLine(user)}</div>
                    </div>
                    <DropdownMenu.Item
                      data-tour="guide"
                      onSelect={() => setTourOpen(true)}
                      className="flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-semibold text-ink hover:bg-surface-2 cursor-pointer outline-none"
                    >
                      <HelpCircle className="w-4 h-4 text-role" aria-hidden="true" /> Guided tour
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      onSelect={() => nav("/account/password")}
                      className="flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-semibold text-ink hover:bg-surface-2 cursor-pointer outline-none"
                    >
                      <KeyRound className="w-4 h-4 text-ink-2" aria-hidden="true" /> Change password
                    </DropdownMenu.Item>
                    <DropdownMenu.Separator className="my-1 h-px bg-[color:var(--line)]" />
                    <DropdownMenu.Item
                      onSelect={signOut}
                      className="flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-semibold text-[var(--red-text)] hover:bg-[var(--red-soft)] cursor-pointer outline-none"
                    >
                      <LogOut className="w-4 h-4" aria-hidden="true" /> Sign out
                    </DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            </div>
          </header>

          <main className="main flex-1 min-w-0">
          <Breadcrumbs home={roleNav!.home} />
          <AnimatePresence mode="wait">
            <motion.div
              key={loc.pathname}
              initial={reducedMotion ? false : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reducedMotion ? undefined : { opacity: 0 }}
              transition={{ duration: 0.22 }}
            >
              <Suspense fallback={<DashboardSkeleton />}>
                <Routes>
                  <Route path="/" element={<Navigate to={roleNav!.home} replace />} />
                  <Route path="/admin" element={<Guard roles={["admin"]}><AdminDashboard /></Guard>} />
                  <Route path="/admin/departments" element={<Guard roles={["admin"]}><DepartmentsPage /></Guard>} />
                  <Route path="/admin/users" element={<Guard roles={["admin"]}><UsersPage /></Guard>} />
                  <Route path="/admin/audit" element={<Guard roles={["admin"]}><AuditHistoryPage /></Guard>} />
                  <Route path="/admin/time-machine" element={<Guard roles={["admin"]}><TimeMachinePage /></Guard>} />
                  <Route path="/admin/performance" element={<Guard roles={["admin"]}><StaffPerformancePage /></Guard>} />
                  <Route path="/admin/ai" element={<Guard roles={["admin"]}><AiGovernancePage /></Guard>} />
                  <Route path="/front-desk" element={<Guard roles={["front_desk", "coordinator", "admin"]}><FrontDeskDashboard /></Guard>} />
                  <Route path="/admissions/new" element={<Guard roles={["front_desk"]}><NewAdmissionPage /></Guard>} />
                  <Route path="/doctor" element={<Guard roles={["clinician", "admin"]}><DoctorDashboard /></Guard>} />
                  <Route path="/doctor/queue" element={<Guard roles={["clinician", "admin"]}><DoctorQueue /></Guard>} />
                  <Route path="/clinician" element={<Navigate to="/doctor" replace />} />
                  <Route path="/reviews" element={<Guard roles={["clinician", "admin"]}><ReviewQueue /></Guard>} />
                  <Route path="/patients" element={<Guard roles={["admin", "coordinator", "front_desk"]}><PatientsPage /></Guard>} />
                  <Route path="/patients/:id" element={<Guard roles={["clinician", "coordinator", "front_desk"]}><PatientRecord /></Guard>} />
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
              </Suspense>
            </motion.div>
          </AnimatePresence>
        </main>
        <footer className="footer">
          <span>Decision support prototype. Not a medical device. Clinicians decide.</span>
          <span className="text-xs opacity-75">CareGuard AI · Synthetic data only</span>
        </footer>
      </div>
      </div>

      <ScrollManager />
      {(user.role === "front_desk" || user.role === "clinician") && <Icd9Finder />}
      {/* CareBot: outside <Routes>, so it keeps its conversation across every screen */}
      {carebotOn && <ChatWidget key={user.id} user={user} />}
      {tourOpen && <Tour steps={tourSteps(user.role, user.full_name)} onClose={closeTour} />}
    </div>
  );
}

function ThemedApp() {
  const { user } = useAuth();
  return (
    <ThemeProvider role={user?.role ?? null}>
      <ShellWithHealth />
    </ThemeProvider>
  );
}

function ShellWithHealth() {
  return (
    <ServerGate>
      {(health) => <Shell health={health} />}
    </ServerGate>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <ToastProvider>
        <AuthProvider>
          <ThemedApp />
        </AuthProvider>
      </ToastProvider>
    </BrowserRouter>
  );
}
