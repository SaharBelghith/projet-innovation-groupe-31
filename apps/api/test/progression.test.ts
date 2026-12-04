import { describe, expect, it } from "vitest";
import { CreateSessionRequestSchema } from "@tutor/shared";
import { ProgressionDb } from "../src/progression/db.ts";
import { learnerKeyOf, ProgressionService, type ProgressionHooks } from "../src/progression/engine.ts";
import { LEVELS, levelFor } from "../src/progression/levels.ts";
import { computeStreak } from "../src/progression/streaks.ts";
import { localDate, startOfLocalDay, weekStart } from "../src/progression/time.ts";
import { planChallenges, type LearnerProfile } from "../src/progression/challenges.ts";
import { SessionStore, type Session } from "../src/sessions/store.ts";
import type { StatementInput } from "../src/xapi/statements.ts";
import { auth, launchTokenOf, sessionBody, testApp, testEnv } from "./helpers.ts";

const log = { error() {}, warn() {}, info() {}, debug() {} } as never;
const LEARNER = "lrn_8f3a9c2b1d";
const KEY = learnerKeyOf("demo-lms", LEARNER);

function setup(tz = "Europe/Paris", hooks: ProgressionHooks = {}) {
  let clock = Date.parse("2026-11-23T10:00:00Z"); // Monday
  const db = new ProgressionDb("");
  const p = new ProgressionService(db, log, () => clock, hooks);
  const store = new SessionStore(() => clock);
  const host = testEnv().hosts[0];
  let n = 0;
  const newSession = (learnerId = LEARNER) => {
    const req = CreateSessionRequestSchema.parse({ ...sessionBody(), learnerId, learnerTimezone: tz });
    const s = store.create(host, req).session;
    p.registerSession(s, req);
    return s;
  };
  const ev = (s: Session, input: Omit<StatementInput, "eventKey">, id = `stmt-${++n}`) => p.onStatement(s, { eventKey: "k", ...input }, id, clock);
  const answer = (s: Session, ex: string, success: boolean) => {
    s.exercises.get(ex)!.attempts++;
    return ev(s, { verb: "answered", exerciseId: ex, result: { success } });
  };
  const master = (s: Session, ex: string) => [...answer(s, ex, true), ...ev(s, { verb: "mastered", exerciseId: ex })];
  const complete = (s: Session) => ev(s, { verb: "completed" });
  /** One meaningful learning day: a session with an evaluated answer, then completed. */
  const learnDay = (iso: string, learnerId = LEARNER) => {
    clock = Date.parse(iso);
    const s = newSession(learnerId);
    answer(s, "ex1-trace-loop", false);
    return complete(s);
  };
  const ledger = (key = KEY) => db.db.prepare("SELECT reason, source_ref, amount FROM xp_transactions WHERE learner_key = ? ORDER BY id").all(key) as { reason: string; source_ref: string; amount: number }[];
  return { p, db, newSession, ev, answer, master, complete, learnDay, ledger, at: (iso: string) => (clock = Date.parse(iso)) };
}

describe("streaks", () => {
  it("counts consecutive days, resets after missed days and keeps the longest", () => {
    const t = setup();
    for (const d of ["2026-11-01", "2026-11-02", "2026-11-03", "2026-11-04"]) t.learnDay(`${d}T09:00:00Z`);
    t.learnDay("2026-11-10T09:00:00Z"); // 5 days missed (freezes only bridge a single day)
    t.learnDay("2026-11-11T09:00:00Z");
    t.at("2026-11-11T18:00:00Z");
    const s = t.p.summary(KEY)!.streak;
    expect(s).toMatchObject({ current: 2, longest: 4, totalActiveDays: 6, lastActiveDate: "2026-11-11", status: "active_today" });
  });

  it("uses the learner's time zone and handles midnight boundaries", () => {
    const instant = Date.parse("2026-11-23T23:30:00Z");
    expect(localDate(instant, "Europe/Paris")).toBe("2026-11-24");
    expect(localDate(instant, "America/New_York")).toBe("2026-11-23");
    expect(new Date(startOfLocalDay("2026-11-24", "Europe/Paris")).toISOString()).toBe("2026-11-23T23:00:00.000Z");
    expect(new Date(startOfLocalDay("2026-03-29", "Europe/Paris")).toISOString()).toBe("2026-03-28T23:00:00.000Z"); // DST day

    const t = setup("Europe/Paris");
    t.learnDay("2026-11-23T22:59:30Z"); // 23:59:30 Paris, Monday
    t.learnDay("2026-11-23T23:00:30Z"); // 00:00:30 Paris, Tuesday
    expect(t.p.summary(KEY)!.streak).toMatchObject({ current: 2, totalActiveDays: 2 });

    const ny = setup("America/New_York");
    ny.learnDay("2026-11-23T22:59:30Z"); // both are Monday evening in New York
    ny.learnDay("2026-11-23T23:00:30Z");
    expect(ny.p.summary(KEY)!.streak).toMatchObject({ current: 1, totalActiveDays: 1 });
  });

  it("records one activity day per local date (duplicates aggregate) and ignores non-learning sessions", () => {
    const t = setup();
    t.learnDay("2026-11-23T08:00:00Z");
    t.learnDay("2026-11-23T12:00:00Z");
    const idle = t.newSession(); // opened, chatted, no evaluated answer
    t.complete(idle);
    const rows = t.db.db.prepare("SELECT local_date, activities FROM learning_activity_days").all();
    expect(rows).toEqual([{ local_date: "2026-11-23", activities: 2 }]);
  });

  it("awards streak milestones once with bonus XP and a limited, automatic freeze", () => {
    const t = setup("UTC");
    for (const d of ["01", "02", "03"]) t.learnDay(`2026-11-${d}T09:00:00Z`);
    t.learnDay("2026-11-03T15:00:00Z"); // same day again: no second milestone
    const milestones = t.ledger().filter((l) => l.reason === "streak_milestone");
    expect(milestones).toEqual([{ reason: "streak_milestone", source_ref: "3:2026-11-01", amount: 30 }]);
    expect(t.p.learner(KEY)!.streak_freezes).toBe(1);

    // Miss Nov 4 → the freeze protects the streak when the learner comes back on Nov 5.
    t.learnDay("2026-11-05T09:00:00Z");
    const sum = t.p.summary(KEY)!;
    expect(sum.streak).toMatchObject({ current: 4, freezes: { available: 0, max: 2 } });
    expect(sum.week.find((d) => d.date === "2026-11-04")?.state).toBe("protected");
    // No freeze left: the next single missed day breaks the streak (no punishment beyond reset).
    t.learnDay("2026-11-07T09:00:00Z");
    expect(t.p.summary(KEY)!.streak).toMatchObject({ current: 1, longest: 4 });
  });

  it("computes status and longest streak purely from records", () => {
    const base = { protectedDays: [], freezesAvailable: 0 };
    expect(computeStreak({ ...base, activeDays: ["2026-11-20", "2026-11-21"], today: "2026-11-22" })).toMatchObject({ current: 2, status: "pending_today" });
    expect(computeStreak({ ...base, activeDays: ["2026-11-20"], today: "2026-11-22" })).toMatchObject({ current: 0, status: "inactive" });
    expect(computeStreak({ ...base, freezesAvailable: 1, activeDays: ["2026-11-20"], today: "2026-11-22" })).toMatchObject({ current: 1, status: "freeze_ready" });
    expect(computeStreak({ ...base, activeDays: ["2026-11-05", "2026-11-01", "2026-11-02", "2026-11-03"], today: "2026-11-05" })).toMatchObject({ current: 1, longest: 3 });
  });
});

describe("XP and levels", () => {
  it("uses a configurable, progressively harder level curve", () => {
    expect(LEVELS.map((l) => l.minXp)).toEqual([0, 100, 280, 520, 800, 1120, 1470, 1850, 2260, 2700]);
    const steps = LEVELS.slice(1).map((l, i) => l.minXp - LEVELS[i].minXp);
    for (let i = 1; i < steps.length; i++) expect(steps[i]).toBeGreaterThan(steps[i - 1]);
    expect(levelFor(99).name).toBe("Beginner");
    expect(levelFor(100)).toMatchObject({ level: 2, name: "Explorer" });
    expect(levelFor(99_999)).toMatchObject({ level: 10, name: "Learning Champion" });
  });

  it("awards XP for verified achievements only, once each, and detects level-ups", () => {
    const t = setup();
    const s = t.newSession();
    t.answer(s, "ex1-trace-loop", false); // wrong answer → no XP
    expect(t.ledger()).toEqual([]);
    const events = t.master(s, "ex1-trace-loop");
    const core = t.ledger().filter((l) => !["challenge_completed"].includes(l.reason));
    expect(core).toEqual([
      { reason: "exercise_solved", source_ref: `${s.config.activities.courseActivityId}|ex1-trace-loop`, amount: 25 },
      { reason: "concept_mastered", source_ref: "for-loop", amount: 70 },
    ]);
    expect(events.some((e) => e.kind === "level_up" && e.toLevel === 2)).toBe(true);

    t.master(s, "ex3-code-review"); // hard → 50
    expect(t.ledger().find((l) => l.reason === "exercise_solved_hard")?.amount).toBe(50);
    t.master(s, "ex2-fix-range"); // last exercise → lesson completed
    t.complete(s);
    const reasons = t.ledger().map((l) => l.reason);
    expect(reasons.filter((r) => r === "lesson_completed")).toHaveLength(1);
    expect(reasons.filter((r) => r === "session_completed")).toHaveLength(1);

    // A new session re-mastering the same exercise earns nothing again.
    const s2 = t.newSession();
    t.master(s2, "ex1-trace-loop");
    expect(t.ledger().filter((l) => l.source_ref.endsWith("|ex1-trace-loop"))).toHaveLength(1);

    // Ledger is the source of truth.
    const total = t.ledger().reduce((n, l) => n + l.amount, 0);
    expect(t.p.learner(KEY)!.total_xp).toBe(total);
    t.db.db.prepare("UPDATE learners SET total_xp = 0").run();
    expect(t.p.recompute(KEY)).toBe(total);
    expect(t.p.achievements(KEY, 50).filter((a) => a.kind === "level_up").length).toBeGreaterThan(0);
  });

  it("ignores duplicate deliveries of the same xAPI statement", () => {
    const t = setup();
    const s = t.newSession();
    t.answer(s, "ex1-trace-loop", true);
    t.ev(s, { verb: "mastered", exerciseId: "ex1-trace-loop" }, "same-id");
    const n = t.ledger().length;
    expect(t.ev(s, { verb: "mastered", exerciseId: "ex1-trace-loop" }, "same-id")).toEqual([]);
    expect(t.ledger().length).toBe(n);
  });

  it("rolls back the whole event atomically on failure, then applies cleanly on retry", () => {
    const hooks: ProgressionHooks = {
      afterAward: (r) => {
        if (r === "concept_mastered") throw new Error("disk full (simulated)");
      },
    };
    const t = setup("Europe/Paris", hooks);
    const s = t.newSession();
    t.answer(s, "ex1-trace-loop", true); // committed on its own (completes the "first correct answer" challenge)
    const before = t.ledger();
    expect(t.ev(s, { verb: "mastered", exerciseId: "ex1-trace-loop" }, "m-1")).toEqual([]);
    expect(t.ledger()).toEqual(before); // exercise XP inserted before the fault was rolled back too
    expect(t.db.db.prepare("SELECT mastered_at FROM exercise_progress WHERE exercise_id = 'ex1-trace-loop'").get()).toEqual({ mastered_at: null });
    expect(t.db.db.prepare("SELECT COUNT(*) AS n FROM processed_events WHERE event_id = 'm-1'").get()).toEqual({ n: 0 });
    hooks.afterAward = undefined;
    t.ev(s, { verb: "mastered", exerciseId: "ex1-trace-loop" }, "m-1");
    expect(t.ledger().map((l) => l.reason)).toContain("concept_mastered");
  });
});

describe("challenges", () => {
  it("generates 3 daily + 3 weekly challenges once per period and keeps them stable", () => {
    const t = setup();
    t.newSession();
    const a = t.p.summary(KEY)!;
    const b = t.p.summary(KEY)!;
    expect(a.challenges.daily).toHaveLength(3);
    expect(a.challenges.weekly).toHaveLength(3);
    expect(b.challenges.daily.map((c) => c.id)).toEqual(a.challenges.daily.map((c) => c.id));
    for (const c of [...a.challenges.daily, ...a.challenges.weekly]) {
      expect(c).toMatchObject({ status: "active", progress: 0 });
      expect(c.title && c.description && c.objective && c.target > 0 && c.xpReward > 0 && c.expiresAt).toBeTruthy();
    }
    expect(a.challenges.dailyResetsAt).toBe("2026-11-23T23:00:00.000Z"); // Paris midnight
    expect(a.challenges.weeklyResetsAt).toBe("2026-11-29T23:00:00.000Z"); // next Monday 00:00 Paris
    // Weekly goals are more ambitious than daily ones.
    expect(Math.max(...a.challenges.weekly.map((c) => c.xpReward))).toBeGreaterThan(Math.max(...a.challenges.daily.map((c) => c.xpReward)));
    // Course-related challenges reference the learner's actual course content.
    expect(a.challenges.daily[2]).toMatchObject({ metric: "exercise_mastered", title: expect.stringContaining("Exercise 1") });
  });

  it("tracks progress, completes once, awards XP once, then expires at the period end", () => {
    const t = setup();
    const s = t.newSession();
    const daily = t.p.summary(KEY)!.challenges.daily;
    t.master(s, "ex1-trace-loop");
    const after = t.p.summary(KEY)!.challenges.daily;
    const next = after.find((c) => c.metric === "exercise_mastered")!;
    expect(next).toMatchObject({ status: "completed", progress: 1 });
    const firstAnswer = after.find((c) => c.metric === "correct_answers")!;
    expect(firstAnswer.status).toBe("completed");

    // Mastering again in another session can't complete it twice.
    t.master(t.newSession(), "ex1-trace-loop");
    const paid = t.ledger().filter((l) => l.reason === "challenge_completed" && l.source_ref === next.id);
    expect(paid).toHaveLength(1);

    // Next local day: yesterday's challenges are expired, a fresh set is generated, old ones no longer progress.
    t.at("2026-11-24T10:00:00Z");
    const tomorrow = t.p.summary(KEY)!.challenges.daily;
    expect(tomorrow.map((c) => c.id)).not.toEqual(daily.map((c) => c.id));
    const old = t.p.challenges(KEY, { period: "daily", status: "expired" })!;
    expect(old.map((c) => c.id).sort()).toEqual(daily.filter((c) => !["completed"].includes(after.find((x) => x.id === c.id)!.status)).map((c) => c.id).sort());
    const sessionChallenge = old.find((c) => c.metric === "sessions_completed")!;
    t.complete(s);
    expect(t.p.challenges(KEY, { period: "daily", status: "all" })!.find((c) => c.id === sessionChallenge.id)!.progress).toBe(0);
    expect(weekStart("2026-11-24")).toBe("2026-11-23");
  });

  it("personalises difficulty from real history", () => {
    const base: LearnerProfile = { hasHistory: true, daysSinceActive: 0, masteries7d: 1, struggling: [], unmastered: [], unmasteredConcepts: 2, incompleteCourse: null, catalogSize: 3 };
    const ex = { courseId: "c", exerciseId: "ex2", title: "Sum from 1 to 10" };
    // Struggling → targeted revision of that exact exercise.
    expect(planChallenges("daily", { ...base, struggling: [ex] })[2]).toMatchObject({ template: "daily_review", exerciseId: "ex2" });
    // Inactive for a while → easy re-engagement.
    const back = planChallenges("daily", { ...base, daysSinceActive: 6 });
    expect(back[0].template).toBe("daily_reengage");
    expect(back[1]).toMatchObject({ target: 1, difficulty: "easy" });
    // Fast learner → bigger targets and a harder stretch exercise.
    const fast = planChallenges("daily", { ...base, masteries7d: 4, unmastered: [{ ...ex, exerciseId: "ex3", difficulty: "hard" }, { ...ex, difficulty: "easy" }] });
    expect(fast[1]).toMatchObject({ target: 3, difficulty: "hard" });
    expect(fast[2]).toMatchObject({ template: "daily_stretch", exerciseId: "ex3" });
    // Weekly goals scale with the segment but never exceed remaining course content.
    expect(planChallenges("weekly", { ...base, masteries7d: 4, unmasteredConcepts: 1 })[1].target).toBe(1);

    // End-to-end: two failed attempts on ex2 → tomorrow's daily set proposes revising ex2.
    const t = setup();
    const s = t.newSession();
    t.answer(s, "ex2-fix-range", false);
    t.answer(s, "ex2-fix-range", false);
    t.at("2026-11-24T10:00:00Z");
    expect(t.p.summary(KEY)!.challenges.daily[2]).toMatchObject({ metric: "exercise_mastered", title: expect.stringContaining("Sum from 1 to 10"), reason: expect.any(String) });
  });
});

describe("progression API security", () => {
  async function launched() {
    const built = await testApp();
    await built.app.ready();
    const created = (await built.app.inject({ method: "POST", url: "/api/v1/sessions", headers: auth, payload: { ...sessionBody(), learnerTimezone: "Europe/Paris" } })).json();
    const { accessToken } = (await built.app.inject({ method: "POST", url: "/api/v1/launch", payload: { launchToken: launchTokenOf(created.launchUrl) } })).json();
    return { ...built, accessToken, sessionId: created.sessionId as string };
  }

  it("requires authentication and offers no way to submit XP or completions", async () => {
    const { app, accessToken } = await launched();
    expect((await app.inject({ method: "GET", url: "/api/v1/session/progression" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: `/api/v1/learners/${LEARNER}/progression`, headers: { authorization: "Bearer nope" } })).statusCode).toBe(401);
    const bearer = { authorization: `Bearer ${accessToken}` };
    for (const [method, url] of [
      ["POST", "/api/v1/session/progression"],
      ["POST", "/api/v1/session/progression/xp"],
      ["PUT", "/api/v1/session/progression/challenges"],
      ["POST", "/api/v1/session/progression/challenges/completed"],
    ] as const) {
      const r = await app.inject({ method, url, headers: bearer, payload: { amount: 5000, reason: "exercise_solved" } });
      expect(r.statusCode).toBe(404);
    }
    // Ack only changes display state and validates input strictly.
    expect((await app.inject({ method: "POST", url: "/api/v1/session/progression/achievements/ack", headers: bearer, payload: { ids: [1], xp: 999 } })).statusCode).toBe(400);
    const sum = (await app.inject({ method: "GET", url: "/api/v1/session/progression", headers: bearer })).json();
    expect(sum.level).toMatchObject({ level: 1, totalXp: 0 });
    expect(sum.timezone).toBe("Europe/Paris");
    await app.close();
  });

  it("isolates learners: a session or host only sees its own learner data", async () => {
    const { app, accessToken } = await launched();
    // Another learner of the same host, with progress.
    const other = (await app.inject({ method: "POST", url: "/api/v1/sessions", headers: auth, payload: { ...sessionBody(), learnerId: "lrn_other_learner" } })).json();
    expect(other.sessionId).toBeTruthy();
    const mine = (await app.inject({ method: "GET", url: "/api/v1/session/progression/xp", headers: { authorization: `Bearer ${accessToken}` } })).json();
    expect(mine).toEqual({ total: 0, entries: [] });
    expect((await app.inject({ method: "GET", url: "/api/v1/learners/lrn_unknown_learner/progression", headers: auth })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/api/v1/learners/not%20valid!/progression", headers: auth })).statusCode).toBe(400);
    await app.close();
  });

  it("rewards a real tutor session end-to-end (WebSocket) and rejects fabricated events", async () => {
    const { app, accessToken, sessionId } = await launched();
    const ws = await app.injectWS("/api/v1/live", { headers: { origin: "http://localhost:5174" } });
    const msgs: any[] = [];
    ws.on("message", (d) => msgs.push(JSON.parse(d.toString())));
    const waitFor = async (pred: (m: any) => boolean) => {
      for (let i = 0; i < 200 && !msgs.some(pred); i++) await new Promise((r) => setTimeout(r, 10));
      return msgs.find(pred);
    };
    ws.send(JSON.stringify({ type: "auth", accessToken }));
    await waitFor((m) => m.type === "ready");
    ws.send(JSON.stringify({ type: "mastered", exerciseId: "ex1-trace-loop" })); // fake completion
    ws.send(JSON.stringify({ type: "xp", amount: 1000 }));
    expect(await waitFor((m) => m.code === "bad_message")).toBeTruthy();
    expect((await app.inject({ method: "GET", url: "/api/v1/session/progression/xp", headers: { authorization: `Bearer ${accessToken}` } })).json().total).toBe(0);

    ws.send(JSON.stringify({ type: "text", text: "It prints 10: range stops before 5, so total adds 1 2 3 4" }));
    const live = await waitFor((m) => m.type === "progression" && m.events.some((e: any) => e.kind === "level_up"));
    expect(live.events.map((e: any) => e.label ?? e.kind)).toContain("New concept mastered: for loop");
    expect(live.summary.level.totalXp).toBeGreaterThanOrEqual(95);
    ws.send(JSON.stringify({ type: "end" }));
    await waitFor((m) => m.type === "ended");

    // After the session the LMS reads it server-to-server with its host key.
    const sum = (await app.inject({ method: "GET", url: `/api/v1/learners/${LEARNER}/progression`, headers: auth })).json();
    expect(sum.streak).toMatchObject({ current: 1, totalActiveDays: 1 });
    expect(sum.recentXp.map((x: any) => x.reason)).toContain("session_completed");
    const unseen = sum.achievements.filter((a: any) => !a.seen).map((a: any) => a.id);
    const ack = (u: number[]) => app.inject({ method: "POST", url: `/api/v1/learners/${LEARNER}/progression/achievements/ack`, headers: auth, payload: { ids: u } });
    expect((await ack(unseen)).json().acknowledged).toBe(unseen.length);
    expect((await ack(unseen)).json().acknowledged).toBe(0); // duplicate request is harmless
    expect(sessionId).toBeTruthy();
    await app.close();
  });
});
