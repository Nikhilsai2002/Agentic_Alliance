import { lazy, Suspense, useState, type FormEvent } from "react";
import { motion } from "framer-motion";
import { ArrowRight, Eye, EyeOff, Loader2, Lock, Mail, Sparkles, UserCheck } from "lucide-react";
import { ApiError } from "../api";
import { useAuth } from "../auth";
import { SyntheticBadge, ThemeToggle } from "../components/ds";
import { useTheme } from "../theme";

const LoginHeroScene = lazy(() => import("./LoginHeroScene"));

const PRIMARY_DEMO_ACCOUNTS = [
  { label: "Admin", username: "admin", dot: "bg-[#243442]" },
  { label: "Front Desk", username: "frontdesk", dot: "bg-[#0B9B6C]" },
  { label: "Doctor", username: "drrao", dot: "bg-emerald-500" },
  { label: "Leadership", username: "leader", dot: "bg-teal-500" },
] as const;

const COORDINATOR_DEMO = { label: "Care coordinator", username: "coordanita", dot: "bg-[#0B9B6C]" };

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
    <div className="min-h-screen w-full grid grid-cols-1 lg:grid-cols-12 relative overflow-hidden bg-[#F3FAF7] dark:bg-[#0D171D]">
      {/* Organic Mint Background Curves matching Reference Image 1 */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-32 -left-28 w-[420px] h-[420px] rounded-full bg-[#DDF4EA] dark:bg-emerald-950/35 opacity-80"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-24 -right-20 w-[340px] h-[340px] rounded-full bg-[#D7F2E6] dark:bg-emerald-950/30 opacity-85"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute top-16 right-16 w-48 h-48 rounded-full bg-[#CEEEE0]/60 dark:bg-emerald-900/20"
      />

      {/* Left: ~58% clean editorial hero */}
      <div className="lg:col-span-7 p-4 sm:p-6 lg:p-10 flex relative z-10">
        <div className="w-full flex">
          <Suspense
            fallback={
              <div className="w-full rounded-3xl bg-[#EAF5F0] dark:bg-slate-900 min-h-[400px] flex items-center justify-center text-ink-2 text-sm">
                Loading CareGuard…
              </div>
            }
          >
            <LoginHeroScene />
          </Suspense>
        </div>
      </div>

      {/* Right: ~42% crisp elevated login card */}
      <div className="lg:col-span-5 flex flex-col justify-between p-5 sm:p-8 lg:p-10 relative z-10">
        <div className="flex items-center justify-between gap-2">
          <div className="inline-flex items-center gap-2 lg:hidden">
            <span className="w-8 h-8 rounded-xl bg-[#0B9B6C] flex items-center justify-center text-white font-extrabold text-sm shadow-sm">
              +
            </span>
            <span className="font-extrabold text-ink">
              CareGuard<span className="text-[#0B9B6C]">+</span>
            </span>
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
          <div className="rounded-3xl bg-surface border border-[color:var(--line)] shadow-glass p-7 sm:p-9 space-y-5">
            <div className="space-y-1">
              <h2 className="text-[28px] font-extrabold tracking-tight text-ink m-0 leading-tight">
                Welcome Back
              </h2>
              <p className="text-sm text-ink-2 m-0">
                Sign in to continue to your clinical workspace
              </p>
            </div>

            <form onSubmit={submit} noValidate className="space-y-4">
              <label className="block space-y-1.5">
                <span className="sr-only">Username or email</span>
                <div className="relative">
                  <Mail
                    className="w-4 h-4 text-ink-3 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    type="text"
                    autoComplete="username"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="Username or email (e.g. drrao)"
                    className="w-full pl-10 pr-3.5 py-2.5 text-sm rounded-xl border border-[color:var(--line-strong)] bg-surface-2/40 focus:bg-surface text-ink"
                    required
                  />
                </div>
              </label>

              <label className="block space-y-1.5">
                <span className="sr-only">Password</span>
                <div className="relative">
                  <Lock
                    className="w-4 h-4 text-ink-3 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    type={showPw ? "text" : "password"}
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Password"
                    className="w-full pl-10 pr-10 py-2.5 text-sm rounded-xl border border-[color:var(--line-strong)] bg-surface-2/40 focus:bg-surface text-ink"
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
                className="w-full py-3 px-4 rounded-xl font-bold text-sm text-white bg-[#0B9B6C] hover:bg-[#077D57] shadow-soft hover:-translate-y-0.5 transition-all disabled:opacity-50 disabled:pointer-events-none inline-flex items-center justify-center gap-2"
              >
                {busy && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
                <span>{busy ? "Signing In…" : "Sign In"}</span>
                {!busy && <ArrowRight className="w-4 h-4" aria-hidden="true" />}
              </button>
            </form>

            {demoMode && (
              <div className="pt-4 border-t border-[color:var(--line)] space-y-2.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="inline-flex items-center gap-1 font-semibold text-ink-2">
                    <Sparkles className="w-3.5 h-3.5 text-[#0B9B6C]" aria-hidden="true" />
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
                            ? "border-[#0B9B6C] bg-[#E6F7F0] dark:bg-emerald-950/60 text-ink ring-2 ring-[#0B9B6C]/25"
                            : "border-[color:var(--line-strong)] bg-surface text-ink hover:border-[#0B9B6C]"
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
                      ? "border-[#0B9B6C] bg-[#E6F7F0] dark:bg-emerald-950/60 text-ink ring-2 ring-[#0B9B6C]/25"
                      : "border-[color:var(--line)] bg-surface-2/60 text-ink-2 hover:text-ink hover:border-[#0B9B6C]"
                  }`}
                >
                  <UserCheck className="w-3.5 h-3.5 text-[#0B9B6C]" aria-hidden="true" />
                  <span>Care coordinator ({COORDINATOR_DEMO.username})</span>
                </button>
              </div>
            )}
          </div>
        </motion.div>

        <footer className="text-center text-xs text-ink-2">
          Decision support prototype. Not a medical device. Synthetic data.
        </footer>
      </div>
    </div>
  );
}
