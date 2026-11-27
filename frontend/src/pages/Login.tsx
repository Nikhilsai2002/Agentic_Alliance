import { useState, type FormEvent } from "react";
import { ApiError } from "../api";
import { useAuth } from "../auth";

const DEMO_ACCOUNTS = [
  ["Admin", "admin@careguard.demo"],
  ["Clinician", "dr.rao@careguard.demo"],
  ["Care coordinator", "coord.anita@careguard.demo"],
  ["Leadership", "leader@careguard.demo"],
] as const;

// TEMPORARY (demo only): role buttons also fill the shared demo password.
// Remove before any real use, together with the demo default in backend/app/seed.py.
const DEMO_PASSWORD = "CareGuard-Demo-2026";

export function LoginPage({ demoMode }: { demoMode: boolean }) {
  const { login } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(email, password);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not reach the server");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card login">
      <h1>Sign in</h1>
      <form onSubmit={submit} noValidate>
        <label className="field">
          <span>Email</span>
          <input type="email" autoComplete="username" value={email}
                 onChange={(e) => setEmail(e.target.value)} required />
        </label>
        <label className="field">
          <span>Password</span>
          <input type="password" autoComplete="current-password" value={password}
                 onChange={(e) => setPassword(e.target.value)} required />
        </label>
        {error && <p className="error-text" role="alert">{error}</p>}
        <button className="btn primary" type="submit" disabled={busy || !email || !password}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
      {demoMode && (
        <div className="demo-accounts">
          <p className="muted">Demo accounts (synthetic data). Choose a role to fill in its email and password, then select Sign in.</p>
          <div className="chip-row">
            {DEMO_ACCOUNTS.map(([label, addr]) => (
              <button key={addr} type="button" className="chip" onClick={() => { setEmail(addr); setPassword(DEMO_PASSWORD); }}>
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
