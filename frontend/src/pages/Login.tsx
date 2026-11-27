import { lazy, Suspense, useState, type FormEvent } from "react";
import { motion } from "framer-motion";
import { Eye, EyeOff, HeartPulse, Loader2, Lock, Sparkles, UserCheck } from "lucide-react";
import { ApiError } from "../api";
import { useAuth } from "../auth";
import { SyntheticBadge, ThemeToggle } from "../components/ds";
import { useTheme } from "../theme";

const LoginHeroScene = lazy(() => import("./LoginHeroScene"));

const PRIMARY_DEMO_ACCOUNTS = [
  { label: "Admin", username: "admin", dot: "bg-indigo-500" },
  { label: "Front Desk", username: "frontdesk", dot: "bg-teal-500" },
  { label: "Doctor", username: "drrao", dot: "bg-blue-500" },
  { label: "Leadership", username: "leader", dot: "bg-violet-500" },
] as const;

const COORDINATOR_DEMO = { label: "Care coordinator", username: "coordanita", dot: "bg-emerald-500" };

// TEMPORARY (demo only): role buttons fill the shared demo password.
const DEMO_PASSWORD = "CareGuard-Demo-2026";

export function LoginPage({ demoMode }: { demoMode: boolean }) {
  const { login } = useAuth();
  const { reducedMotion } = useTheme();
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shakeKey, setShakeKey] = useState(0);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!identifier.trim() || !password) {
      setError("Enter both your username or email and password.");
      setShakeKey((k) => k + 1);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await login(identifier.trim(), password);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not reach the server");
      setShakeKey((k) => k + 1);
    } finally {
      setBusy(false);
    }
  }

  function fillDemo(username: string) {
    setIdentifier(username);
    setPassword(DEMO_PASSWORD);
    setError(null);
  }

  return (
    <div className="min-h-screen w-full grid grid-cols-1 lg:grid-cols-12 bg-bg">
      {/* Left: ~60% hero showpiece */}
      <div className="lg:col-span-7 p-3 sm:p-5 lg:p-4 flex">
        <div className="w-full flex">
          <Suspense
            fallback={
              <div className="w-full rounded-3xl bg-[#0B1224] min-h-[440px] flex items-center justify-center text-white/70 text-sm">
                Loading CareGuard scene…
              </div>
            }
          >
            <LoginHeroScene />
          </Suspense>
        </div>
      </div>

      {/* Right: ~40% glassmorphism login card */}
      <div className="lg:col-span-5 flex flex-col justify-between p-5 sm:p-8 lg:p-10 relative">
        <div className="flex items-center justify-between gap-2">
          <div className="inline-flex items-center gap-2 lg:hidden">
            <div className="w-8 h-8 rounded-xl bg-[image:var(--brand-gradient)] flex items-center justify-center text-white">
              <HeartPulse className="w-4 h-4" aria-hidden="true" />
            </div>
            <span className="font-bold text-ink">CareGuard AI</span>
          </div>
          <div className="ml-auto flex items-center gap-2">
            {demoMode && <SyntheticBadge />}
            <ThemeToggle compact />
          </div>
        </div>

        <motion.div
          key={shakeKey}
          initial={shakeKey > 0 && !reducedMotion ? { x: -8 } : { opacity: 0, y: 10 }}
          animate={
            shakeKey > 0 && !reducedMotion
              ? { x: [0, -8, 8, -5, 5, 0], opacity: 1 }
              : { x: 0, opacity: 1, y: 0 }
          }
          transition={{ duration: 0.35 }}
          className="w-full max-w-md mx-auto my-6"
        >
          <div className="rounded-2xl p-[1px] bg-[image:var(--brand-gradient)] shadow-glass">
            <div className="rounded-[calc(1rem-1px)] bg-[var(--surface-glass)] backdrop-blur-xl p-6 sm:p-7 space-y-5">
              <div className="space-y-1.5">
                <div className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-brand-indigo dark:text-teal-300">
                  <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Clinical Workspace Sign In</span>
                </div>
                <h2 className="text-2xl font-extrabold tracking-tight text-ink m-0">Welcome back</h2>
                <p className="text-xs text-ink-2 m-0">
                  Use your username or email. New accounts use the temporary password from your administrator.
                </p>
              </div>

              <form onSubmit={submit} noValidate className="space-y-4">
                <label className="block space-y-1.5">
                  <span className="text-xs font-semibold text-ink">Username or email</span>
                  <input
                    type="text"
                    autoComplete="username"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="e.g. drrao or admin@careguard.demo"
                    className="w-full px-3.5 py-2.5 text-sm rounded-xl border border-[color:var(--line-strong)] bg-surface text-ink"
                    required
                  />
                </label>

                <label className="block space-y-1.5">
                  <span className="text-xs font-semibold text-ink">Password</span>
                  <div className="relative">
                    <input
                      type={showPw ? "text" : "password"}
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Enter your password"
                      className="w-full px-3.5 py-2.5 pr-10 text-sm rounded-xl border border-[color:var(--line-strong)] bg-surface text-ink"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowPw((v) => !v)}
                      aria-label={showPw ? "Hide password" : "Show password"}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-lg text-ink-2 hover:text-ink hover:bg-surface-2"
                    >
                      {showPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </label>

                {error && (
                  <div role="alert" className="rounded-xl bg-[var(--red-soft)] border border-[var(--red-border)] text-[var(--red-text)] px-3.5 py-2.5 text-xs font-semibold">
                    {error}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={busy || !identifier.trim() || !password}
                  className="w-full py-2.5 px-4 rounded-xl font-bold text-sm text-white bg-[image:var(--brand-gradient)] shadow-soft hover:brightness-105 hover:-translate-y-0.5 transition-all disabled:opacity-50 disabled:pointer-events-none inline-flex items-center justify-center gap-2"
                >
                  {busy && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
                  <span>{busy ? "Signing in…" : "Sign in"}</span>
                </button>
              </form>

              {demoMode && (
                <div className="pt-4 border-t border-[color:var(--line)] space-y-2.5">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="inline-flex items-center gap-1 font-semibold text-ink-2">
                      <Sparkles className="w-3.5 h-3.5 text-brand-teal" aria-hidden="true" />
                      Demo role quick-fill
                    </span>
                    <span className="text-[11px] text-[var(--ink-muted)]">Synthetic data</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {PRIMARY_DEMO_ACCOUNTS.map((acc) => {
                      const active = identifier === acc.username;
                      return (
                        <button
                          key={acc.username}
                          type="button"
                          onClick={() => fillDemo(acc.username)}
                          className={`inline-flex items-center gap-2 px-3 py-2 rounded-xl border text-xs font-semibold transition-all ${
                            active
                              ? "border-brand-indigo bg-role-soft text-ink ring-2 ring-brand-indigo/25"
                              : "border-[color:var(--line-strong)] bg-surface text-ink hover:border-brand-indigo"
                          } ${!reducedMotion && !active ? "animate-pulse [animation-duration:3.2s]" : ""}`}
                        >
                          <span className={`w-2 h-2 rounded-full ${acc.dot}`} aria-hidden="true" />
                          <span>{acc.label}</span>
                        </button>
                      );
                    })}
                  </div>
                  <button
                    type="button"
                    onClick={() => fillDemo(COORDINATOR_DEMO.username)}
                    className={`w-full inline-flex items-center justify-center gap-2 px-3 py-1.5 rounded-xl border text-xs font-semibold transition-all ${
                      identifier === COORDINATOR_DEMO.username
                        ? "border-teal-500 bg-role-soft text-ink ring-2 ring-teal-500/25"
                        : "border-[color:var(--line)] bg-surface-2/60 text-ink-2 hover:text-ink hover:border-teal-500"
                    }`}
                  >
                    <UserCheck className="w-3.5 h-3.5 text-teal-500" aria-hidden="true" />
                    <span>Care coordinator ({COORDINATOR_DEMO.username})</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </motion.div>

        <footer className="text-center text-xs text-ink-2">
          Decision support prototype. Not a medical device. Synthetic data.
        </footer>
      </div>
    </div>
  );
}
