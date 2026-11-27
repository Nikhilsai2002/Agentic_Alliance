import { useEffect, useState, type ReactNode } from "react";
import { api, type Health } from "../api";

/**
 * Free hosts sleep when idle (spec §10.6, §11.4). If /api/health does not answer
 * within 3 seconds, show a "waking the server" panel and keep retrying.
 */
export function ServerGate({ children }: { children: (health: Health) => ReactNode }) {
  const [health, setHealth] = useState<Health | null>(null);
  const [slow, setSlow] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const slowTimer = setTimeout(() => !cancelled && setSlow(true), 3000);
    const started = Date.now();

    async function poll() {
      while (!cancelled) {
        try {
          const h = await api<Health>("/api/health");
          if (!cancelled) setHealth(h);
          return;
        } catch {
          if (cancelled) return;
          setAttempt((a) => a + 1);
          if (Date.now() - started > 90_000) {
            setFailed(true);
            return;
          }
          await new Promise((r) => setTimeout(r, 4000));
        }
      }
    }
    poll();
    return () => {
      cancelled = true;
      clearTimeout(slowTimer);
    };
  }, []);

  if (health) return <>{children(health)}</>;
  if (failed)
    return (
      <div className="waking" role="alert">
        <p className="error-text">The server did not respond after 90 seconds.</p>
        <button onClick={() => window.location.reload()}>Try again</button>
      </div>
    );
  if (!slow) return null;
  return (
    <div className="waking" aria-live="polite">
      <strong>Waking the server, up to a minute.</strong>
      <p>The free host sleeps when idle. Retrying automatically (attempt {attempt + 1}).</p>
    </div>
  );
}
