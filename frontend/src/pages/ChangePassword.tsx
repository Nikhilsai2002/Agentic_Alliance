import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { errorText } from "../api";
import { useAuth } from "../auth";
import { useToast } from "../components/ui";

/**
 * Set a permanent password. `forced` is the first sign-in with a temporary password:
 * the rest of the app stays locked (also enforced by the API) until this succeeds.
 */
export function ChangePasswordPage({ forced = false }: { forced?: boolean }) {
  const { user, changePassword, logout } = useAuth();
  const nav = useNavigate();
  const toast = useToast();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const rules = [
    { ok: next.length >= 10, text: "At least 10 characters" },
    { ok: /[A-Za-z]/.test(next) && /\d/.test(next), text: "At least one letter and one number" },
    { ok: !!next && !next.toLowerCase().includes((user?.username ?? "~").toLowerCase()), text: "Does not contain your username" },
    { ok: !!next && next !== current, text: forced ? "Different from the temporary password" : "Different from your current password" },
    { ok: !!next && next === confirm, text: "Both new passwords match" },
  ];
  const valid = rules.every((r) => r.ok) && !!current;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    setBusy(true);
    setError(null);
    try {
      await changePassword(current, next);
      toast("ok", "Password set. Use it every time you sign in.");
      if (!forced) nav(-1);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const type = show ? "text" : "password";
  return (
    <section className="card login" style={{ maxWidth: 480 }}>
      <h1>{forced ? "Set your password" : "Change password"}</h1>
      {forced && (
        <p className="notice" style={{ marginBottom: 12 }}>
          Welcome, {user?.first_name ?? user?.full_name}. You signed in with a temporary password. Choose your own password to continue;
          you will use it from now on. Your username is <strong>{user?.username}</strong>.
        </p>
      )}
      <form onSubmit={submit} noValidate>
        <label className="field"><span>{forced ? "Temporary password (from your email)" : "Current password"}</span>
          <input type={type} autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        </label>
        <label className="field"><span>New password</span>
          <input type={type} autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} aria-describedby="pw-rules" />
        </label>
        <label className="field"><span>Confirm new password</span>
          <input type={type} autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </label>
        <label className="check"><input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} /> Show passwords</label>
        <ul id="pw-rules" className="pw-rules" aria-live="polite">
          {rules.map((r) => (
            <li key={r.text} className={r.ok ? "ok" : ""}><span aria-hidden="true">{r.ok ? "✓" : "○"}</span> {r.text}</li>
          ))}
        </ul>
        {error && <p className="error-text" role="alert">{error}</p>}
        <div className="row">
          <button className="btn primary" type="submit" disabled={!valid || busy}>{busy ? "Saving…" : forced ? "Set password and continue" : "Change password"}</button>
          {forced
            ? <button type="button" className="btn ghost" onClick={logout}>Sign out</button>
            : <button type="button" className="btn ghost" onClick={() => nav(-1)}>Cancel</button>}
        </div>
      </form>
    </section>
  );
}
