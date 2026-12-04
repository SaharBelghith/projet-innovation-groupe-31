/**
 * Learning progression (streaks, XP, levels, challenges) — read models shared by the API and the UIs.
 * Every value here is computed server-side from verified learning events; nothing is writable by clients.
 */

export type ChallengePeriod = "daily" | "weekly";
export type ChallengeStatus = "active" | "completed" | "expired";
export type ChallengeMetric =
  | "sessions_completed"
  | "correct_answers"
  | "exercises_solved"
  | "concepts_mastered"
  | "lessons_completed"
  | "exercise_mastered"
  | "struggled_mastered";

export interface ChallengeView {
  id: string;
  period: ChallengePeriod;
  title: string;
  description: string;
  objective: string;
  metric: ChallengeMetric;
  progress: number;
  target: number;
  xpReward: number;
  difficulty: "easy" | "medium" | "hard";
  /** Why this challenge was chosen for this learner (personalisation rule), learner-facing. */
  reason?: string;
  expiresAt: string;
  status: ChallengeStatus;
  completedAt?: string;
}

export interface XpEntry {
  id: number;
  amount: number;
  reason: string;
  label: string;
  createdAt: string;
}

export type AchievementKind = "level_up" | "streak_milestone" | "challenge_completed" | "weekly_sweep" | "lesson_completed";
export interface AchievementView {
  id: number;
  kind: AchievementKind;
  title: string;
  detail: string;
  xp: number;
  createdAt: string;
  seen: boolean;
  /** level_up only */
  fromLevel?: number;
  toLevel?: number;
}

export interface LevelInfo {
  level: number;
  name: string;
  /** XP needed to reach `level`. */
  minXp: number;
}

export type DayState = "active" | "protected" | "missed" | "today" | "upcoming";
export type StreakStatus = "active_today" | "pending_today" | "freeze_ready" | "inactive";

export interface ProgressionSummary {
  timezone: string;
  today: string;
  level: {
    level: number;
    name: string;
    totalXp: number;
    levelMinXp: number;
    nextLevel: LevelInfo | null;
    /** 0..1 progress inside the current level. */
    progress: number;
  };
  streak: {
    current: number;
    longest: number;
    totalActiveDays: number;
    lastActiveDate: string | null;
    status: StreakStatus;
    freezes: { available: number; max: number };
    nextMilestone: { days: number; xp: number } | null;
    milestones: { days: number; xp: number; reached: boolean }[];
  };
  /** Last 7 local days, oldest first. */
  week: { date: string; weekday: string; state: DayState }[];
  challenges: {
    daily: ChallengeView[];
    weekly: ChallengeView[];
    weeklyBonus: { xp: number; earned: boolean };
    dailyResetsAt: string;
    weeklyResetsAt: string;
  };
  recentXp: XpEntry[];
  achievements: AchievementView[];
  levels: LevelInfo[];
}

/** Pushed live to the tutor UI (non-blocking toasts during a session). */
export type ProgressionEvent =
  | { kind: "xp"; amount: number; label: string }
  | { kind: "level_up"; fromLevel: number; toLevel: number; name: string }
  | { kind: "streak_milestone"; days: number; xp: number }
  | { kind: "challenge_completed"; title: string; xp: number; period: ChallengePeriod };
