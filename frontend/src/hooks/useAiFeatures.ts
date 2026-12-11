import { useEffect, useState } from "react";
import { api } from "../api";

/**
 * Which AI features the signed-in user may use, as set in Admin -> AI Governance.
 * One shared copy for the whole app. It is refreshed when the window regains focus, every
 * minute, and right after an admin saves AI Governance, so a change shows up without a
 * re-login. The server enforces the same rules; this only hides what would be refused.
 */
export type AiFeatures = Record<string, boolean>;

export const AI_GOVERNANCE_CHANGED = "cg-ai-governance-changed";

let current: AiFeatures | null = null;
let inflight: Promise<void> | null = null;
const listeners = new Set<(f: AiFeatures | null) => void>();

function publish(f: AiFeatures | null) {
  current = f;
  listeners.forEach((l) => l(f));
}

export function refreshAiFeatures(): Promise<void> {
  if (!inflight) {
    inflight = api<{ features: AiFeatures }>("/api/ai/features")
      .then((r) => publish(r.features))
      .catch(() => { /* keep the last known state */ })
      .finally(() => { inflight = null; });
  }
  return inflight;
}

/** Tell every open screen that AI Governance changed (called after the admin saves). */
export function announceAiGovernanceChanged() {
  window.dispatchEvent(new Event(AI_GOVERNANCE_CHANGED));
}

export function useAiFeatures(userId?: number | string): AiFeatures | null {
  const [f, setF] = useState<AiFeatures | null>(current);
  useEffect(() => {
    listeners.add(setF);
    return () => { listeners.delete(setF); };
  }, []);
  useEffect(() => {
    publish(null); // a different user: forget the previous user's switches
    if (userId != null) void refreshAiFeatures();
  }, [userId]);
  useEffect(() => {
    const refresh = () => { if (document.visibilityState === "visible") void refreshAiFeatures(); };
    window.addEventListener("focus", refresh);
    window.addEventListener(AI_GOVERNANCE_CHANGED, refresh);
    document.addEventListener("visibilitychange", refresh);
    const timer = window.setInterval(refresh, 60_000);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener(AI_GOVERNANCE_CHANGED, refresh);
      document.removeEventListener("visibilitychange", refresh);
      window.clearInterval(timer);
    };
  }, []);
  return f;
}

/** For components below App: read the shared copy without resetting it. */
export function useAiFeature(key: string): boolean {
  const [f, setF] = useState<AiFeatures | null>(current);
  useEffect(() => {
    listeners.add(setF);
    if (current === null) void refreshAiFeatures();
    return () => { listeners.delete(setF); };
  }, []);
  return !!f?.[key];
}
