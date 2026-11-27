import { useState, type FormEvent } from "react";
import { ApiError } from "../api";
import { useAuth } from "../auth";

const DEMO_ACCOUNTS = [
  ["Clinician (all departments)", "dr.rao@careguard.demo"],
  ["Clinician · Cardiology", "dr.ravi@careguard.demo"],
  ["Coordinator (all)", "coord.anita@careguard.demo"],
  ["Coordinator · Cardiology", "suresh@careguard.demo"],
  ["Leadership", "leader@careguard.demo"],
  ["Administrator", "admin@careguard.demo"],
] as const;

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
          <p className="muted">Demo accounts (synthetic). Password is shared with the team separately.</p>
          <div className="chip-row">
            {DEMO_ACCOUNTS.map(([label, addr]) => (
              <button key={addr} type="button" className="chip" onClick={() => setEmail(addr)}>
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
