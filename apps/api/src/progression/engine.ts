import type { FastifyBaseLogger } from "fastify";
import type {
  AchievementView,
  ChallengeMetric,
  ChallengePeriod,
  ChallengeView,
  CreateSessionRequest,
  ProgressionEvent,
  ProgressionSummary,
  XpEntry,
} from "@tutor/shared";
import { deterministicUuid } from "../security.ts";
import type { Session } from "../sessions/store.ts";
import type { StatementInput } from "../xapi/statements.ts";
import { planChallenges, type LearnerProfile } from "./challenges.ts";
import { MAX_XP_PER_TRANSACTION, PERSONALISATION, STREAK_FREEZE, STREAK_MILESTONES, XP_REWARDS } from "./config.ts";
import type { ProgressionDb } from "./db.ts";
import { LEVELS, levelFor, levelProgress } from "./levels.ts";
import { computeStreak, runEndingAt, weekView } from "./streaks.ts";
import { addDays, daysBetween, isValidTimeZone, localDate, startOfLocalDay, weekStart } from "./time.ts";

type Reason =
  | "exercise_solved"
  | "exercise_solved_hard"
  | "concept_mastered"
  | "lesson_completed"
  | "session_completed"
  | "challenge_completed"
  | "streak_milestone"
  | "weekly_sweep";

interface LearnerRow {
  learner_key: string;
  timezone: string;
  total_xp: number;
  level: number;
  streak_freezes: number;
}
interface ChallengeRow {
  id: string;
  period: ChallengePeriod;
  period_key: string;
  title: string;
  description: string;
  objective: string;
  metric: ChallengeMetric;
  course_id: string | null;
  exercise_id: string | null;
  target: number;
  progress: number;
  xp_reward: number;
  difficulty: "easy" | "medium" | "hard";
  reason: string | null;
  starts_at: number;
  expires_at: number;
  completed_at: number | null;
}
interface Metric {
  metric: ChallengeMetric;
  ref: string;
  courseId?: string;
  exerciseId?: string;
}
interface Ctx {
  key: string;
  learner: LearnerRow;
  ts: number;
  day: string;
  sessionId?: string;
  eventId?: string;
  events: ProgressionEvent[];
  metrics: Metric[];
}

export const learnerKeyOf = (hostId: string, learnerId: string) => `${hostId}:${learnerId}`;

export interface ProgressionHooks {
  /** Test-only fault injection: called after each ledger insert, inside the transaction. */
  afterAward?: (reason: Reason) => void;
}

/**
 * Reward engine. Consumes the server-generated xAPI events (launched / answered / mastered / completed)
 * and turns verified learning progress into XP, levels, streaks and challenge progress.
 *
 *  - Only server-side events enter here; no endpoint accepts XP, progress or completion from clients.
 *  - One xAPI statement = one atomic transaction (BEGIN IMMEDIATE … COMMIT); any error rolls back everything.
 *  - Statement ids are deterministic, so a replayed/duplicated statement is a no-op (processed_events).
 *  - Each reward is unique per (learner, reason, source_ref) — the same achievement can never pay twice.
 */
export class ProgressionService {
  constructor(
    readonly store: ProgressionDb,
    private log: FastifyBaseLogger,
    private now: () => number = Date.now,
    private hooks: ProgressionHooks = {},
  ) {}

  // ───────────────────────────── Writes (server events only) ─────────────────────────────

  /** Called on POST /sessions: upserts the learner (time zone) and the public course catalogue. */
  registerSession(s: Session, req: Pick<CreateSessionRequest, "learnerTimezone">) {
    const key = learnerKeyOf(s.host.id, s.learnerId);
    const t = this.now();
    const tz = req.learnerTimezone && isValidTimeZone(req.learnerTimezone) ? req.learnerTimezone : undefined;
    const q = this.store.q.bind(this.store);
    this.store.tx(() => {
      q(
        `INSERT INTO learners (learner_key, host_id, learner_id, timezone, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (learner_key) DO UPDATE SET timezone = COALESCE(?, timezone), updated_at = excluded.updated_at`,
      ).run(key, s.host.id, s.learnerId, tz ?? "UTC", t, t, tz ?? null);
      if (s.content.kind !== "course") return;
      const courseId = s.config.activities.courseActivityId;
      q(`INSERT INTO courses (host_id, course_id, title, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT DO UPDATE SET title = excluded.title, updated_at = excluded.updated_at`).run(s.host.id, courseId, s.content.course.title, t);
      q("INSERT OR IGNORE INTO learner_courses (learner_key, course_id, enrolled_at) VALUES (?, ?, ?)").run(key, courseId, t);
      q("DELETE FROM course_exercises WHERE host_id = ? AND course_id = ?").run(s.host.id, courseId);
      s.content.course.exercises.forEach((e, i) =>
        q("INSERT INTO course_exercises (host_id, course_id, exercise_id, title, difficulty, concepts, position) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
          s.host.id, courseId, e.id, e.title, e.difficulty, JSON.stringify(this.conceptsOf(courseId, e.id, e.concepts)), i,
        ),
      );
    });
  }

  private conceptsOf(courseId: string, exerciseId: string, concepts: string[]) {
    return concepts.length ? concepts : [`${courseId}#${exerciseId}`];
  }

  /**
   * Applies one server-generated xAPI event. Returns the progression events to show the learner.
   * Never throws into the caller's xAPI path (errors are logged; the transaction is rolled back).
   */
  onStatement(s: Session, input: StatementInput, statementId: string, ts = this.now()): ProgressionEvent[] {
    if (s.content.kind !== "course") return []; // platform-guide sessions are help, not learning progress
    const key = learnerKeyOf(s.host.id, s.learnerId);
    try {
      return this.store.tx(() => {
        const fresh = this.store.q("INSERT OR IGNORE INTO processed_events (learner_key, event_id, verb, processed_at) VALUES (?, ?, ?, ?)").run(key, statementId, input.verb, ts);
        if (!fresh.changes) return []; // duplicate delivery of the same statement
        const learner = this.learner(key);
        if (!learner) return [];
        const ctx: Ctx = { key, learner, ts, day: localDate(ts, learner.timezone), sessionId: s.id, eventId: statementId, events: [], metrics: [] };
        this.ensureChallenges(key, learner.timezone, ts); // generated before this event is applied → it counts
        let qualifying = false;
        if (input.verb === "answered") this.onAnswered(ctx, s, input);
        if (input.verb === "mastered") qualifying = this.onMastered(ctx, s, input);
        if (input.verb === "completed") qualifying = this.onCompleted(ctx, s);
        if (qualifying) this.recordActivityDay(ctx);
        this.applyMetrics(ctx);
        this.syncTotals(ctx);
        return ctx.events;
      });
    } catch (err) {
      this.log.error({ sessionId: s.id, verb: input.verb, err: (err as Error).message }, "progression.apply_failed");
      return [];
    }
  }

  private onAnswered(ctx: Ctx, s: Session, input: StatementInput) {
    if (!input.exerciseId) return;
    const courseId = s.config.activities.courseActivityId;
    const success = input.result?.success === true;
    this.store
      .q(
        `INSERT INTO exercise_progress (learner_key, course_id, exercise_id, attempts, failed_attempts, last_attempt_at) VALUES (?, ?, ?, 1, ?, ?)
         ON CONFLICT DO UPDATE SET attempts = attempts + 1, failed_attempts = failed_attempts + excluded.failed_attempts, last_attempt_at = excluded.last_attempt_at`,
      )
      .run(ctx.key, courseId, input.exerciseId, success ? 0 : 1, ctx.ts);
    if (success) ctx.metrics.push({ metric: "correct_answers", ref: ctx.eventId! });
  }

  private onMastered(ctx: Ctx, s: Session, input: StatementInput): boolean {
    if (s.content.kind !== "course" || !input.exerciseId) return false;
    const ex = s.content.course.exercises.find((e) => e.id === input.exerciseId);
    if (!ex) return false;
    const courseId = s.config.activities.courseActivityId;
    const exRef = `${courseId}|${ex.id}`;
    const row = this.store
      .q("SELECT failed_attempts, mastered_at FROM exercise_progress WHERE learner_key = ? AND course_id = ? AND exercise_id = ?")
      .get(ctx.key, courseId, ex.id) as { failed_attempts: number; mastered_at: number | null } | undefined;
    const firstMastery = !row?.mastered_at;
    this.store
      .q(
        `INSERT INTO exercise_progress (learner_key, course_id, exercise_id, attempts, mastered_at, last_attempt_at) VALUES (?, ?, ?, 1, ?, ?)
         ON CONFLICT DO UPDATE SET mastered_at = COALESCE(mastered_at, excluded.mastered_at)`,
      )
      .run(ctx.key, courseId, ex.id, ctx.ts, ctx.ts);

    if (firstMastery) {
      const hard = ex.difficulty === "hard";
      this.award(ctx, hard ? "exercise_solved_hard" : "exercise_solved", exRef, hard ? XP_REWARDS.exercise_solved_hard : XP_REWARDS.exercise_solved, `Solved “${ex.title}”`);
      for (const concept of this.conceptsOf(courseId, ex.id, ex.concepts)) {
        const isNew = this.store.q("INSERT OR IGNORE INTO learner_concepts (learner_key, concept, mastered_at) VALUES (?, ?, ?)").run(ctx.key, concept, ctx.ts).changes;
        if (!isNew) continue;
        const label = concept.includes("#") ? ex.title : concept.replace(/[-_.]/g, " ");
        this.award(ctx, "concept_mastered", concept, XP_REWARDS.concept_mastered, `New concept mastered: ${label}`);
        ctx.metrics.push({ metric: "concepts_mastered", ref: concept });
      }
      if ((row?.failed_attempts ?? 0) > 0) ctx.metrics.push({ metric: "struggled_mastered", ref: exRef });
      this.checkLessonCompleted(ctx, s.host.id, courseId);
    }
    ctx.metrics.push({ metric: "exercises_solved", ref: exRef }, { metric: "exercise_mastered", ref: exRef, courseId, exerciseId: ex.id });
    return true;
  }

  private checkLessonCompleted(ctx: Ctx, hostId: string, courseId: string) {
    const r = this.store
      .q(
        `SELECT COUNT(*) AS total, SUM(CASE WHEN p.mastered_at IS NOT NULL THEN 1 ELSE 0 END) AS done, c.title AS title
         FROM course_exercises e JOIN courses c ON c.host_id = e.host_id AND c.course_id = e.course_id
         LEFT JOIN exercise_progress p ON p.learner_key = ? AND p.course_id = e.course_id AND p.exercise_id = e.exercise_id
         WHERE e.host_id = ? AND e.course_id = ?`,
      )
      .get(ctx.key, hostId, courseId) as { total: number; done: number | null; title: string | null };
    if (!r.total || r.done !== r.total) return;
    if (this.award(ctx, "lesson_completed", courseId, XP_REWARDS.lesson_completed, `Completed lesson “${r.title}”`)) {
      this.achievement(ctx, "lesson_completed", courseId, `Lesson complete: ${r.title}`, "Every exercise of this lesson mastered.", XP_REWARDS.lesson_completed);
      ctx.metrics.push({ metric: "lessons_completed", ref: courseId, courseId });
    }
  }

  /** A session counts only if the learner actually worked on an exercise (≥ 1 evaluated answer). */
  private onCompleted(ctx: Ctx, s: Session): boolean {
    const meaningful = [...s.exercises.values()].some((e) => e.attempts > 0);
    if (!meaningful) return false;
    this.award(ctx, "session_completed", s.id, XP_REWARDS.session_completed, "Completed a learning session");
    ctx.metrics.push({ metric: "sessions_completed", ref: s.id });
    return true;
  }

  private award(ctx: Ctx, reason: Reason, sourceRef: string, amount: number, label: string): boolean {
    const amt = Math.min(MAX_XP_PER_TRANSACTION, Math.max(1, Math.round(amount)));
    const r = this.store
      .q(
        `INSERT OR IGNORE INTO xp_transactions (learner_key, amount, reason, source_ref, source_event_id, session_id, label, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(ctx.key, amt, reason, sourceRef, ctx.eventId ?? null, ctx.sessionId ?? null, label, ctx.ts);
    this.hooks.afterAward?.(reason);
    if (!r.changes) return false;
    ctx.events.push({ kind: "xp", amount: amt, label });
    return true;
  }

  private achievement(ctx: Ctx, kind: AchievementView["kind"], ref: string, title: string, detail: string, xp: number, levels?: { from: number; to: number }) {
    return this.store
      .q(
        `INSERT OR IGNORE INTO achievements (learner_key, kind, ref, title, detail, xp, from_level, to_level, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(ctx.key, kind, ref, title, detail, xp, levels?.from ?? null, levels?.to ?? null, ctx.ts).changes > 0;
  }

  // ───────────────────────────── Streaks ─────────────────────────────

  private recordActivityDay(ctx: Ctx) {
    const q = this.store.q.bind(this.store);
    const exists = q("SELECT 1 FROM learning_activity_days WHERE learner_key = ? AND local_date = ?").get(ctx.key, ctx.day);
    if (exists) {
      q("UPDATE learning_activity_days SET activities = activities + 1 WHERE learner_key = ? AND local_date = ?").run(ctx.key, ctx.day);
      return;
    }
    const prev = q("SELECT MAX(local_date) AS d FROM learning_activity_days WHERE learner_key = ? AND local_date < ?").get(ctx.key, ctx.day) as { d: string | null };
    q("INSERT INTO learning_activity_days (learner_key, local_date, activities, first_at) VALUES (?, ?, 1, ?)").run(ctx.key, ctx.day, ctx.ts);

    // Streak freeze: bridges exactly one missed day, automatically, if the learner holds one.
    if (prev.d && daysBetween(prev.d, ctx.day) === 2 && ctx.learner.streak_freezes > 0) {
      const missed = addDays(ctx.day, -1);
      if (q("INSERT OR IGNORE INTO streak_freeze_days (learner_key, local_date, used_at) VALUES (?, ?, ?)").run(ctx.key, missed, ctx.ts).changes) {
        ctx.learner.streak_freezes--;
        q("UPDATE learners SET streak_freezes = ? WHERE learner_key = ?").run(ctx.learner.streak_freezes, ctx.key);
      }
    }

    const { active, prot } = this.days(ctx.key);
    const run = runEndingAt(ctx.day, active, prot);
    for (const m of STREAK_MILESTONES) {
      if (run.length < m.days) break;
      const ref = `${m.days}:${run.start}`; // once per milestone per streak run
      if (!this.achievement(ctx, "streak_milestone", ref, `${m.days}-day streak!`, `You learned ${m.days} days in a row.`, m.xp)) continue;
      this.award(ctx, "streak_milestone", ref, m.xp, `${m.days}-day streak bonus`);
      ctx.events.push({ kind: "streak_milestone", days: m.days, xp: m.xp });
      ctx.learner.streak_freezes = Math.min(STREAK_FREEZE.max, ctx.learner.streak_freezes + STREAK_FREEZE.earnedPerMilestone);
      q("UPDATE learners SET streak_freezes = ? WHERE learner_key = ?").run(ctx.learner.streak_freezes, ctx.key);
    }
  }

  private days(key: string) {
    const active = new Set(
      (this.store.q("SELECT local_date FROM learning_activity_days WHERE learner_key = ?").all(key) as { local_date: string }[]).map((r) => r.local_date),
    );
    const prot = new Set(
      (this.store.q("SELECT local_date FROM streak_freeze_days WHERE learner_key = ?").all(key) as { local_date: string }[]).map((r) => r.local_date),
    );
    return { active, prot };
  }

  // ───────────────────────────── Challenges ─────────────────────────────

  /** Idempotent: creates the current daily/weekly challenges once per period, never replaces them. */
  ensureChallenges(key: string, tz: string, ts = this.now()) {
    const today = localDate(ts, tz);
    let profile: LearnerProfile | undefined;
    for (const period of ["daily", "weekly"] as const) {
      const pk = period === "daily" ? today : weekStart(today);
      const has = this.store.q("SELECT 1 FROM learner_challenges WHERE learner_key = ? AND period = ? AND period_key = ? LIMIT 1").get(key, period, pk);
      if (has) continue;
      profile ??= this.profile(key, today, ts);
      const startsAt = startOfLocalDay(pk, tz);
      const expiresAt = startOfLocalDay(addDays(pk, period === "daily" ? 1 : 7), tz);
      for (const c of planChallenges(period, profile)) {
        this.store
          .q(
            `INSERT OR IGNORE INTO learner_challenges (id, learner_key, period, period_key, slot, template, title, description, objective, metric,
               course_id, exercise_id, target, xp_reward, difficulty, reason, starts_at, expires_at, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            deterministicUuid(`${key}|${period}|${pk}|${c.slot}`), key, period, pk, c.slot, c.template, c.title, c.description, c.objective, c.metric,
            c.courseId ?? null, c.exerciseId ?? null, c.target, c.xp, c.difficulty, c.reason ?? null, startsAt, expiresAt, ts,
          );
      }
    }
  }

  /** Learner profile from verified history (used for personalised challenge difficulty). */
  profile(key: string, today: string, ts: number): LearnerProfile {
    const q = this.store.q.bind(this.store);
    const hostId = key.slice(0, key.indexOf(":"));
    const last = q("SELECT MAX(local_date) AS d FROM learning_activity_days WHERE learner_key = ?").get(key) as { d: string | null };
    const attempts = q("SELECT COUNT(*) AS n FROM exercise_progress WHERE learner_key = ?").get(key) as { n: number };
    const masteries7d = q("SELECT COUNT(*) AS n FROM exercise_progress WHERE learner_key = ? AND mastered_at >= ?").get(key, ts - 7 * 86_400_000) as { n: number };
    const struggling = q(
      `SELECT p.course_id AS courseId, p.exercise_id AS exerciseId, e.title AS title FROM exercise_progress p
       JOIN course_exercises e ON e.host_id = ? AND e.course_id = p.course_id AND e.exercise_id = p.exercise_id
       WHERE p.learner_key = ? AND p.mastered_at IS NULL AND p.failed_attempts >= ? ORDER BY p.failed_attempts DESC, e.position LIMIT 5`,
    ).all(hostId, key, PERSONALISATION.struggleFailedAttempts) as LearnerProfile["struggling"];
    // Courses this learner has opened through a session = the learner's actual course content.
    const unmastered = q(
      `SELECT e.course_id AS courseId, e.exercise_id AS exerciseId, e.title AS title, e.difficulty AS difficulty, e.concepts AS concepts
       FROM course_exercises e
       JOIN learner_courses mine ON mine.learner_key = ? AND mine.course_id = e.course_id
       LEFT JOIN exercise_progress p ON p.learner_key = ? AND p.course_id = e.course_id AND p.exercise_id = e.exercise_id
       WHERE e.host_id = ? AND p.mastered_at IS NULL
       ORDER BY CASE e.difficulty WHEN 'easy' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, e.position`,
    ).all(key, key, hostId) as (LearnerProfile["unmastered"][number] & { concepts: string })[];
    const known = new Set((q("SELECT concept FROM learner_concepts WHERE learner_key = ?").all(key) as { concept: string }[]).map((r) => r.concept));
    const openConcepts = new Set(unmastered.flatMap((e) => (JSON.parse(e.concepts) as string[]).filter((c) => !known.has(c))));
    const catalog = q(
      `SELECT COUNT(*) AS n FROM course_exercises WHERE host_id = ? AND course_id IN (SELECT course_id FROM learner_courses WHERE learner_key = ?)`,
    ).get(hostId, key) as { n: number };
    const incomplete = q(
      `SELECT c.course_id AS courseId, c.title AS title FROM courses c
       WHERE c.host_id = ? AND c.course_id IN (SELECT course_id FROM learner_courses WHERE learner_key = ?)
         AND EXISTS (SELECT 1 FROM course_exercises e LEFT JOIN exercise_progress p ON p.learner_key = ? AND p.course_id = e.course_id AND p.exercise_id = e.exercise_id
                     WHERE e.host_id = c.host_id AND e.course_id = c.course_id AND p.mastered_at IS NULL)
       LIMIT 1`,
    ).get(hostId, key, key) as LearnerProfile["incompleteCourse"] | undefined;
    return {
      hasHistory: attempts.n > 0 || !!last.d,
      daysSinceActive: last.d ? daysBetween(last.d, today) : null,
      masteries7d: masteries7d.n,
      struggling,
      unmastered: unmastered.map(({ concepts: _c, ...e }) => e),
      unmasteredConcepts: openConcepts.size,
      incompleteCourse: incomplete ?? null,
      catalogSize: catalog.n,
    };
  }

  private applyMetrics(ctx: Ctx) {
    if (!ctx.metrics.length) return;
    const q = this.store.q.bind(this.store);
    const active = q("SELECT * FROM learner_challenges WHERE learner_key = ? AND completed_at IS NULL AND starts_at <= ? AND expires_at > ?").all(ctx.key, ctx.ts, ctx.ts) as unknown as ChallengeRow[];
    const touchedWeeks = new Set<string>();
    for (const c of active) {
      let changed = false;
      for (const m of ctx.metrics) {
        if (m.metric !== c.metric) continue;
        if (c.exercise_id && (m.exerciseId !== c.exercise_id || m.courseId !== c.course_id)) continue;
        if (c.course_id && !c.exercise_id && m.courseId !== c.course_id) continue;
        if (q("INSERT OR IGNORE INTO challenge_progress (challenge_id, ref, created_at) VALUES (?, ?, ?)").run(c.id, m.ref, ctx.ts).changes) changed = true;
      }
      if (!changed) continue;
      const n = (q("SELECT COUNT(*) AS n FROM challenge_progress WHERE challenge_id = ?").get(c.id) as { n: number }).n;
      const progress = Math.min(c.target, n);
      const done = progress >= c.target;
      q("UPDATE learner_challenges SET progress = ?, completed_at = ? WHERE id = ? AND completed_at IS NULL").run(progress, done ? ctx.ts : null, c.id);
      if (!done) continue;
      this.award(ctx, "challenge_completed", c.id, c.xp_reward, `${c.period === "daily" ? "Daily" : "Weekly"} challenge: ${c.title}`);
      this.achievement(ctx, "challenge_completed", c.id, c.title, c.objective, c.xp_reward);
      ctx.events.push({ kind: "challenge_completed", title: c.title, xp: c.xp_reward, period: c.period });
      if (c.period === "weekly") touchedWeeks.add(c.period_key);
    }
    for (const wk of touchedWeeks) {
      const open = q("SELECT COUNT(*) AS n FROM learner_challenges WHERE learner_key = ? AND period = 'weekly' AND period_key = ? AND completed_at IS NULL").get(ctx.key, wk) as { n: number };
      if (open.n > 0) continue;
      if (this.award(ctx, "weekly_sweep", wk, XP_REWARDS.weekly_sweep, "All weekly challenges completed")) {
        this.achievement(ctx, "weekly_sweep", wk, "Weekly goals complete", "You completed every weekly challenge.", XP_REWARDS.weekly_sweep);
      }
    }
  }

  /** total_xp/level are a cache of the ledger; level-ups are detected here, inside the same transaction. */
  private syncTotals(ctx: Ctx) {
    const total = this.ledgerTotal(ctx.key);
    const before = ctx.learner.level;
    const after = levelFor(total).level;
    this.store.q("UPDATE learners SET total_xp = ?, level = ?, updated_at = ? WHERE learner_key = ?").run(total, Math.max(before, after), ctx.ts, ctx.key);
    if (after > before) {
      const name = LEVELS[after - 1].name;
      this.achievement(ctx, "level_up", `level:${after}`, `Level ${after}: ${name}`, `You reached level ${after}.`, 0, { from: before, to: after });
      ctx.events.push({ kind: "level_up", fromLevel: before, toLevel: after, name });
    }
  }

  private ledgerTotal(key: string) {
    return (this.store.q("SELECT COALESCE(SUM(amount), 0) AS t FROM xp_transactions WHERE learner_key = ?").get(key) as { t: number }).t;
  }

  /** Rebuilds the cached total/level from the ledger (audit / repair). */
  recompute(key: string) {
    return this.store.tx(() => {
      const total = this.ledgerTotal(key);
      this.store.q("UPDATE learners SET total_xp = ?, level = ? WHERE learner_key = ?").run(total, levelFor(total).level, key);
      return total;
    });
  }

  // ───────────────────────────── Reads ─────────────────────────────

  learner(key: string) {
    return this.store.q("SELECT learner_key, timezone, total_xp, level, streak_freezes FROM learners WHERE learner_key = ?").get(key) as LearnerRow | undefined;
  }

  summary(key: string): ProgressionSummary | undefined {
    const l = this.learner(key);
    if (!l) return undefined;
    const ts = this.now();
    this.store.tx(() => this.ensureChallenges(key, l.timezone, ts));
    const today = localDate(ts, l.timezone);
    const { active, prot } = this.days(key);
    const streak = computeStreak({ activeDays: [...active], protectedDays: [...prot], today, freezesAvailable: l.streak_freezes });
    const lp = levelProgress(l.total_xp);
    const daily = this.challengeRows(key, "daily", today);
    const weekly = this.challengeRows(key, "weekly", weekStart(today));
    const sweep = this.store.q("SELECT 1 FROM xp_transactions WHERE learner_key = ? AND reason = 'weekly_sweep' AND source_ref = ?").get(key, weekStart(today));
    return {
      timezone: l.timezone,
      today,
      level: { level: lp.level, name: lp.name, totalXp: l.total_xp, levelMinXp: lp.minXp, nextLevel: lp.next, progress: lp.progress },
      streak: {
        ...streak,
        freezes: { available: l.streak_freezes, max: STREAK_FREEZE.max },
        nextMilestone: STREAK_MILESTONES.find((m) => m.days > streak.current) ?? null,
        milestones: STREAK_MILESTONES.map((m) => ({ ...m, reached: streak.longest >= m.days })),
      },
      week: weekView(today, active, prot),
      challenges: {
        daily: daily.map((c) => this.view(c, ts)),
        weekly: weekly.map((c) => this.view(c, ts)),
        weeklyBonus: { xp: XP_REWARDS.weekly_sweep, earned: !!sweep },
        dailyResetsAt: new Date(startOfLocalDay(addDays(today, 1), l.timezone)).toISOString(),
        weeklyResetsAt: new Date(startOfLocalDay(addDays(weekStart(today), 7), l.timezone)).toISOString(),
      },
      recentXp: this.xpHistory(key, 8).entries,
      achievements: this.achievements(key, 8),
      levels: LEVELS,
    };
  }

  private challengeRows(key: string, period: ChallengePeriod, pk: string) {
    return this.store.q("SELECT * FROM learner_challenges WHERE learner_key = ? AND period = ? AND period_key = ? ORDER BY slot").all(key, period, pk) as unknown as ChallengeRow[];
  }

  private view(c: ChallengeRow, ts: number): ChallengeView {
    return {
      id: c.id,
      period: c.period,
      title: c.title,
      description: c.description,
      objective: c.objective,
      metric: c.metric,
      progress: c.progress,
      target: c.target,
      xpReward: c.xp_reward,
      difficulty: c.difficulty,
      reason: c.reason ?? undefined,
      expiresAt: new Date(c.expires_at).toISOString(),
      status: c.completed_at ? "completed" : c.expires_at <= ts ? "expired" : "active",
      completedAt: c.completed_at ? new Date(c.completed_at).toISOString() : undefined,
    };
  }

  challenges(key: string, opts: { period?: ChallengePeriod; status?: "active" | "completed" | "expired" | "all"; limit?: number } = {}) {
    const l = this.learner(key);
    if (!l) return undefined;
    const ts = this.now();
    this.store.tx(() => this.ensureChallenges(key, l.timezone, ts));
    const rows = this.store
      .q("SELECT * FROM learner_challenges WHERE learner_key = ? AND (? IS NULL OR period = ?) ORDER BY starts_at DESC, slot LIMIT 500")
      .all(key, opts.period ?? null, opts.period ?? null) as unknown as ChallengeRow[];
    const views = rows.map((c) => this.view(c, ts));
    const status = opts.status ?? "all";
    return views.filter((v) => status === "all" || v.status === status).slice(0, Math.min(100, opts.limit ?? 50));
  }

  xpHistory(key: string, limit = 20, beforeId?: number): { total: number; entries: XpEntry[] } {
    const rows = this.store
      .q("SELECT id, amount, reason, label, created_at FROM xp_transactions WHERE learner_key = ? AND id < ? ORDER BY id DESC LIMIT ?")
      .all(key, beforeId ?? Number.MAX_SAFE_INTEGER, Math.min(100, Math.max(1, limit))) as { id: number; amount: number; reason: string; label: string; created_at: number }[];
    return {
      total: this.ledgerTotal(key),
      entries: rows.map((r) => ({ id: r.id, amount: r.amount, reason: r.reason, label: r.label, createdAt: new Date(r.created_at).toISOString() })),
    };
  }

  calendar(key: string, days = 30) {
    const l = this.learner(key);
    if (!l) return undefined;
    const today = localDate(this.now(), l.timezone);
    const n = Math.min(366, Math.max(1, days));
    const from = addDays(today, -(n - 1));
    const rows = this.store
      .q("SELECT local_date, activities FROM learning_activity_days WHERE learner_key = ? AND local_date >= ?")
      .all(key, from) as { local_date: string; activities: number }[];
    const counts = new Map(rows.map((r) => [r.local_date, r.activities]));
    const { prot } = this.days(key);
    const out: { date: string; activities: number; state: "active" | "protected" | "none" }[] = [];
    for (let i = 0; i < n; i++) {
      const d = addDays(from, i);
      out.push({ date: d, activities: counts.get(d) ?? 0, state: counts.has(d) ? "active" : prot.has(d) ? "protected" : "none" });
    }
    return { timezone: l.timezone, today, days: out };
  }

  achievements(key: string, limit = 20): AchievementView[] {
    const rows = this.store
      .q("SELECT * FROM achievements WHERE learner_key = ? ORDER BY created_at DESC, id DESC LIMIT ?")
      .all(key, Math.min(100, Math.max(1, limit))) as {
      id: number; kind: AchievementView["kind"]; title: string; detail: string; xp: number; created_at: number; seen_at: number | null; from_level: number | null; to_level: number | null;
    }[];
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      title: r.title,
      detail: r.detail,
      xp: r.xp,
      createdAt: new Date(r.created_at).toISOString(),
      seen: r.seen_at !== null,
      ...(r.kind === "level_up" ? { fromLevel: r.from_level ?? undefined, toLevel: r.to_level ?? undefined } : {}),
    }));
  }

  /** Every table holding data about a learner (all keyed by the pseudonymous learner_key). */
  static readonly LEARNER_TABLES = [
    "xp_transactions",
    "processed_events",
    "learning_activity_days",
    "streak_freeze_days",
    "learner_courses",
    "exercise_progress",
    "learner_concepts",
    "learner_challenges",
    "achievements",
  ] as const;

  /** GDPR right of access / portability: every stored row about this learner, as JSON. */
  exportLearner(key: string) {
    const l = this.store.q("SELECT * FROM learners WHERE learner_key = ?").get(key);
    if (!l) return undefined;
    const data: Record<string, unknown[]> = {};
    for (const t of ProgressionService.LEARNER_TABLES) data[t] = this.store.q(`SELECT * FROM ${t} WHERE learner_key = ?`).all(key);
    data.challenge_progress = this.store
      .q("SELECT p.* FROM challenge_progress p JOIN learner_challenges c ON c.id = p.challenge_id WHERE c.learner_key = ?")
      .all(key);
    return { exportedAt: new Date(this.now()).toISOString(), learner: l, data };
  }

  /** GDPR right to erasure: deletes all progression data for this learner in one transaction. */
  eraseLearner(key: string): boolean {
    return this.store.tx(() => {
      if (!this.learner(key)) return false;
      this.store.q("DELETE FROM challenge_progress WHERE challenge_id IN (SELECT id FROM learner_challenges WHERE learner_key = ?)").run(key);
      for (const t of ProgressionService.LEARNER_TABLES) this.store.q(`DELETE FROM ${t} WHERE learner_key = ?`).run(key);
      this.store.q("DELETE FROM learners WHERE learner_key = ?").run(key);
      return true;
    });
  }

  /** Marks celebrations as shown. Only affects display state, never rewards. */
  ackAchievements(key: string, ids: number[]) {
    if (!ids.length) return 0;
    const stmt = this.store.q("UPDATE achievements SET seen_at = ? WHERE learner_key = ? AND id = ? AND seen_at IS NULL");
    const t = this.now();
    return this.store.tx(() => ids.slice(0, 100).reduce((n, id) => n + Number(stmt.run(t, key, id).changes), 0));
  }
}
