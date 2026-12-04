import { useEffect, useRef } from "react";
import type { TutorActivity } from "./useAvatarState.ts";

/**
 * Fallback avatars, used whenever Google's real-time video avatar is unavailable. Both are labelled on the stage.
 *  - Illustrated: an SVG character (clearly not a real person). Its mouth opens with the measured voice
 *    volume of the real tutor audio — volume-driven, not phoneme lip-sync, and labelled as such.
 *  - Portrait: a host-provided still photo. Never animated, so no simulated lip-sync on a real face;
 *    speaking is shown by the halo and the waveform only.
 */
export function AvatarFallback(p: { mode: "illustrated" | "portrait"; name: string; activity: TutorActivity; getLevel: () => number; portraitUrl?: string }) {
  return p.mode === "portrait" && p.portraitUrl ? <Portrait {...p} url={p.portraitUrl} /> : <Illustrated {...p} />;
}

function useLevelLoop(getLevel: () => number, apply: (smooth: number, t: number) => void) {
  useEffect(() => {
    let raf = 0;
    let smooth = 0;
    const tick = (t: number) => {
      smooth += (getLevel() - smooth) * 0.35;
      apply(smooth, t);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [getLevel, apply]);
}

function Portrait({ name, url, activity, getLevel }: { name: string; url: string; activity: TutorActivity; getLevel: () => number }) {
  const halo = useRef<HTMLDivElement>(null);
  const apply = useRef((s: number) => {
    if (halo.current) halo.current.style.opacity = String(0.25 + s * 0.75);
  }).current;
  useLevelLoop(getLevel, apply);
  return (
    <div className="relative aspect-[3/4] h-full max-h-[62vh]">
      <div ref={halo} className="absolute -inset-3 rounded-[34px] bg-gradient-to-b from-cyan-400/60 to-blue-600/60 opacity-25 blur-xl transition-opacity" aria-hidden />
      <img src={url} alt={`${name}, AI tutor (still photo)`} className={`relative h-full w-full rounded-[28px] object-cover ring-1 ring-white/15 ${activity === "listening" ? "ring-2 ring-cyan-300/70" : ""}`} />
    </div>
  );
}

function Illustrated({ name, activity, getLevel }: { name: string; activity: TutorActivity; getLevel: () => number }) {
  const mouth = useRef<SVGEllipseElement>(null);
  const glow = useRef<SVGCircleElement>(null);
  const eyes = useRef<SVGGElement>(null);
  const head = useRef<SVGGElement>(null);
  const blink = useRef(performance.now() + 2500);
  const apply = useRef((s: number, t: number) => {
    mouth.current?.setAttribute("ry", String(2 + s * 13));
    mouth.current?.setAttribute("rx", String(13 + s * 3));
    glow.current?.setAttribute("r", String(124 + s * 20));
    glow.current?.setAttribute("opacity", String(0.18 + s * 0.5));
    // Gentle idle head motion (a drawing, not a person — purely decorative).
    head.current?.setAttribute("transform", `rotate(${Math.sin(t / 1900) * 1.6} 150 150) translate(0 ${Math.sin(t / 1400) * 1.5})`);
    if (eyes.current) {
      const b = blink.current;
      eyes.current.setAttribute("transform", t > b && t < b + 140 ? "translate(0 124) scale(1 0.1) translate(0 -124)" : "");
      if (t > b + 140) blink.current = t + 2500 + Math.random() * 3000;
    }
  }).current;
  useLevelLoop(getLevel, apply);

  return (
    <div className="relative flex items-center justify-center" role="img" aria-label={`${name}, illustrated AI tutor avatar, ${activity}`}>
      {activity === "listening" && <span className="pulse-ring absolute h-72 w-72 rounded-full border-2 border-cyan-300/70 sm:h-96 sm:w-96" />}
      <svg viewBox="0 0 300 300" className="h-64 w-64 drop-shadow-[0_25px_60px_rgba(37,99,235,0.45)] sm:h-80 sm:w-80 lg:h-96 lg:w-96">
        <defs>
          <radialGradient id="av-bg" cx="50%" cy="38%" r="70%">
            <stop offset="0%" stopColor="#1e3a8a" />
            <stop offset="100%" stopColor="#0b1638" />
          </radialGradient>
          <linearGradient id="av-hair" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#1f2937" />
            <stop offset="100%" stopColor="#0f172a" />
          </linearGradient>
          <linearGradient id="av-suit" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#2563eb" />
            <stop offset="100%" stopColor="#1e3a8a" />
          </linearGradient>
        </defs>
        <circle ref={glow} cx="150" cy="150" r="124" fill="#22d3ee" opacity="0.18" />
        <circle cx="150" cy="150" r="116" fill="url(#av-bg)" stroke="#38bdf8" strokeOpacity="0.35" strokeWidth="1.5" />
        <g ref={head}>
          <path d="M66 266c10-40 46-62 84-62s74 22 84 62" fill="url(#av-suit)" />
          <path d="M136 206l14 18 14-18" fill="#e0f2fe" />
          <rect x="134" y="178" width="32" height="32" rx="12" fill="#e7b896" />
          <ellipse cx="150" cy="130" rx="53" ry="61" fill="#f1c9a5" />
          <path d="M96 128c-8-52 24-82 58-82s64 28 56 80c-9-22-28-38-56-40-26 2-46 18-58 42z" fill="url(#av-hair)" />
          <g ref={eyes}>
            <ellipse cx="129" cy="126" rx="5.5" ry="6.5" fill="#0f172a" />
            <ellipse cx="171" cy="126" rx="5.5" ry="6.5" fill="#0f172a" />
            <circle cx="131" cy="123" r="1.8" fill="#fff" />
            <circle cx="173" cy="123" r="1.8" fill="#fff" />
          </g>
          <path d="M118 111q11-6 22 0M160 111q11-6 22 0" stroke="#3f2a1d" strokeWidth="3" fill="none" strokeLinecap="round" />
          <ellipse ref={mouth} cx="150" cy="162" rx="13" ry="2" fill="#9f1239" />
        </g>
        {activity === "thinking" && (
          <g fill="#67e8f9">
            {[0, 1, 2].map((i) => (
              <circle key={i} cx={212 + i * 14} cy={70 - i * 6} r={4 + i}>
                <animate attributeName="opacity" values="0.2;1;0.2" dur="1.2s" begin={`${i * 0.2}s`} repeatCount="indefinite" />
              </circle>
            ))}
          </g>
        )}
      </svg>
    </div>
  );
}
