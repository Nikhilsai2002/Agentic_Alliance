import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { Activity, CheckCircle2, HeartPulse, ShieldAlert } from "lucide-react";
import { SyntheticBadge } from "../components/ds";
import { useTheme } from "../theme";

const PARTICLES = [
  { x: 12, y: 18, r: 2.2, d: 7 },
  { x: 28, y: 74, r: 1.8, d: 9 },
  { x: 42, y: 28, r: 2.5, d: 6 },
  { x: 64, y: 16, r: 2, d: 8 },
  { x: 78, y: 68, r: 2.4, d: 7.5 },
  { x: 86, y: 34, r: 1.6, d: 10 },
  { x: 20, y: 52, r: 2.1, d: 8.5 },
  { x: 54, y: 84, r: 1.9, d: 9.5 },
];

const SEGMENTS = 30;
const CX = 150;
const CY = 150;
const R = 104;

function segmentArc(idx: number) {
  const gap = 0.045;
  const span = (Math.PI * 2) / SEGMENTS - gap;
  const start = -Math.PI / 2 + idx * ((Math.PI * 2) / SEGMENTS) + gap / 2;
  const end = start + span;
  const x1 = CX + R * Math.cos(start);
  const y1 = CY + R * Math.sin(start);
  const x2 = CX + R * Math.cos(end);
  const y2 = CY + R * Math.sin(end);
  const dotX = CX + (R + 18) * Math.cos(start + span / 2);
  const dotY = CY + (R + 18) * Math.sin(start + span / 2);
  return {
    d: `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${R} ${R} 0 0 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`,
    dotX,
    dotY,
  };
}

const ARCS = Array.from({ length: SEGMENTS }, (_, i) => segmentArc(i));

export default function LoginHeroScene() {
  const { reducedMotion } = useTheme();
  const [hidden, setHidden] = useState(false);
  const [phase, setPhase] = useState<"ecg" | "ring">("ecg");
  const [litCount, setLitCount] = useState(reducedMotion ? SEGMENTS : 0);

  useEffect(() => {
    const onVis = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  useEffect(() => {
    if (reducedMotion || hidden) return;
    setPhase("ecg");
    setLitCount(0);
    const morphTimer = setTimeout(() => setPhase("ring"), 1450);
    const interval = setInterval(() => {
      setLitCount((c) => (c >= SEGMENTS ? SEGMENTS : c + 1));
    }, 110);
    const cycle = setInterval(() => {
      setPhase("ecg");
      setLitCount(0);
      setTimeout(() => setPhase("ring"), 1450);
    }, 9000);
    return () => {
      clearTimeout(morphTimer);
      clearInterval(interval);
      clearInterval(cycle);
    };
  }, [reducedMotion, hidden]);

  const paused = reducedMotion || hidden;

  return (
    <div className="relative overflow-hidden rounded-3xl lg:rounded-none lg:rounded-r-3xl bg-[#0B1224] text-white p-6 sm:p-10 lg:p-12 flex flex-col justify-between min-h-[440px] lg:min-h-full select-none">
      {/* Animated gradient mesh (static fallback when prefers-reduced-motion is enabled) */}
      <div
        aria-hidden="true"
        className="absolute inset-0 pointer-events-none"
        style={{
          background:
            "radial-gradient(60% 60% at 15% 20%, rgba(15, 181, 174, 0.35), transparent 65%), radial-gradient(55% 55% at 85% 25%, rgba(79, 70, 229, 0.42), transparent 65%), radial-gradient(65% 65% at 50% 90%, rgba(139, 92, 246, 0.38), transparent 65%)",
        }}
      />
      {!paused && (
        <motion.div
          aria-hidden="true"
          className="absolute -inset-24 pointer-events-none opacity-60"
          animate={{ x: [0, 28, -18, 0], y: [0, -22, 16, 0], scale: [1, 1.05, 0.98, 1] }}
          transition={{ duration: 18, repeat: Infinity, ease: "easeInOut" }}
          style={{
            background:
              "radial-gradient(45% 45% at 35% 45%, rgba(15, 181, 174, 0.28), transparent 70%), radial-gradient(45% 45% at 70% 65%, rgba(139, 92, 246, 0.28), transparent 70%)",
          }}
        />
      )}

      {/* Subtle particle field */}
      <svg aria-hidden="true" className="absolute inset-0 w-full h-full pointer-events-none opacity-55" viewBox="0 0 100 100" preserveAspectRatio="none">
        {PARTICLES.map((p, idx) => (
          <motion.circle
            key={idx}
            cx={p.x}
            cy={p.y}
            r={p.r * 0.28}
            fill="#99F6E4"
            animate={paused ? undefined : { opacity: [0.2, 0.85, 0.2], cy: [p.y, p.y - 3, p.y] }}
            transition={paused ? undefined : { duration: p.d, repeat: Infinity, ease: "easeInOut" }}
          />
        ))}
      </svg>

      {/* Top brand lockup */}
      <div className="relative z-10 flex items-center justify-between gap-3">
        <div className="inline-flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-[image:var(--brand-gradient)] flex items-center justify-center shadow-lg">
            <HeartPulse className="w-5 h-5 text-white" aria-hidden="true" />
          </div>
          <div>
            <div className="font-bold text-base tracking-tight leading-none">CareGuard AI</div>
            <div className="text-[11px] text-teal-200/80 mt-0.5">30-Day Readmission Prevention</div>
          </div>
        </div>
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-white/10 border border-white/15 backdrop-blur-md text-teal-100">
          <span className="w-1.5 h-1.5 rounded-full bg-[#12B76A]" aria-hidden="true" />
          Calibrated Clinical Support
        </span>
      </div>

      {/* Center piece: ECG line morphing into 30-segment Care Ring + parallax floating cards */}
      <div className="relative z-10 my-6 lg:my-0 flex flex-col items-center justify-center">
        <div className="relative w-full max-w-[440px] h-[320px] flex items-center justify-center">
          {/* Floating translucent parallax cards */}
          <motion.div
            animate={paused ? undefined : { y: [-4, 5, -4] }}
            transition={paused ? undefined : { duration: 5.5, repeat: Infinity, ease: "easeInOut" }}
            className="hidden sm:flex flex-col gap-1 absolute -left-4 top-0 rounded-2xl bg-white/10 backdrop-blur-md border border-white/20 px-3.5 py-2 shadow-glass z-20"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-rose-200">
                <Activity className="w-3.5 h-3.5" aria-hidden="true" /> Risk 1.9x baseline
              </span>
              <SyntheticBadge />
            </div>
            <span className="text-[11px] text-slate-200/80">Prior inpatient visits + HbA1c</span>
          </motion.div>

          <motion.div
            animate={paused ? undefined : { y: [5, -5, 5] }}
            transition={paused ? undefined : { duration: 6.2, repeat: Infinity, ease: "easeInOut" }}
            className="hidden sm:flex flex-col gap-1 absolute -right-4 top-8 rounded-2xl bg-white/10 backdrop-blur-md border border-white/20 px-3.5 py-2 shadow-glass z-20"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-200">
                <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" /> Check-in: Better
              </span>
              <SyntheticBadge />
            </div>
            <span className="text-[11px] text-slate-200/80">Day 2 WhatsApp companion</span>
          </motion.div>

          <motion.div
            animate={paused ? undefined : { y: [-3, 4, -3] }}
            transition={paused ? undefined : { duration: 6.8, repeat: Infinity, ease: "easeInOut" }}
            className="hidden sm:flex flex-col gap-1 absolute left-2 -bottom-1 rounded-2xl bg-white/10 backdrop-blur-md border border-white/20 px-3.5 py-2 shadow-glass z-20"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-200">
                <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" /> Escalation acknowledged
              </span>
              <SyntheticBadge />
            </div>
            <span className="text-[11px] text-slate-200/80">SLA met in 6 min · Dr. Rao</span>
          </motion.div>

          {/* SVG ECG -> 30-day Care Ring */}
          <svg viewBox="0 0 300 300" className="w-[260px] h-[260px] sm:w-[290px] sm:h-[290px]" role="img" aria-label="ECG waveform transitioning into a 30-day care follow-up ring">
            <defs>
              <linearGradient id="careRingGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#0FB5AE" />
                <stop offset="50%" stopColor="#4F46E5" />
                <stop offset="100%" stopColor="#8B5CF6" />
              </linearGradient>
              <filter id="dotGlow" x="-60%" y="-60%" width="220%" height="220%">
                <feGaussianBlur stdDeviation="2.5" result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>

            {/* ECG waveform */}
            <motion.path
              d="M 16 150 L 72 150 L 88 150 L 102 126 L 116 176 L 132 76 L 148 214 L 164 118 L 178 150 L 214 150 L 228 134 L 242 150 L 284 150"
              fill="none"
              stroke="url(#careRingGrad)"
              strokeWidth="4"
              strokeLinecap="round"
              strokeLinejoin="round"
              initial={reducedMotion ? { pathLength: 1, opacity: 0.25 } : { pathLength: 0, opacity: 1 }}
              animate={
                reducedMotion
                  ? { pathLength: 1, opacity: 0.25 }
                  : phase === "ecg"
                  ? { pathLength: 1, opacity: 1 }
                  : { pathLength: 1, opacity: 0.18, scale: 0.92 }
              }
              transition={{ duration: 1.2, ease: "easeInOut" }}
            />

            {/* 30-segment Care Ring + glowing milestone dots */}
            <motion.g
              initial={reducedMotion ? { opacity: 1, scale: 1 } : { opacity: 0, scale: 0.88 }}
              animate={
                reducedMotion || phase === "ring"
                  ? { opacity: 1, scale: 1 }
                  : { opacity: 0.12, scale: 0.9 }
              }
              transition={{ duration: 0.6, ease: "easeOut" }}
            >
              {ARCS.map((arc, idx) => {
                const active = reducedMotion || idx < litCount;
                return (
                  <g key={idx}>
                    <path
                      d={arc.d}
                      fill="none"
                      stroke={active ? "url(#careRingGrad)" : "rgba(255,255,255,0.14)"}
                      strokeWidth={active ? "7" : "5"}
                      strokeLinecap="round"
                    />
                    {idx % 5 === 0 && (
                      <circle
                        cx={arc.dotX}
                        cy={arc.dotY}
                        r={active ? 3.5 : 2}
                        fill={active ? "#2DD4BF" : "rgba(255,255,255,0.25)"}
                        filter={active && !reducedMotion ? "url(#dotGlow)" : undefined}
                      />
                    )}
                  </g>
                );
              })}
              <text x={CX} y={CY - 4} textAnchor="middle" fill="#FFFFFF" fontSize="28" fontWeight="800" style={{ fontVariantNumeric: "tabular-nums" }}>
                30d
              </text>
              <text x={CX} y={CY + 16} textAnchor="middle" fill="#A5B4FC" fontSize="10.5" fontWeight="600" letterSpacing="1.5">
                CARE RING
              </text>
            </motion.g>
          </svg>
        </div>
      </div>

      {/* Bottom tagline */}
      <div className="relative z-10 space-y-2 max-w-xl">
        <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white m-0 leading-tight">
          Predict early. Explain clearly. Coordinate care. Track outcomes.
        </h1>
        <p className="text-xs sm:text-sm text-slate-300 m-0">
          Calibrated 30-day readmission risk with transparent feature paths, clinician-owned discharge review, and deterministic post-discharge SLA tracking.
        </p>
      </div>
    </div>
  );
}
