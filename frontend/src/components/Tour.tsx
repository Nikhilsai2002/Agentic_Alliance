import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";

export interface TourStep {
  /** Page to show for this step (navigated to automatically). */
  route?: string;
  /** `data-tour` value of the element to highlight. Omit for a centred card. */
  target?: string;
  title: string;
  body: string;
}

const PAD = 8; // spotlight padding around the target
const GAP = 14; // distance between spotlight and popup
const POP_W = 360;

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

function findTarget(name: string): HTMLElement | null {
  const all = Array.from(document.querySelectorAll<HTMLElement>(`[data-tour="${name}"]`));
  // Prefer a visible match (e.g. the sidebar is hidden on phones)
  return all.find((el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden") ?? null;
}

/**
 * Guided tour: dims the app, spotlights one element per step, scrolls the page so the
 * element is in view and switches pages when a step lives elsewhere.
 */
export function Tour({ steps, onClose }: { steps: TourStep[]; onClose: (finished: boolean) => void }) {
  const [i, setI] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [searching, setSearching] = useState(true);
  const nav = useNavigate();
  const loc = useLocation();
  const popRef = useRef<HTMLDivElement>(null);
  const elRef = useRef<HTMLElement | null>(null);
  const step = steps[i];
  const last = i === steps.length - 1;

  // 1. Go to the step's page.
  useEffect(() => {
    if (step.route && loc.pathname + loc.search !== step.route && loc.pathname !== step.route.split("?")[0]) {
      nav(step.route);
    }
  }, [i]); // eslint-disable-line react-hooks/exhaustive-deps

  // 2. Wait for the target to render, then scroll it into view and track its position.
  useEffect(() => {
    elRef.current = null;
    setRect(null);
    if (!step.target) {
      setSearching(false);
      window.scrollTo({ top: 0, behavior: reducedMotion() ? "auto" : "smooth" });
      return;
    }
    setSearching(true);
    let cancelled = false;
    let raf = 0;
    const started = performance.now();
    const track = (until: number) => {
      const tick = () => {
        if (cancelled || !elRef.current) return;
        setRect(elRef.current.getBoundingClientRect());
        if (performance.now() < until) raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    };
    const poll = () => {
      if (cancelled) return;
      const el = findTarget(step.target!);
      if (el) {
        elRef.current = el;
        setSearching(false);
        // Tall targets: bring their top into view; others: centre them
        const tallEl = el.getBoundingClientRect().height > window.innerHeight * 0.55;
        el.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: tallEl ? "start" : "center", inline: "nearest" });
        track(performance.now() + 900); // follow the smooth scroll
        return;
      }
      if (performance.now() - started > 5000) {
        setSearching(false); // not on screen (e.g. empty list): show a centred card instead
        return;
      }
      setTimeout(poll, 120);
    };
    poll();
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    };
  }, [i, loc.pathname]); // eslint-disable-line react-hooks/exhaustive-deps

  // 3. Keep the spotlight attached while the user scrolls or resizes.
  useEffect(() => {
    const update = () => elRef.current && setRect(elRef.current.getBoundingClientRect());
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
    };
  }, []);

  // Move focus to the popup on every step, for keyboard and screen-reader users.
  useLayoutEffect(() => {
    if (!searching) popRef.current?.focus();
  }, [i, searching]);

  const next = useCallback(() => (last ? onClose(true) : setI((x) => x + 1)), [last, onClose]);
  const back = useCallback(() => setI((x) => Math.max(0, x - 1)), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose(false);
      else if (e.key === "ArrowRight") next();
      else if (e.key === "ArrowLeft") back();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [next, back, onClose]);

  // Popup placement: below the target if it sits in the top part of the screen, else above.
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const mobile = vw < 640;
  let style: React.CSSProperties;
  let arrow: "up" | "down" | null = null;
  const tall = !!rect && rect.height > vh * 0.55;
  if (!rect || mobile) {
    style = mobile && rect ? { left: 12, right: 12, bottom: 12 } : { left: "50%", top: "50%", transform: "translate(-50%, -50%)" };
  } else if (tall) {
    // Big targets (long tables): dock the popup in the corner so it reads as an overlay card
    style = { right: 24, bottom: 24 };
  } else {
    const left = Math.min(Math.max(12, rect.left), vw - POP_W - 12);
    if (rect.bottom + GAP + 220 < vh || rect.top < vh * 0.45) {
      style = { left, top: Math.min(rect.bottom + PAD + GAP, vh - 240) };
      arrow = "up";
    } else {
      style = { left, bottom: vh - rect.top + PAD + GAP };
      arrow = "down";
    }
  }

  return (
    <div className="tour-root">
      {/* Blocks clicks on the app while the guide is open */}
      <div className={`tour-backdrop ${rect ? "" : "dim"}`} onClick={(e) => e.stopPropagation()} />
      {rect && (
        <div className="tour-spotlight" aria-hidden="true" style={{
          top: rect.top - PAD, left: rect.left - PAD, width: rect.width + PAD * 2, height: rect.height + PAD * 2,
        }} />
      )}
      <div ref={popRef} className={`tour-pop ${arrow ? `arrow-${arrow}` : ""} ${mobile ? "mobile" : ""}`} style={{ ...style, width: mobile ? undefined : POP_W }}
           role="dialog" aria-modal="true" aria-labelledby="tour-title" aria-describedby="tour-body" tabIndex={-1}>
        <div className="tour-progress" aria-label={`Step ${i + 1} of ${steps.length}`}>
          {steps.map((_, k) => <span key={k} className={k === i ? "on" : k < i ? "done" : ""} />)}
        </div>
        <h2 id="tour-title">{step.title}</h2>
        <p id="tour-body">{searching ? "Loading this part of the screen…" : step.body}</p>
        <div className="tour-actions">
          <button className="btn ghost small" onClick={() => onClose(false)}>Skip guide</button>
          <span className="spacer" />
          <span className="muted">{i + 1} / {steps.length}</span>
          {i > 0 && <button className="btn small" onClick={back}>Back</button>}
          <button className="btn primary small" onClick={next} autoFocus>{last ? "Finish" : "Next"}</button>
        </div>
      </div>
    </div>
  );
}
