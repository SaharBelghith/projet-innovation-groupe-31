# How it works

## 1. Launch
1. The learner clicks **Talk to AI Tutor** in the LMS.
2. The LMS backend calls `POST /api/v1/sessions` with its host key. The body contains the pseudonymous `learnerId`, the learner's `learnerTimezone`, and the config + content JSON, including hidden solutions and rubrics.
3. The API validates everything, creates an isolated in-memory session and returns a single-use `launchUrl`. The token travels in the URL fragment.
4. The LMS opens the URL in an iframe (`allow="microphone; camera; display-capture"`).
5. The tutor app redeems the token once (`/launch`) for a session access token kept in memory, then opens `WS /api/v1/live`.

## 2. Conversation
- **Relay.** The API relays audio, screen frames and text to Gemini Live (`GeminiLiveProvider`), or to the deterministic demo engine when no key is set.
- **No secrets reach the model.** The model never receives solutions or rubrics. It can only call two server tools:
  - `get_hint`: progressive hints.
  - `evaluate_answer`: deterministic rubric scoring; an optional LLM pass can only add credit.
- **Output guard.** Tutor transcripts pass through a guard that redacts answer leaks.
- **Privacy.** Nothing about the media is stored; audio and video (screen share and optional camera) are processed in memory only.
- **Avatar.** The avatar is a visual layer chosen per session by `AvatarProvider`. With Vertex AI + Gemini Enterprise, Google Live Avatar video arrives as `avatar_frame` messages. Otherwise a labelled fallback is shown. See [GOOGLE_AVATAR_SETUP.md](GOOGLE_AVATAR_SETUP.md).

## 3. Learning events (single source of truth)
`SessionService.emit()` builds each xAPI statement server-side:
- `launched`
- `answered` (every evaluation)
- `mastered` (first success per exercise per session)
- `completed` (session end)

Every statement goes to two consumers:
1. **xAPI outbox → LMS.** HMAC-signed, retried, de-duplicated by deterministic id. See [xapi.md](xapi.md).
2. **Progression engine.** Turns the same verified events into XP, levels, streaks and challenge progress, in one SQLite transaction per event, idempotent by statement id. See [GAMIFICATION_SYSTEM.md](GAMIFICATION_SYSTEM.md).

## 4. Progression in the UI
- **Tutor iframe.** The WebSocket pushes `progression` messages:
  - Toasts during the session.
  - A header chip that opens the Learning Journey panel.
  - Today's goals in the lobby.
  - XP earned plus the full dashboard on the end screen.
  - Full-screen celebrations (level-up, streak milestone) never interrupt the live conversation.
- **LMS.** The LMS backend reads `GET /api/v1/learners/{id}/progression` with its host key. The demo LMS shows a dashboard card and a **Learning journey** page, and acknowledges celebrations server-to-server.

## 5. End
The learner, the host, expiry or abandonment (60 s without a connection) ends the session:
- The API emits `completed` and purges the session from memory.
- The access token keeps **read-only progression** access for 10 more minutes, so the end screen can display the summary.

## 6. Persistence
| Data | Where | Lifetime |
|---|---|---|
| Sessions, content, solutions, tokens | API memory | Until the session ends |
| Pending xAPI statements | `XAPI_OUTBOX_FILE` (JSON) | Until delivered or dead-lettered |
| Progression (pseudonymous) | `PROGRESSION_DB_FILE` (SQLite) | Durable |
| Audio, video, transcripts | Never stored | — |
