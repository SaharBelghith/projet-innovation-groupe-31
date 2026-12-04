# CLAUDE.md — working on the Mobiletic AI Video Tutor

## Layout
- `packages/shared`: Zod schemas (config, content, session request, xAPI), WS protocol, progression read models (`progression.ts`) and examples. Regenerate `docs/schemas` with `npm run schemas` after schema changes.
- `apps/api`: Fastify API.
  - `sessions/`: in-memory sessions; `SessionService.emit()` is **the** event hub.
  - `tutor/`: tools, evaluator, guard, providers.
  - `xapi/`: statements and durable outbox.
  - `progression/`: gamification engine (SQLite).
  - `avatar/`: `AvatarProvider` (Google Live Avatar on Vertex only; labelled illustrated or portrait fallbacks).
- `apps/tutor`: React iframe app (navy call UI). `src/avatar/` holds the stage, video renderer, fallbacks and waveform; `src/journey/` holds the shared Learning Journey components, also imported by the demo LMS.
- `apps/demo-lms`: reference host. The web app is on :5173; the backend on :3000 holds the host key and proxies progression.
- `docs/`: `HOW_IT_WORKS.md`, `API.md`, `GAMIFICATION_SYSTEM.md`, `GOOGLE_AVATAR_SETUP.md`, `CLAIMS_VERIFICATION.md` (evidence for the 5 product claims), `LIVRABLE_MVP.md/.pdf`, `rapport/` (LaTeX report), `MANUAL_REMEDIATION.md` (status of unverified items), `openapi.yaml`, `xapi.md`, `privacy-and-security.md`.

## Commands
- `npm run dev`: all 4 processes. API/LMS servers restart on `.env` and source changes.
- `npm test` (Vitest), `npm run typecheck`, `npm run smoke -- --expect=gemini` (stack must be running).
- `npm run schemas`, `npm run build`.

## Invariants (do not break)
- Solutions, rubrics and hints never reach the browser or the model. The model only calls `get_hint` and `evaluate_answer`.
- Host keys and the Gemini key stay server-side. Never log tokens, keys or solutions. Never store audio or video.
- xAPI semantics are fixed: `launched`, `answered`, `mastered`, `completed`. Gamification consumes them; it does not change them.
- **Gamification:**
  - XP, progress and completions come only from server events.
  - There is no write endpoint for them, by design.
  - Every reward is unique on `(learner_key, reason, source_ref)`.
  - Each event is applied in one transaction (`ProgressionDb.tx`).
  - Reward values live only in `apps/api/src/progression/config.ts`.
- Full-screen celebrations never show during a live conversation; toasts only.
- **Avatar honesty:**
  - Only Google's avatar may be labelled as real-time video.
  - Fallbacks stay labelled.
  - Never animate a real photo or fake lip-sync; the waveform uses measured audio only.
  - Google Live Avatar needs `GEMINI_BACKEND=vertex`; the AI Studio key rejects `avatar_config`.
- Learner ids are pseudonymous (`lrn_…`). `learnerTimezone` is an IANA zone.

## Conventions
- TypeScript ESM, run with tsx. Zod 4. Tailwind v4. The demo LMS and Learning Journey follow `apps/demo-lms/DESIGN.md`: neutral surfaces, `brand-*` = one blue accent (#2453d4, no violet), hairline `rounded-xl` cards, Geist, line icons (`apps/tutor/src/journey/icons.tsx`), no emoji or gradients. The tutor call UI is deep navy (`.glass` / `.stage-bg` in `apps/tutor/src/index.css`) with blue and cyan accents.
- Schema changes: add a new entry to `MIGRATIONS` in `progression/db.ts`. Never edit an applied migration.
- Tests live in `apps/api/test/*.test.ts`. Use `testApp()` from `helpers.ts` (in-memory DB and outbox, demo provider).
