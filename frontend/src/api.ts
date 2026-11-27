/** API client. Only VITE_API_BASE_URL is public config; never put secrets in VITE_ vars. */
const BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/$/, "") ?? "";

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public requestId?: string) {
    super(message);
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    credentials: "include",
    headers: { "Content-Type": "application/json", ...(init.headers ?? {}) },
    ...init,
  });
  if (!res.ok) {
    let code = "http_error";
    let message = res.statusText;
    let requestId: string | undefined;
    try {
      const body = await res.json();
      code = body.error?.code ?? code;
      message = body.error?.message ?? message;
      requestId = body.error?.request_id;
    } catch {
      /* non-JSON body */
    }
    throw new ApiError(res.status, code, message, requestId);
  }
  return (await res.json()) as T;
}

export interface Health {
  status: string;
  version: string;
  model_version: string | null;
  explainer: string;
  channel_mode: string;
  demo_mode: boolean;
  database: { status: string; dialect: string };
  memory_rss_mb: number;
  memory_rss_mb_after_model_load: number | null;
  queue_depth: number | null;
  last_tick_at: string | null;
  clock_offset_seconds: number;
  now: string;
}
