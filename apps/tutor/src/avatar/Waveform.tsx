import { useEffect, useRef } from "react";

/**
 * Audio-reactive waveform drawn from REAL signals only:
 *  - tutor speaking → frequency bands of the tutor's output audio (Web Audio analyser)
 *  - learner speaking → microphone level history
 * When nothing is measured, it rests flat (no decorative fake motion).
 */
export function Waveform({ getBands, bars = 40, className = "" }: { getBands: (n: number, out: Float32Array) => Float32Array; bars?: number; className?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = canvas.current!;
    const ctx = c.getContext("2d")!;
    const half = Math.ceil(bars / 2);
    const buf = new Float32Array(half);
    const shown = new Float32Array(bars);
    let raf = 0;
    const draw = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = c.clientWidth;
      const h = c.clientHeight;
      if (c.width !== w * dpr || c.height !== h * dpr) {
        c.width = w * dpr;
        c.height = h * dpr;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      getBands(half, buf); // low frequencies in the centre, mirrored outwards
      const grad = ctx.createLinearGradient(0, 0, w, 0);
      grad.addColorStop(0, "#22d3ee");
      grad.addColorStop(0.5, "#3b82f6");
      grad.addColorStop(1, "#22d3ee");
      ctx.fillStyle = grad;
      const gap = 3;
      const bw = Math.max(2, (w - gap * (bars - 1)) / bars);
      for (let i = 0; i < bars; i++) {
        const v = buf[Math.min(half - 1, Math.floor(Math.abs(i - (bars - 1) / 2)))];
        shown[i] += (v - shown[i]) * 0.4;
        const bh = Math.max(2, shown[i] * h);
        const x = i * (bw + gap);
        ctx.globalAlpha = 0.35 + shown[i] * 0.65;
        ctx.beginPath();
        ctx.roundRect(x, (h - bh) / 2, bw, bh, bw / 2);
        ctx.fill();
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [getBands, bars]);
  return <canvas ref={canvas} className={`h-10 w-full ${className}`} aria-hidden data-testid="waveform" />;
}
