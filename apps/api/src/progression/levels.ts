import type { LevelInfo } from "@tutor/shared";
import { LEVEL_CURVE, LEVEL_NAMES } from "./config.ts";

export const LEVELS: LevelInfo[] = LEVEL_NAMES.map((name, i) => ({
  level: i + 1,
  name,
  minXp: Math.round((LEVEL_CURVE.base * Math.pow(i, LEVEL_CURVE.exponent)) / 10) * 10,
}));

export function levelFor(totalXp: number): LevelInfo {
  let cur = LEVELS[0];
  for (const l of LEVELS) if (totalXp >= l.minXp) cur = l;
  return cur;
}

export function levelProgress(totalXp: number) {
  const cur = levelFor(totalXp);
  const next = LEVELS[cur.level] ?? null;
  const progress = next ? (totalXp - cur.minXp) / (next.minXp - cur.minXp) : 1;
  return { ...cur, totalXp, next, progress: Math.max(0, Math.min(1, progress)) };
}
