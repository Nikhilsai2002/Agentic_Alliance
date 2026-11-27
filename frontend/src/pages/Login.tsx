import { useState, type FormEvent } from "react";
import { ApiError } from "../api";
import { useAuth } from "../auth";

const DEMO_ACCOUNTS = [
  ["Admin", "admin"],
  ["Front Desk", "frontdesk"],
  ["Doctor", "drrao"],
  ["Care coordinator", "coordanita"],
  ["Leadership", "leader"],
] as const;

// TEMPORARY (demo only): role buttons also fill the shared demo password.
// Remove before any real use, together with the demo default in backend/app/seed.py.
const DEMO_PASSWORD = "CareGuard-Demo-2026";

export function LoginPage({ demoMode }: { demoMode: boolean }) {
  const { login } = useAuth();
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(identifier.trim(), password);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not reach the server");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card login">
      <h1>Sign in</h1>
      <p className="muted" style={{ marginBottom: 12 }}>
        New here? Use the username and temporary password from your welcome email. You will then choose your own password.
      </p>
      <form onSubmit={submit} noValidate>
        <label className="field">
          <span>Username or email</span>
          <input type="text" autoComplete="username" autoCapitalize="none" spellCheck={false} value={identifier}
                 onChange={(e) => setIdentifier(e.target.value)} required />
        </label>
        <label className="field">
          <span>Password</span>
          <input type="password" autoComplete="current-password" value={password}
                 onChange={(e) => setPassword(e.target.value)} required />
        </label>
        {error && <p className="error-text" role="alert">{error}</p>}
        <button className="btn primary" type="submit" disabled={busy || !identifier || !password}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
      {demoMode && (
        <div className="demo-accounts">
          <p className="muted">Demo accounts (synthetic data). Choose a role to fill in its username and password, then select Sign in.</p>
          <div className="chip-row">
            {DEMO_ACCOUNTS.map(([label, username]) => (
              <button key={username} type="button" className="chip" onClick={() => { setIdentifier(username); setPassword(DEMO_PASSWORD); }}>
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
