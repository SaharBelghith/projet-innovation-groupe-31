# Learning progression system: streaks, XP, levels and challenges

The progression system rewards **verified learning only**. Every XP point, streak day and challenge step comes from an event the server generated itself. The browser and the LMS can read progression data, but no endpoint or WebSocket message can write it.

## 1. Architecture

```
 tutor tools (server)                 SessionService.emit()                    ProgressionService (apps/api/src/progression)
 evaluate_answer ─┐                   ├─ buildStatement → xAPI outbox → LMS    ├─ engine.ts      one transaction per event: rewards, streak, challenges, level
 session end ─────┼─► StatementInput ─┤                                        ├─ challenges.ts  deterministic personalised challenge planner
 launch ──────────┘                   └─ progression.onStatement(statement) ──►├─ streaks.ts     pure streak/longest/status calculation
                                                                               ├─ levels.ts      level curve
                                                                               ├─ config.ts      ALL reward values (single place)
                                                                               ├─ time.ts        IANA time-zone calendar helpers
                                                                               ├─ db.ts          SQLite (node:sqlite) + migrations
                                                                               └─ routes.ts      read-only API (learner + host scopes)
```

- **Same events as xAPI.** The engine consumes the statements that `SessionService` already builds (`launched`, `answered`, `mastered`, `completed`). xAPI semantics are unchanged. Gamification is a second consumer of the same server-side event.
- **Storage.** Node's built-in SQLite (`node:sqlite`, no new dependency or service) at `PROGRESSION_DB_FILE` (default `apps/api/.data/progression.db`; empty string means in-memory). It uses WAL mode, foreign keys, and ordered migrations recorded in `schema_migrations`.
- **Live updates.** After each applied event the tutor WebSocket receives `{type:"progression", events, summary}`:
  - The tutor shows non-blocking toasts.
  - Full-screen celebrations appear only outside an active conversation: in the lobby, on the end screen, when the learner opens the journey panel, or in the LMS.
- **Mapping to the spec's suggested modules:**
  - xp / reward / progression → `engine.ts`
  - level → `levels.ts`
  - streak → `streaks.ts` + `engine.recordActivityDay`
  - challenge → `challenges.ts` + `engine.ensureChallenges` / `applyMetrics`

## 2. XP calculation

All values live in [`apps/api/src/progression/config.ts`](../apps/api/src/progression/config.ts).

| Verified event (source) | XP | Idempotency key (`reason`, `source_ref`) |
|---|---:|---|
| Exercise mastered for the first time (`mastered`) | 25 | `exercise_solved`, `courseId\|exerciseId` |
| Same, exercise `difficulty: "hard"` | 50 (instead of 25) | `exercise_solved_hard`, `courseId\|exerciseId` |
| New concept mastered (each `concepts` tag of the exercise, first time ever) | 70 | `concept_mastered`, `concept` |
| Lesson (course) completed: every exercise of the course mastered, across sessions | 30 | `lesson_completed`, `courseId` |
| Learning session completed (`completed` **and** ≥ 1 evaluated answer in the session) | 20 | `session_completed`, `sessionId` |
| Daily / weekly challenge completed | challenge's `xp_reward` | `challenge_completed`, `challengeId` |
| All weekly challenges of a week completed | 100 | `weekly_sweep`, `weekStart` |
| Streak milestone | 30 / 70 / 150 / 300 / 600 / 1000 | `streak_milestone`, `days:runStartDate` |

Rules:
- **Nothing for noise.** Logging in, launching, chatting, wrong answers, hints and platform-guide sessions earn nothing.
  - A session that ends without an evaluated answer earns nothing and does not count as a learning day.
  - Correct answers come only from the server-side rubric evaluation, never from the model or the browser.
- **No double pay.** `UNIQUE(learner_key, reason, source_ref)` on the ledger means an achievement can pay only once.
  - Re-mastering an exercise in a later session still counts as practice for challenges (once per challenge), but never pays exercise or concept XP again.
- **No replays.** xAPI statement ids are deterministic, and `processed_events` records each applied id, so a duplicated delivery is a no-op.
- **Auditable ledger.** `xp_transactions` is append-only and stores amount, reason, source reference, source xAPI statement id, session id, label and timestamp.
  - `learners.total_xp` is only a cache, recomputable as `SUM(amount)` (`ProgressionService.recompute`).
  - Each row is capped at 1000 by a CHECK constraint.
- **Atomic.** Each event is applied in one `BEGIN IMMEDIATE … COMMIT` transaction (ledger, streak, challenges, level, achievements). Any error rolls the whole event back, and it can be applied cleanly later (covered by a test).

## 3. Level progression

`minXp(L) = round10(100 × (L − 1)^1.5)`. The base and exponent are set by `LEVEL_CURVE`.

| Level | Name | XP |
|---|---|---:|
| 1 | Beginner | 0 |
| 2 | Explorer | 100 |
| 3 | Curious Mind | 280 |
| 4 | Knowledge Explorer | 520 |
| 5 | Problem Solver | 800 |
| 6 | Critical Thinker | 1120 |
| 7 | Advanced Learner | 1470 |
| 8 | Expert | 1850 |
| 9 | Master | 2260 |
| 10 | Learning Champion | 2700 |

The gap between levels grows every level. A level-up is detected inside the same transaction that changed the total. It creates a `level_up` achievement (from → to) and a live `level_up` event. The level never decreases.

## 4. Streak logic

- **Activity day.** A local calendar day, in the learner's time zone, with ≥ 1 qualifying activity: first or repeated exercise mastery, or a completed session with an evaluated answer.
  - `learning_activity_days` has primary key `(learner_key, local_date)`, so duplicates on the same day only increment `activities`.
- **Time zone.** Hosts send `learnerTimezone` (IANA, validated) in `POST /api/v1/sessions`. It is stored per learner, and the last known zone is kept when it is omitted (default UTC).
  - The local date is computed from the event timestamp when the event happens, and then stored. Later time-zone changes never rewrite history.
  - Midnight edge cases are covered by tests: 23:59:30 and 00:00:30 Paris are two days; the same instants in New York are one day.
- **Current streak.** The run of active days ending today or yesterday. Status values:
  - `active_today`
  - `pending_today`: learned yesterday but not yet today; the streak is not lost.
  - `freeze_ready`: one missed day, and a freeze is available.
  - `inactive`
- **Longest streak and total active days** are recalculated from the stored days on every read (`computeStreak`, a pure function).
- **Milestones** at 3, 7, 14, 30, 60 and 100 days pay bonus XP once per milestone per streak run (key `days:runStartDate`). A celebration is shown and one streak freeze is granted.
- **Streak freeze.** Limited and transparent; never sold or punitive.
  - Earned only at milestones; at most **2** held.
  - Used **automatically** only when exactly **one** day is missed between two learning days. The bridged day is recorded in `streak_freeze_days` and shown as ❄ in the calendar.
  - A protected day keeps the streak alive but does not add to its length.
  - Missing more days simply starts a new streak. The UI uses encouraging copy, never guilt.

## 5. Challenges

**Lifecycle**
- **Generation.** Challenges are generated lazily at the first read or event in a period. `ensureChallenges` is idempotent via `UNIQUE(learner, period, period_key, slot)` and deterministic ids.
  - The daily period is the local date; the weekly period is the local ISO week starting Monday.
  - Each period gets 3 challenges. They are **never replaced** during their period, including on dashboard reloads.
- **Activation and expiry.** `starts_at` and `expires_at` are local midnights converted to UTC (DST-safe).
- **Progress.** Each event emits metrics such as `correct_answers`, `exercises_solved`, `concepts_mastered`, `exercise_mastered` (targeted), `struggled_mastered`, `lessons_completed` and `sessions_completed`.
  - Progress is the count of **distinct** contributions in `challenge_progress (challenge_id, ref)`, so the same exercise or session never counts twice.
- **Completion.** Completion pays XP once; `completed_at` is only set while still NULL.
- **Expiry.** Expired challenges never progress again. Each new day or week creates a new set.

**Personalisation**
`challenges.ts` is a deterministic, rule-based planner built from verified history: `exercise_progress`, `learning_activity_days`, `learner_concepts`, and the public course catalogue of courses the learner has opened.

| Learner signal | Daily challenges | Weekly challenges |
|---|---|---|
| New learner | "Show up today", "First correct answer", "Next step: *first unmastered exercise*" | 3 sessions, 2 concepts, "Finish *course*" |
| Returning (no activity for ≥ 3 days) | "Welcome back session", "First correct answer" (easy) | 3 sessions (lower targets) |
| Struggling (≥ 2 failed attempts, not mastered) | "Revisit: *that exercise*" (targets the exact exercise) | "Strengthen weak spots" (master previously failed exercises) |
| Fast (≥ 3 masteries in 7 days) | "Solve 3 exercises" (hard), "Stretch goal: *hardest unmastered exercise*" | 5 sessions, 4 concepts, 10 correct answers |
| Everything mastered | "Keep it fresh" (spaced review) | "Spaced review" |

- Targets never exceed the learner's remaining course content: concepts left, and exercises in the catalogue.
- Challenges reference only the learner's real course content (exercise titles from the catalogue). Prompts, hints and solutions are never stored by this system.
- **No AI calls.** The planner calls no model. Any future AI-suggested challenge would have to map to one of these validated metrics, targets and XP tiers, and the backend would keep validating completion.

## 6. Database

Migration `001` lives in [`db.ts`](../apps/api/src/progression/db.ts).

| Table | Purpose / key constraints |
|---|---|
| `learners` | `learner_key = hostId:learnerId` (pseudonymous), time zone, cached `total_xp`/`level`, `streak_freezes`. `UNIQUE(host_id, learner_id)` |
| `xp_transactions` | Append-only ledger. `UNIQUE(learner_key, reason, source_ref)`, `CHECK(0 < amount ≤ 1000)`, `CHECK(reason IN …)`, index `(learner_key, created_at)` |
| `processed_events` | Applied xAPI statement ids (replay protection) |
| `learning_activity_days` | One row per learner per local day. `CHECK(local_date GLOB 'YYYY-MM-DD')` |
| `streak_freeze_days` | Days bridged by a freeze |
| `courses`, `course_exercises` | Public catalogue (title, difficulty, concepts, position) |
| `learner_courses` | Courses the learner opened (scope for personalisation) |
| `exercise_progress` | Attempts, failed attempts, first mastery |
| `learner_concepts` | First mastery per concept |
| `learner_challenges` | Generated challenges. `UNIQUE(learner, period, period_key, slot)`, partial index on active ones |
| `challenge_progress` | Distinct contributions. PK `(challenge_id, ref)` |
| `achievements` | Level-ups, milestones, challenges, lessons, weekly sweep. `UNIQUE(learner, kind, ref)`, `seen_at` for celebrations |

**Level definitions** are configuration (`LEVEL_NAMES` + `LEVEL_CURVE`) rather than a table, because they are global and versioned with the code. They are served by `GET …/progression/levels` and included in every summary.

**Content schema additions** (optional, backward compatible):
- `exercise.difficulty`: `easy`, `medium` or `hard`; default `medium`.
- `exercise.concepts`: tag ids; default is the exercise itself.
- `learnerTimezone` in the session request.

## 7. API

All routes are read-only, except the acknowledgement call that marks celebrations as seen. They are available in two authenticated scopes:
- **Learner:** `/api/v1/session/progression…` with `Bearer <session access token>`.
  - Valid during the session and for 10 minutes after it ends, read-only, so the end screen can show the summary.
  - Only ever the token's own learner.
- **Host (LMS backend):** `/api/v1/learners/{learnerId}/progression…` with `Bearer <host API key>`.
  - Scoped to that host's learners: the learner key is built from the authenticated host id.

| Method | Path suffix | Returns |
|---|---|---|
| GET | `` (none) | Full `ProgressionSummary`: level, XP, streak, week, daily and weekly challenges, recent XP, achievements, levels |
| GET | `/xp?limit=&before=` | XP ledger page + total |
| GET | `/streak` | Streak stats + 7-day view |
| GET | `/calendar?days=1..366` | Activity calendar (active / protected / none, activity counts) |
| GET | `/challenges?period=daily\|weekly&status=active\|completed\|expired\|all` | Challenges with progress |
| GET | `/challenges/completed` | Completed challenges |
| GET | `/achievements` | Recent achievements |
| GET | `/levels` | Level definitions |
| POST | `/achievements/ack` `{ids:[…]}` | Marks celebrations as shown (display state only; strict body) |

The full contract is in [API.md](API.md) and [openapi.yaml](openapi.yaml). Types are in `packages/shared/src/progression.ts`.

## 8. Security

- No route or WebSocket message accepts XP, amounts, progress, completions or streak days. Unknown WS message types are rejected (`bad_message`). Tests send fabricated `mastered`/`xp` messages and `POST` XP bodies; all are refused, and XP stays 0.
- **Isolation.** Learner keys are derived from the authenticated session or host. A host cannot address another host's learners, and a session token only reaches its own learner. Invalid ids return 400; unknown learners return 404.
- Rate limited per learner or host: 240 requests per minute.
- **Privacy.** Data is pseudonymous: no names, e-mails, audio, video, prompts or solutions. Celebrations are acknowledged through the host or the session, never by global id.

## 9. UI

Shared components live in `apps/tutor/src/journey/` and are imported by the demo LMS. They are presentation-only and use container queries.
- **Tutor:**
  - Lobby: today's goals.
  - Header chip: level, XP bar and streak. It opens the journey panel; the conversation continues in the background.
  - Toasts during the session.
  - End screen: XP earned this session plus the full dashboard.
  - Celebrations only outside the live conversation.
- **Demo LMS:**
  - Dashboard snapshot card.
  - **🏆 Learning journey** page with the full dashboard.
  - Celebrations for unseen achievements, acknowledged through the LMS backend.
- **Celebrations:**
  - Level-up modal shows previous → new level and rewards.
  - Streak milestone modal.
  - Optional chime (off by default, remembered per browser).
  - Confetti and motion are disabled under `prefers-reduced-motion`.

## 10. Testing

`apps/api/test/progression.test.ts` has 15 tests:
- **Streaks:**
  - Consecutive days and missed days; longest streak.
  - Time zones (Paris vs New York) and midnight boundaries, including a DST day.
  - Duplicate activities; non-learning sessions ignored.
  - Milestones paid once; freeze granted, used and exhausted.
- **XP and levels:**
  - Level curve and thresholds.
  - Correct awards (normal, hard, concept, lesson, session); no award for wrong answers; no re-award across sessions.
  - Level-up detection; ledger equals cached total; `recompute`.
  - Duplicate statements ignored.
  - Atomic rollback with fault injection, then a clean retry.
- **Challenges:**
  - 3 daily + 3 weekly challenges, stable across reloads; local-midnight resets.
  - Progress, completion and single payment; expiry and regeneration; expired challenges don't progress.
  - Personalisation (struggling, returning, fast, content-capped targets, end-to-end revision challenge).
- **Security:**
  - 401 without auth.
  - No write routes (404 for POST/PUT XP); strict ack body.
  - Learner and host isolation; invalid ids.
  - End-to-end WebSocket session with fabricated events rejected, real mastery rewarded, live `progression` push, host-scope read, idempotent ack.

Run with `npm test`. Verified manually with real Gemini in the browser pane on 2026-11-23:
- Exercise mastered → +160 XP, level 2, toasts during the session, celebration only when the panel was opened.
- End screen showed +200 XP; the LMS journey page and snapshot showed the same data.
- No horizontal scroll at 375 px.

## 11. Configuration

| Setting | Where |
|---|---|
| Reward amounts, milestones, freeze limits, level curve and names, personalisation thresholds | `apps/api/src/progression/config.ts` |
| Challenge templates, targets and XP tiers | `apps/api/src/progression/challenges.ts` |
| Database file | `PROGRESSION_DB_FILE` (default `apps/api/.data/progression.db`; `""` = in-memory; Docker: `/data/progression.db` on the `api-data` volume) |
| Learner time zone | `learnerTimezone` in `POST /api/v1/sessions` (the demo LMS sends the browser's zone) |
| Exercise difficulty and concepts | `content.course.exercises[].difficulty` and `.concepts` |

Changing reward values affects new awards only. Past ledger rows keep the amount actually granted.

## 12. Limitations

- **Single node.** SQLite is single-node. It's fine for one API instance; for horizontal scaling, move these tables to PostgreSQL (the SQL is portable; see MANUAL_REMEDIATION §4).
- **Narrow definition of "lesson".** A lesson is one course content payload (`courseActivityId`). Modules inside a course are not tracked separately, because exercises are not linked to modules in the content schema.
- **Ambiguous spec activities.** "Explain a concept to the AI tutor" is not used as a challenge, because explanation quality has no verifiable server-side signal beyond rubric mastery.
