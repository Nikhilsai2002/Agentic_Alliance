import { useEffect, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { Activity, ShieldCheck } from "lucide-react";

/**
 * Hero scene for the CareGuard AI login page (Reference Image 1 aesthetic):
 * - Soft mint organic background (#F3FAF7 light / #0D171D dark)
 * - Top-left emerald heart-with-ECG brand lockup
 * - Bold two-tone clinical headline ("Better Care. Safer Recoveries.")
 * - Clean stethoscope + soft mint cross + interactive 30-day Care Ring ECG badge
 * - Respects prefers-reduced-motion and pauses ambient motion when tab is hidden
 */
export default function LoginHeroScene() {
  const prefersReduced = useReducedMotion();
  const [hidden, setHidden] = useState(
    typeof document !== "undefined" ? document.hidden : false
  );
  const [litSegments, setLitSegments] = useState(prefersReduced ? 30 : 0);

  useEffect(() => {
    const onVis = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  useEffect(() => {
    if (prefersReduced) {
      setLitSegments(30);
      return;
    }
    if (hidden) return;
    const id = window.setInterval(() => {
      setLitSegments((prev) => (prev >= 30 ? 30 : prev + 1));
    }, 55);
    return () => window.clearInterval(id);
  }, [prefersReduced, hidden]);

  const animate = !prefersReduced && !hidden;

  const segments = Array.from({ length: 30 }, (_, idx) => {
    const angle = (idx / 30) * 360 - 90;
    const rad = (angle * Math.PI) / 180;
    const r = 42;
    return {
      idx,
      x: 54 + Math.cos(rad) * r,
      y: 54 + Math.sin(rad) * r,
      lit: idx < litSegments,
    };
  });

  return (
    <div className="relative w-full h-full flex flex-col justify-between overflow-hidden rounded-3xl px-6 py-8 sm:px-10 sm:py-10 select-none">
      {/* Top-left Brand Lockup matching Reference Image 1 */}
      <div className="relative z-10 flex items-center gap-3">
        <svg
          width="42"
          height="38"
          viewBox="0 0 44 40"
          fill="none"
          aria-hidden="true"
          className="shrink-0 drop-shadow-sm"
        >
          <path
            d="M22 36.5C22 36.5 4.5 25.2 4.5 13.3C4.5 7.7 8.9 3.5 14.3 3.5C17.8 3.5 20.6 5.3 22 7.8C23.4 5.3 26.2 3.5 29.7 3.5C35.1 3.5 39.5 7.7 39.5 13.3C39.5 25.2 22 36.5 22 36.5Z"
            fill="#0B9B6C"
          />
          <path
            d="M7 20H14L17 13L21 26.5L24.5 17L27.5 20H37"
            stroke="#FFFFFF"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        <div className="flex items-baseline gap-0.5">
          <span className="text-2xl font-extrabold tracking-tight text-ink">
            CareGuard
          </span>
          <span className="text-2xl font-extrabold text-[#0B9B6C]">+</span>
        </div>
      </div>

      {/* Main Two-Tone Editorial Headline */}
      <motion.div
        initial={prefersReduced ? false : { opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.45 }}
        className="relative z-10 my-auto py-8 max-w-xl"
      >
        <h1 className="text-4xl sm:text-5xl font-extrabold tracking-tight leading-[1.12] m-0">
          <span className="block text-ink">Better Care.</span>
          <span className="block text-[#0B9B6C] dark:text-emerald-400 mt-1">
            Safer Recoveries.
          </span>
        </h1>
        <p className="mt-4 text-base sm:text-lg text-ink-2 max-w-md leading-relaxed">
          Predict early. Explain clearly. Coordinate care. Track 30-day
          post-discharge outcomes across your clinical team.
        </p>

        {/* Clean Stethoscope + Soft Cross + 30-Day Care Ring Illustration */}
        <div className="mt-8 flex flex-wrap items-center gap-6">
          <motion.div
            animate={animate ? { y: [0, -5, 0] } : undefined}
            transition={{ duration: 5, repeat: Infinity, ease: "easeInOut" }}
            className="relative w-52 h-44 flex items-center justify-center"
            aria-hidden="true"
          >
            {/* Soft mint medical cross behind stethoscope */}
            <svg
              viewBox="0 0 120 120"
              className="w-32 h-32 text-[#D4EFE3] dark:text-emerald-950/70 absolute right-2 top-2"
              fill="currentColor"
            >
              <rect x="44" y="12" width="32" height="96" rx="8" />
              <rect x="12" y="44" width="96" height="32" rx="8" />
            </svg>

            {/* Clean Dark Slate + Emerald Stethoscope SVG */}
            <svg
              viewBox="0 0 180 160"
              className="w-44 h-40 relative z-10 drop-shadow-sm"
              fill="none"
            >
              {/* Earpieces */}
              <circle cx="48" cy="24" r="5" fill="#0B9B6C" />
              <circle cx="96" cy="24" r="5" fill="#0B9B6C" />
              {/* Upper binaural tubes */}
              <path
                d="M48 29V48C48 64 59 77 72 77C85 77 96 64 96 48V29"
                stroke="#243442"
                className="dark:stroke-slate-300"
                strokeWidth="5"
                strokeLinecap="round"
              />
              {/* Main tubing curve */}
              <path
                d="M72 77V102C72 126 90 142 112 142C134 142 146 126 146 108V94"
                stroke="#243442"
                className="dark:stroke-slate-300"
                strokeWidth="5"
                strokeLinecap="round"
              />
              {/* Chest piece */}
              <circle
                cx="146"
                cy="82"
                r="14"
                fill="#FFFFFF"
                className="dark:fill-slate-800"
                stroke="#243442"
                strokeWidth="4.5"
              />
              <circle cx="146" cy="82" r="6" fill="#0B9B6C" />
            </svg>
          </motion.div>

          {/* Compact 30-Day Care Ring + ECG Pill */}
          <div className="flex items-center gap-4 rounded-2xl bg-surface/90 dark:bg-surface/85 backdrop-blur-md border border-[color:var(--line)] px-4 py-3.5 shadow-card">
            <svg width="78" height="78" viewBox="0 0 108 108" aria-hidden="true">
              {segments.map((s) => (
                <circle
                  key={s.idx}
                  cx={s.x}
                  cy={s.y}
                  r={s.lit ? 3 : 2}
                  fill={s.lit ? "#0B9B6C" : "#CBE6DA"}
                  className={
                    s.lit
                      ? "transition-all duration-200"
                      : "dark:fill-slate-700"
                  }
                />
              ))}
              <motion.path
                d="M28 54 H40 L45 42 L51 66 L57 47 L62 54 H80"
                fill="none"
                stroke="#0B9B6C"
                strokeWidth="3"
                strokeLinecap="round"
                strokeLinejoin="round"
                initial={prefersReduced ? false : { pathLength: 0 }}
                animate={{ pathLength: 1 }}
                transition={{ duration: 0.55, ease: "easeOut" }}
              />
            </svg>
            <div className="space-y-1">
              <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#077D57] dark:text-emerald-300 bg-[#E6F7F0] dark:bg-emerald-950/60 px-2 py-0.5 rounded-full">
                <Activity className="w-3 h-3" />
                30-Day Care Ring
              </div>
              <div className="text-sm font-bold text-ink">
                Follow-up &amp; Escalation
              </div>
              <div className="text-xs text-ink-3 flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-[#0B9B6C]" />
                <span>SYNTHETIC demo cohort</span>
              </div>
            </div>
          </div>
        </div>
      </motion.div>

      {/* Subtle trust line */}
      <div className="relative z-10 text-xs text-ink-3">
        5 role-scoped clinical &amp; operational workspaces · Built for rapid daily triage
      </div>
    </div>
  );
}
