import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";

/**
 * Progression storage: Node's built-in SQLite (no extra dependency, no extra service).
 * Ordered, append-only migrations; each runs once inside a transaction.
 * Learners are pseudonymous: learner_key = "<hostId>:<pseudonymous learnerId>". No names, e-mails or media.
 */
const MIGRATIONS: string[] = [
  /* 001 — initial progression schema */ `
  CREATE TABLE learners (
    learner_key     TEXT PRIMARY KEY,
    host_id         TEXT NOT NULL,
    learner_id      TEXT NOT NULL,
    timezone        TEXT NOT NULL DEFAULT 'UTC',
    total_xp        INTEGER NOT NULL DEFAULT 0 CHECK (total_xp >= 0),
    level           INTEGER NOT NULL DEFAULT 1 CHECK (level >= 1),
    streak_freezes  INTEGER NOT NULL DEFAULT 0 CHECK (streak_freezes >= 0),
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL,
    UNIQUE (host_id, learner_id)
  );

  -- Append-only XP ledger. total_xp is always recomputable as SUM(amount).
  -- UNIQUE(learner_key, reason, source_ref) makes every reward idempotent.
  CREATE TABLE xp_transactions (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    learner_key      TEXT NOT NULL REFERENCES learners(learner_key) ON DELETE CASCADE,
    amount           INTEGER NOT NULL CHECK (amount > 0 AND amount <= 1000),
    reason           TEXT NOT NULL CHECK (reason IN ('exercise_solved','exercise_solved_hard','concept_mastered','lesson_completed','session_completed','challenge_completed','streak_milestone','weekly_sweep')),
    source_ref       TEXT NOT NULL,
    source_event_id  TEXT,
    session_id       TEXT,
    label            TEXT NOT NULL,
    created_at       INTEGER NOT NULL,
    UNIQUE (learner_key, reason, source_ref)
  );
  CREATE INDEX xp_tx_by_learner_time ON xp_transactions (learner_key, created_at DESC);

  -- xAPI statements already applied (statement ids are deterministic → duplicate deliveries are no-ops).
  CREATE TABLE processed_events (
    learner_key  TEXT NOT NULL,
    event_id     TEXT NOT NULL,
    verb         TEXT NOT NULL,
    processed_at INTEGER NOT NULL,
    PRIMARY KEY (learner_key, event_id)
  );

  -- One row per learner per local calendar day with at least one meaningful learning activity.
  CREATE TABLE learning_activity_days (
    learner_key  TEXT NOT NULL REFERENCES learners(learner_key) ON DELETE CASCADE,
    local_date   TEXT NOT NULL CHECK (local_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    activities   INTEGER NOT NULL DEFAULT 1,
    first_at     INTEGER NOT NULL,
    PRIMARY KEY (learner_key, local_date)
  );

  -- Days bridged by a streak freeze (transparent: shown in the calendar).
  CREATE TABLE streak_freeze_days (
    learner_key  TEXT NOT NULL REFERENCES learners(learner_key) ON DELETE CASCADE,
    local_date   TEXT NOT NULL,
    used_at      INTEGER NOT NULL,
    PRIMARY KEY (learner_key, local_date)
  );

  -- Public course catalogue (titles/difficulty/concepts only — never prompts, hints or solutions).
  CREATE TABLE courses (
    host_id     TEXT NOT NULL,
    course_id   TEXT NOT NULL,
    title       TEXT NOT NULL,
    updated_at  INTEGER NOT NULL,
    PRIMARY KEY (host_id, course_id)
  );
  CREATE TABLE course_exercises (
    host_id      TEXT NOT NULL,
    course_id    TEXT NOT NULL,
    exercise_id  TEXT NOT NULL,
    title        TEXT NOT NULL,
    difficulty   TEXT NOT NULL CHECK (difficulty IN ('easy','medium','hard')),
    concepts     TEXT NOT NULL DEFAULT '[]',
    position     INTEGER NOT NULL,
    PRIMARY KEY (host_id, course_id, exercise_id),
    FOREIGN KEY (host_id, course_id) REFERENCES courses(host_id, course_id) ON DELETE CASCADE
  );

  -- Courses a learner has opened through a tutor session (scope for personalised challenges).
  CREATE TABLE learner_courses (
    learner_key  TEXT NOT NULL REFERENCES learners(learner_key) ON DELETE CASCADE,
    course_id    TEXT NOT NULL,
    enrolled_at  INTEGER NOT NULL,
    PRIMARY KEY (learner_key, course_id)
  );

  -- Per-learner exercise history (attempt counters + first mastery), used for rewards and personalisation.
  CREATE TABLE exercise_progress (
    learner_key      TEXT NOT NULL REFERENCES learners(learner_key) ON DELETE CASCADE,
    course_id        TEXT NOT NULL,
    exercise_id      TEXT NOT NULL,
    attempts         INTEGER NOT NULL DEFAULT 0,
    failed_attempts  INTEGER NOT NULL DEFAULT 0,
    mastered_at      INTEGER,
    last_attempt_at  INTEGER,
    PRIMARY KEY (learner_key, course_id, exercise_id)
  );

  CREATE TABLE learner_concepts (
    learner_key  TEXT NOT NULL REFERENCES learners(learner_key) ON DELETE CASCADE,
    concept      TEXT NOT NULL,
    mastered_at  INTEGER NOT NULL,
    PRIMARY KEY (learner_key, concept)
  );

  -- Challenges are generated once per learner per period and stay stable until they expire.
  CREATE TABLE learner_challenges (
    id           TEXT PRIMARY KEY,
    learner_key  TEXT NOT NULL REFERENCES learners(learner_key) ON DELETE CASCADE,
    period       TEXT NOT NULL CHECK (period IN ('daily','weekly')),
    period_key   TEXT NOT NULL,
    slot         INTEGER NOT NULL,
    template     TEXT NOT NULL,
    title        TEXT NOT NULL,
    description  TEXT NOT NULL,
    objective    TEXT NOT NULL,
    metric       TEXT NOT NULL,
    course_id    TEXT,
    exercise_id  TEXT,
    target       INTEGER NOT NULL CHECK (target > 0),
    progress     INTEGER NOT NULL DEFAULT 0 CHECK (progress >= 0),
    xp_reward    INTEGER NOT NULL CHECK (xp_reward > 0 AND xp_reward <= 1000),
    difficulty   TEXT NOT NULL,
    reason       TEXT,
    starts_at    INTEGER NOT NULL,
    expires_at   INTEGER NOT NULL,
    completed_at INTEGER,
    created_at   INTEGER NOT NULL,
    UNIQUE (learner_key, period, period_key, slot)
  );
  CREATE INDEX challenges_by_learner_period ON learner_challenges (learner_key, period, period_key);
  CREATE INDEX challenges_active ON learner_challenges (learner_key, expires_at) WHERE completed_at IS NULL;

  -- Distinct contributions per challenge (the same exercise/session never counts twice).
  CREATE TABLE challenge_progress (
    challenge_id  TEXT NOT NULL REFERENCES learner_challenges(id) ON DELETE CASCADE,
    ref           TEXT NOT NULL,
    created_at    INTEGER NOT NULL,
    PRIMARY KEY (challenge_id, ref)
  );

  CREATE TABLE achievements (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    learner_key  TEXT NOT NULL REFERENCES learners(learner_key) ON DELETE CASCADE,
    kind         TEXT NOT NULL,
    ref          TEXT NOT NULL,
    title        TEXT NOT NULL,
    detail       TEXT NOT NULL,
    xp           INTEGER NOT NULL DEFAULT 0,
    from_level   INTEGER,
    to_level     INTEGER,
    created_at   INTEGER NOT NULL,
    seen_at      INTEGER,
    UNIQUE (learner_key, kind, ref)
  );
  CREATE INDEX achievements_by_learner_time ON achievements (learner_key, created_at DESC);
  `,
];

export class ProgressionDb {
  readonly db: DatabaseSync;
  private cache = new Map<string, StatementSync>();
  private depth = 0;

  /** file "" or ":memory:" → in-memory database (tests). */
  constructor(file: string) {
    const target = file ? file : ":memory:";
    if (target !== ":memory:") mkdirSync(path.dirname(target), { recursive: true });
    this.db = new DatabaseSync(target);
    this.db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    if (target !== ":memory:") this.db.exec("PRAGMA journal_mode = WAL;");
    this.migrate();
  }

  private migrate() {
    this.db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)");
    const row = this.db.prepare("SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations").get() as { v: number };
    MIGRATIONS.forEach((sql, i) => {
      const version = i + 1;
      if (version <= row.v) return;
      this.tx(() => {
        this.db.exec(sql);
        this.db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(version, Date.now());
      });
    });
  }

  get schemaVersion() {
    return (this.db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as { v: number }).v;
  }

  q(sql: string) {
    let s = this.cache.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this.cache.set(sql, s);
    }
    return s;
  }

  /** Atomic unit of work. Nested calls join the outer transaction. Any throw rolls everything back. */
  tx<T>(fn: () => T): T {
    if (this.depth > 0) return fn();
    this.db.exec("BEGIN IMMEDIATE");
    this.depth++;
    try {
      const r = fn();
      this.db.exec("COMMIT");
      return r;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    } finally {
      this.depth--;
    }
  }

  close() {
    this.db.close();
  }
}
