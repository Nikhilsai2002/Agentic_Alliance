/** API client. Only VITE_API_BASE_URL is public config; never put secrets in VITE_ vars. */
import { useCallback, useEffect, useState } from "react";

const BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/$/, "") ?? "";

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public requestId?: string) {
    super(message);
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const isForm = init.body instanceof FormData;
  const res = await fetch(`${BASE}${path}`, {
    credentials: "include",
    ...init,
    headers: { ...(isForm ? {} : { "Content-Type": "application/json" }), ...(init.headers ?? {}) },
  });
  if (!res.ok) {
    let code = "http_error";
    let message = res.statusText || "Request failed";
    let requestId: string | undefined;
    try {
      const body = await res.json();
      code = body.error?.code ?? code;
      message = body.error?.message ?? message;
      requestId = body.error?.request_id;
      const details = body.error?.details as { loc: string[]; msg: string }[] | undefined;
      if (details?.length) message = details.map((d) => `${d.loc.slice(1).join(".")}: ${d.msg}`).join("; ");
    } catch {
      /* non-JSON body */
    }
    throw new ApiError(res.status, code, message, requestId);
  }
  const type = res.headers.get("content-type") ?? "";
  return (type.includes("json") ? await res.json() : await res.text()) as T;
}

export const post = <T,>(path: string, body?: unknown) =>
  api<T>(path, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });
export const put = <T,>(path: string, body: unknown) =>
  api<T>(path, { method: "PUT", body: JSON.stringify(body) });

export function errorText(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  return "Could not reach the server. Check your connection and try again.";
}

/** Load data for a page; `reload()` refetches after an action. */
export function useApi<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [n, setN] = useState(0);

  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    setLoading(true);
    api<T>(path)
      .then((d) => {
        if (!cancelled) {
          setData(d);
          setError(null);
        }
      })
      .catch((e) => !cancelled && setError(errorText(e)))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [path, n]);

  const reload = useCallback(() => setN((x) => x + 1), []);
  return { data, error, loading, reload };
}

/** Fired after Admin → AI Governance is saved, so open screens re-check their AI features. */
export const AI_FEATURES_CHANGED = "careguard:ai-features-changed";

export interface AiFeatures {
  /** Per feature: on and allowed for this user's role (Admin → AI Governance). */
  features: Record<string, boolean>;
  /** An AI provider is configured; when false, permitted features use rules and templates. */
  ai_available: boolean;
  model: string | null;
}

/** The current user's AI Governance permissions; refreshes when governance changes. */
export function useAiFeatures(enabled = true) {
  const r = useApi<AiFeatures>(enabled ? "/api/ai/features" : null);
  const { reload } = r;
  useEffect(() => {
    window.addEventListener(AI_FEATURES_CHANGED, reload);
    window.addEventListener("focus", reload); // pick up changes another admin made
    return () => {
      window.removeEventListener(AI_FEATURES_CHANGED, reload);
      window.removeEventListener("focus", reload);
    };
  }, [reload]);
  return r;
}

export interface Health {
  status: string;
  version: string;
  model_version: string | null;
  explainer: string;
  channel_mode: string;
  /** "email": sign-in details are emailed (localhost); "manual": admin hands them over (deployed). */
  email_delivery: "email" | "manual";
  demo_mode: boolean;
  database: { status: string; dialect: string };
  memory_rss_mb: number;
  memory_rss_mb_after_model_load: number | null;
  queue_depth: number | null;
  last_tick_at: string | null;
  clock_offset_seconds: number;
  now: string;
}
