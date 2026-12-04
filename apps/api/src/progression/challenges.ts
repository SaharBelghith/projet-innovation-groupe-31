import type { ChallengeMetric, ChallengePeriod } from "@tutor/shared";
import { PERSONALISATION } from "./config.ts";

/** What the generator knows about a learner — derived from verified history only. */
export interface LearnerProfile {
  hasHistory: boolean;
  daysSinceActive: number | null;
  masteries7d: number;
  /** Not yet mastered, with repeated failed attempts (weak spots). */
  struggling: { courseId: string; exerciseId: string; title: string }[];
  /** Not yet mastered exercises from the learner's courses, easiest first. */
  unmastered: { courseId: string; exerciseId: string; title: string; difficulty: "easy" | "medium" | "hard" }[];
  unmasteredConcepts: number;
  incompleteCourse: { courseId: string; title: string } | null;
  catalogSize: number;
}

export type Segment = "new" | "returning" | "fast" | "steady";

export interface ChallengeSpec {
  slot: number;
  template: string;
  title: string;
  description: string;
  objective: string;
  metric: ChallengeMetric;
  target: number;
  xp: number;
  difficulty: "easy" | "medium" | "hard";
  reason?: string;
  courseId?: string;
  exerciseId?: string;
}

export function segmentOf(p: LearnerProfile): Segment {
  if (!p.hasHistory) return "new";
  if (p.daysSinceActive !== null && p.daysSinceActive >= PERSONALISATION.returningAfterDays) return "returning";
  if (p.masteries7d >= PERSONALISATION.fastMasteries7d) return "fast";
  return "steady";
}

const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
/** Never ask for more distinct exercises than the learner's courses contain. */
const capByCatalog = (n: number, p: LearnerProfile) => (p.catalogSize > 0 ? Math.max(1, Math.min(n, p.catalogSize)) : n);

/**
 * Deterministic, rule-based challenge planner. The same profile always yields the same challenges.
 * Every objective maps to a server-verified metric; targets and XP come from fixed tiers, never from a model.
 */
export function planChallenges(period: ChallengePeriod, p: LearnerProfile): ChallengeSpec[] {
  const seg = segmentOf(p);
  return period === "daily" ? planDaily(seg, p) : planWeekly(seg, p);
}

function planDaily(seg: Segment, p: LearnerProfile): ChallengeSpec[] {
  const out: ChallengeSpec[] = [];
  out.push(
    seg === "returning"
      ? {
          slot: 0, template: "daily_reengage", title: "Welcome back session", difficulty: "easy",
          description: "Pick up where you left off: complete one tutor session and work on any exercise.",
          objective: "Complete 1 learning session", metric: "sessions_completed", target: 1, xp: 25,
          reason: `You haven't studied for ${p.daysSinceActive} days — an easy restart.`,
        }
      : {
          slot: 0, template: "daily_session", title: "Show up today", difficulty: "easy",
          description: "Complete one tutor session in which you work on at least one exercise.",
          objective: "Complete 1 learning session", metric: "sessions_completed", target: 1, xp: 20,
        },
  );

  if (seg === "new" || seg === "returning") {
    out.push({
      slot: 1, template: "daily_correct_1", title: "First correct answer", difficulty: "easy",
      description: "Give one answer that the tutor validates as correct.",
      objective: "Answer 1 question correctly", metric: "correct_answers", target: 1, xp: 25,
    });
  } else {
    const n = capByCatalog(seg === "fast" ? 3 : 2, p);
    out.push({
      slot: 1, template: seg === "fast" ? "daily_solve_3" : "daily_solve_2", title: seg === "fast" ? "Problem-solving streak" : "Practice makes progress",
      difficulty: seg === "fast" ? "hard" : "medium",
      description: `Solve ${plural(n, "different exercise")} with the tutor today.`,
      objective: `Solve ${plural(n, "exercise")}`, metric: "exercises_solved", target: n, xp: seg === "fast" ? 60 : 40,
      reason: seg === "fast" ? "You're progressing quickly — here's a bigger goal." : undefined,
    });
  }

  const weak = p.struggling[0];
  const stretch = [...p.unmastered].reverse().find((e) => e.difficulty !== "easy");
  const next = p.unmastered[0];
  if (weak) {
    out.push({
      slot: 2, template: "daily_review", title: `Revisit: ${weak.title}`, difficulty: "medium",
      description: "This one was tricky last time. Work through it again with the tutor until it clicks.",
      objective: `Master “${weak.title}”`, metric: "exercise_mastered", target: 1, xp: 50,
      courseId: weak.courseId, exerciseId: weak.exerciseId, reason: "Based on an exercise you found difficult.",
    });
  } else if (seg === "fast" && stretch) {
    out.push({
      slot: 2, template: "daily_stretch", title: `Stretch goal: ${stretch.title}`, difficulty: "hard",
      description: "Take on a more advanced exercise from your course.",
      objective: `Master “${stretch.title}”`, metric: "exercise_mastered", target: 1, xp: 60,
      courseId: stretch.courseId, exerciseId: stretch.exerciseId, reason: "You've mastered the basics — time for something harder.",
    });
  } else if (next) {
    out.push({
      slot: 2, template: "daily_next", title: `Next step: ${next.title}`, difficulty: next.difficulty === "hard" ? "hard" : "medium",
      description: "Master the next exercise in your course.",
      objective: `Master “${next.title}”`, metric: "exercise_mastered", target: 1, xp: 40,
      courseId: next.courseId, exerciseId: next.exerciseId, reason: "Next up in your course.",
    });
  } else if (p.catalogSize > 0) {
    out.push({
      slot: 2, template: "daily_refresh", title: "Keep it fresh", difficulty: "easy",
      description: "You've mastered every exercise available. Solve one again to keep the knowledge sharp.",
      objective: "Solve 1 exercise", metric: "exercises_solved", target: 1, xp: 25,
      reason: "Everything mastered — spaced review helps you remember.",
    });
  } else {
    out.push({
      slot: 2, template: "daily_concept", title: "Master a concept", difficulty: "medium",
      description: "Reach mastery on any exercise to unlock a new concept.",
      objective: "Master 1 new concept", metric: "concepts_mastered", target: 1, xp: 40,
    });
  }
  return out;
}

function planWeekly(seg: Segment, p: LearnerProfile): ChallengeSpec[] {
  const out: ChallengeSpec[] = [];
  const ambitious = seg === "steady" || seg === "fast";
  const sessions = ambitious ? 5 : 3;
  out.push({
    slot: 0, template: `weekly_sessions_${sessions}`, title: "Consistent learner", difficulty: ambitious ? "medium" : "easy",
    description: `Complete ${sessions} learning sessions this week.`,
    objective: `Complete ${sessions} learning sessions`, metric: "sessions_completed", target: sessions, xp: ambitious ? 150 : 100,
  });

  if (p.unmasteredConcepts > 0 || !p.hasHistory) {
    const want = seg === "fast" ? 4 : seg === "steady" ? 3 : 2;
    const n = p.hasHistory ? Math.max(1, Math.min(want, p.unmasteredConcepts)) : want;
    out.push({
      slot: 1, template: `weekly_concepts_${n}`, title: "Concept collector", difficulty: n >= 3 ? "hard" : "medium",
      description: `Master ${plural(n, "new concept")} from your courses this week.`,
      objective: `Master ${plural(n, "new concept")}`, metric: "concepts_mastered", target: n, xp: 80 + 40 * n,
    });
  } else {
    const n = capByCatalog(5, p);
    out.push({
      slot: 1, template: "weekly_review", title: "Spaced review", difficulty: "medium",
      description: `Solve ${plural(n, "different exercise")} this week to consolidate what you know.`,
      objective: `Solve ${plural(n, "exercise")}`, metric: "exercises_solved", target: n, xp: 120,
      reason: "You've mastered all concepts available — review keeps them sharp.",
    });
  }

  if (p.incompleteCourse) {
    out.push({
      slot: 2, template: "weekly_module", title: `Finish “${p.incompleteCourse.title}”`, difficulty: "hard",
      description: "Master every exercise of this course to complete the full module.",
      objective: "Complete 1 full learning module", metric: "lessons_completed", target: 1, xp: 200,
      courseId: p.incompleteCourse.courseId, reason: "You've started this module — see it through.",
    });
  } else if (p.struggling.length) {
    const n = Math.min(2, p.struggling.length);
    out.push({
      slot: 2, template: "weekly_weak_spots", title: "Strengthen weak spots", difficulty: "medium",
      description: `Master ${plural(n, "exercise")} you previously found difficult.`,
      objective: `Master ${plural(n, "previously difficult exercise")}`, metric: "struggled_mastered", target: n, xp: 150,
      reason: "Improving where you struggled is the fastest way to progress.",
    });
  } else {
    const n = seg === "fast" ? 10 : 6;
    out.push({
      slot: 2, template: `weekly_correct_${n}`, title: "Sharp thinker", difficulty: seg === "fast" ? "hard" : "medium",
      description: `Give ${n} answers that the tutor validates as correct this week.`,
      objective: `Answer ${n} questions correctly`, metric: "correct_answers", target: n, xp: seg === "fast" ? 150 : 100,
    });
  }
  return out;
}
