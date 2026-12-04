import type { DayState, StreakStatus } from "@tutor/shared";
import { addDays, daysBetween, weekday } from "./time.ts";

/**
 * Pure streak computation from verified activity days (+ days protected by a streak freeze).
 * A protected day keeps a streak alive but does not add to its length.
 */
export interface StreakInput {
  activeDays: string[]; // YYYY-MM-DD, any order, unique
  protectedDays: string[];
  today: string;
  freezesAvailable: number;
}

/** Length and start date of the run ending at `end` (end must be active). */
export function runEndingAt(end: string, active: Set<string>, prot: Set<string>) {
  let length = 0;
  let start = end;
  for (let d = end; active.has(d) || prot.has(d); d = addDays(d, -1)) {
    if (active.has(d)) {
      length++;
      start = d;
    }
  }
  return { length, start };
}

export function computeStreak(i: StreakInput) {
  const active = new Set(i.activeDays);
  const prot = new Set(i.protectedDays);
  const sorted = [...active].sort();
  const last = sorted[sorted.length - 1] ?? null;

  // Longest: forward scan, a gap is bridged only by protected days.
  let longest = 0;
  let run = 0;
  let prev: string | null = null;
  for (const d of sorted) {
    if (prev) {
      let bridged = true;
      for (let g = addDays(prev, 1); g < d; g = addDays(g, 1)) if (!prot.has(g)) bridged = false;
      run = bridged ? run + 1 : 1;
    } else run = 1;
    longest = Math.max(longest, run);
    prev = d;
  }

  let current = 0;
  let status: StreakStatus = "inactive";
  if (last) {
    const gap = daysBetween(last, i.today); // 0 = learned today
    const bridgedToToday = (() => {
      for (let g = addDays(last, 1); g < i.today; g = addDays(g, 1)) if (!prot.has(g)) return false;
      return true;
    })();
    const len = runEndingAt(last, active, prot).length;
    if (gap === 0) [current, status] = [len, "active_today"];
    else if (gap === 1 || bridgedToToday) [current, status] = [len, "pending_today"];
    // Exactly one missed day and a freeze in hand: the freeze is applied when the learner learns today.
    else if (gap === 2 && i.freezesAvailable > 0) [current, status] = [len, "freeze_ready"];
  }
  return { current, longest, totalActiveDays: active.size, lastActiveDate: last, status };
}

export function weekView(today: string, activeDays: Set<string>, protectedDays: Set<string>) {
  const out: { date: string; weekday: string; state: DayState }[] = [];
  for (let k = 6; k >= 0; k--) {
    const d = addDays(today, -k);
    const state: DayState = activeDays.has(d) ? "active" : protectedDays.has(d) ? "protected" : d === today ? "today" : "missed";
    out.push({ date: d, weekday: weekday(d), state });
  }
  return out;
}
