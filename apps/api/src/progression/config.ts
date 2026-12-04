/**
 * Centralised reward configuration. Change values here only — every award references these constants,
 * and the ledger stores the amount actually granted, so past history is never rewritten.
 */
export const XP_REWARDS = {
  lesson_completed: 30,
  exercise_solved: 25,
  exercise_solved_hard: 50,
  concept_mastered: 70,
  session_completed: 20,
  /** Bonus when every weekly challenge of a week is completed. */
  weekly_sweep: 100,
} as const;

/** Hard cap per ledger row (also enforced by a CHECK constraint). */
export const MAX_XP_PER_TRANSACTION = 1000;

export const STREAK_MILESTONES = [
  { days: 3, xp: 30 },
  { days: 7, xp: 70 },
  { days: 14, xp: 150 },
  { days: 30, xp: 300 },
  { days: 60, xp: 600 },
  { days: 100, xp: 1000 },
] as const;

/**
 * Streak freeze: earned on each streak milestone, at most MAX held. Used automatically — and only —
 * when exactly one calendar day is missed between two learning days. Never sold, never punitive.
 */
export const STREAK_FREEZE = { max: 2, earnedPerMilestone: 1 } as const;

export const LEVEL_NAMES = [
  "Beginner",
  "Explorer",
  "Curious Mind",
  "Knowledge Explorer",
  "Problem Solver",
  "Critical Thinker",
  "Advanced Learner",
  "Expert",
  "Master",
  "Learning Champion",
] as const;

/**
 * XP needed to reach level L:  round10(base × (L − 1)^exponent).
 * With base 100 / exponent 1.5 → 0, 100, 280, 520, 800, 1120, 1470, 1850, 2260, 2700.
 * Each level needs more XP than the previous one (progressively harder).
 */
export const LEVEL_CURVE = { base: 100, exponent: 1.5 } as const;

/** Learning gaps used for challenge personalisation. */
export const PERSONALISATION = {
  /** No learning activity for this many days → easy re-engagement challenges. */
  returningAfterDays: 3,
  /** At least this many masteries in the last 7 days → more ambitious challenges. */
  fastMasteries7d: 3,
  /** Failed attempts (not yet mastered) that flag an exercise as a weak spot. */
  struggleFailedAttempts: 2,
} as const;
