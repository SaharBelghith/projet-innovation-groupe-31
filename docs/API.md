# API reference

Base URL: `http://localhost:4000` in dev. The machine-readable contract is [openapi.yaml](openapi.yaml), also served at `GET /api/v1/openapi.yaml`. Types live in `packages/shared/src`.

**Auth schemes**
- **Host key:** `Authorization: Bearer <host API key>`. Server-to-server only; the key is stored hashed in `TUTOR_HOSTS`.
- **Session token:** `Authorization: Bearer <accessToken>`, returned by `/launch` and held in the tutor iframe's memory only.

**Errors:** `{ "error": { "code": "…", "message": "…", "details"?: [{path, message}] } }`.

## Sessions and tutor

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/api/v1/sessions` | Host | Create a session. Body: `{learnerId, learnerTimezone?, config, content}` (see `docs/schemas/`). Returns `201 {sessionId, launchUrl, launchExpiresAt, expiresAt}` |
| POST | `/api/v1/sessions/{id}/end` | Host | End a session: emits `completed`, purges data. `204` |
| POST | `/api/v1/launch` | Launch token (body) | Single-use redeem. Returns `{accessToken, session}` (learner-safe view) |
| GET | `/api/v1/session` | Session | Learner-safe view + exercise progress |
| POST | `/api/v1/session/end` | Session | End from the iframe. `204` |
| WS | `/api/v1/live` | Session (first message) | Real-time channel; see `protocol.ts` |
| GET | `/api/v1/xapi/outbox` | Host | Pending xAPI statements for this host |
| GET | `/healthz`, `/api/v1/healthz` | None | Health |

**`/api/v1/live` messages**
- **Client → server:** `auth`, `audio`, `audioStreamEnd`, `video` (`source`: `screen` | `camera`, ≈ 1 fps each, only if enabled in the host config), `text`, `focus`, `interrupt`, `metric`, `end`. Any other type is rejected (`bad_message`); no message can set scores or XP.
- **Server → client:** `ready`, `audio`, `avatar_frame` (Google Live Avatar output), `avatar` (`{state:"unavailable", reason}`: switch to the labelled fallback), `transcript`, `interrupted`, `turnComplete`, `progress`, `status`, `error`, `ended`, and `progression` (`{events: ProgressionEvent[], summary: ProgressionSummary}`, pushed after every applied learning event).

## Learning progression

The same resources are available in two scopes:

| Scope | Prefix | Auth |
|---|---|---|
| Learner (tutor iframe) | `/api/v1/session/progression` | Session token: live, or a session that ended < 10 min ago (read-only view) |
| Host (LMS backend) | `/api/v1/learners/{learnerId}/progression` | Host key. Only that host's learners |

| Method | Suffix | Query / body | Response |
|---|---|---|---|
| GET | (none) | — | `ProgressionSummary` |
| GET | `/xp` | `limit` 1–100 (20), `before` (id cursor) | `{total, entries: XpEntry[]}` |
| GET | `/streak` | — | `{streak, week, timezone, today}` |
| GET | `/calendar` | `days` 1–366 (30) | `{timezone, today, days: [{date, activities, state}]}` |
| GET | `/challenges` | `period` daily/weekly, `status` active (default)/completed/expired/all, `limit` | `{challenges: ChallengeView[]}` |
| GET | `/challenges/completed` | — | `{challenges}` |
| GET | `/achievements` | — | `{achievements: AchievementView[]}` |
| GET | `/levels` | — | `{levels: LevelInfo[]}` |
| POST | `/achievements/ack` | `{ids: number[]}` (strict) | `{acknowledged: n}` (display state only) |
| GET | `/export` | — | Every stored row about the learner (GDPR access/portability) |
| DELETE | *(host scope only)* `/api/v1/learners/{learnerId}/progression` | — | `204`: erases all progression data (GDPR erasure); `404` if none |

**Status codes**
- `401`: bad or missing auth.
- `400`: invalid query, body or `learnerId`.
- `404`: no progression for this learner yet, or a route that doesn't exist (there are **no** write routes for XP, progress or completion).
- `429`: rate limit (240 requests per minute per learner or host).

**Example**: a host reads a learner's summary.
```bash
curl -H "Authorization: Bearer $HOST_KEY" http://localhost:4000/api/v1/learners/lrn_8f3a9c2b1d/progression
```
```jsonc
{
  "timezone": "Europe/Paris", "today": "2026-11-23",
  "level": { "level": 2, "name": "Explorer", "totalXp": 200, "levelMinXp": 100, "nextLevel": { "level": 3, "name": "Curious Mind", "minXp": 280 }, "progress": 0.556 },
  "streak": { "current": 1, "longest": 1, "totalActiveDays": 1, "lastActiveDate": "2026-11-23", "status": "active_today", "freezes": { "available": 0, "max": 2 }, "nextMilestone": { "days": 3, "xp": 30 }, "milestones": [ … ] },
  "week": [ { "date": "2026-11-17", "weekday": "Tue", "state": "missed" }, …, { "date": "2026-11-23", "weekday": "Mon", "state": "active" } ],
  "challenges": { "daily": [ { "id": "…", "title": "Show up today", "objective": "Complete 1 learning session", "progress": 1, "target": 1, "xpReward": 20, "status": "completed", "expiresAt": "…" }, … ],
                  "weekly": [ … ], "weeklyBonus": { "xp": 100, "earned": false }, "dailyResetsAt": "…", "weeklyResetsAt": "…" },
  "recentXp": [ { "id": 7, "amount": 20, "reason": "session_completed", "label": "Completed a learning session", "createdAt": "…" } ],
  "achievements": [ { "id": 3, "kind": "level_up", "title": "Level 2: Explorer", "fromLevel": 1, "toLevel": 2, "seen": true, … } ],
  "levels": [ { "level": 1, "name": "Beginner", "minXp": 0 }, … ]
}
```

The demo LMS backend proxies these routes as `GET /lms-api/progression` and `POST /lms-api/progression/ack`, so the host key stays on the LMS server.

## Webhook (tutor → host)

xAPI statements are delivered with a `POST` to `config.callback.url`. They carry the `X-Tutor-Signature: t=<unix>,v1=<hmac-sha256>` header and are retried from a durable outbox. See [xapi.md](xapi.md).
