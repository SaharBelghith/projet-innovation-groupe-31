# xAPI statements

All statements are built **and validated** on the tutor backend (`apps/api/src/xapi/statements.ts`, validated with
`XapiStatementSchema`, xAPI 1.0.3), then delivered server-to-server. The browser has no message type that can create,
modify or score a statement: scores come exclusively from the server-side rubric evaluation.

| Verb | IRI | Emitted when | Object | Result |
|---|---|---|---|---|
| launched | `http://adlnet.gov/expapi/verbs/launched` | Once, when the single-use launch link is redeemed by the tutor iframe | course / guide activity (`config.activities.courseActivityId`) | — |
| answered | `http://adlnet.gov/expapi/verbs/answered` | Every server-side evaluation of a learner answer (AI calls `evaluate_answer`, or the demo engine detects an answer) | exercise activity (`config.activities.exerciseActivityIds[id]`) | `score {scaled, raw, min, max}`, `success` (≥ mastery threshold), `completion: true` |
| mastered | `http://adlnet.gov/expapi/verbs/mastered` | Once per exercise, the first time an evaluation reaches the mastery threshold (`rubric.masteryThreshold` or `config.session.masteryThreshold`, default 0.8) | exercise activity | `score`, `success: true` |
| completed | `http://adlnet.gov/expapi/verbs/completed` | Once, when a launched session ends: the learner clicks End, the host calls `/sessions/{id}/end`, the tutor stays disconnected for 60 s, or the session reaches `maxDurationMinutes` | course / guide activity | `completion: true`, `success` (all exercises mastered), `score.scaled` (= mastered / total), `duration` (ISO 8601) |

Common fields:
- `actor`: `{objectType:"Agent", account:{homePage: host.homePage, name: learnerId}}`, a pseudonym only.
- `context.registration` = tutor session id; `context.contextActivities.parent` = course (for exercise statements);
  `context.extensions` = session id, tutor mode, attempt number, hints used.
- `timestamp` is ISO 8601 and `version` is `1.0.3`.
- `id` is a deterministic UUID (v8) of `host | session | eventKey` (`launched`, `answered:<ex>:<attempt>`, `mastered:<ex>`, `completed`). Duplicates are suppressed in-process, and receivers can de-duplicate by id.

Delivery (`apps/api/src/xapi/dispatcher.ts`): HMAC-signed POST with a 5 s timeout and `redirect: error`. Retries on network errors, 408, 429 and 5xx after 1 s, 5 s, 30 s, 2 min, 10 min and 30 min (≈ 42 min total). Pending statements are persisted in a durable outbox file and resumed after a restart (`GET /api/v1/xapi/outbox` lists them). Other 4xx responses are permanent failures and are logged by id and verb (never content). Delivered statements are dropped from memory.

Anti-abuse: `maxAttemptsPerExercise` (default 10) caps evaluations per exercise. Hedged answers such as "5 or 10" never satisfy a numeric criterion.
