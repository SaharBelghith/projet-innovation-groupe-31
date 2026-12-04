# Integrating the AI Video Tutor into any LMS

The tutor is LMS-agnostic. Any web platform with a backend can integrate it in four steps.
The demo LMS (`apps/demo-lms/server/index.ts` + `TutorModal` in `apps/demo-lms/src/App.tsx`) is the reference implementation.

```
Browser (LMS page)        LMS backend                  Tutor API                    Gemini Live
      │ click "Talk to tutor"  │                            │                             │
      ├──────────────────────► │ POST /api/v1/sessions      │                             │
      │                        │ Bearer <host key>          │                             │
      │                        │ {learnerId, config, content}──► validate, store (memory) │
      │                        │ ◄── {launchUrl, sessionId} │                             │
      │ ◄── launchUrl ─────────┤                            │                             │
      │ <iframe src=launchUrl allow="microphone; camera; display-capture">                        │
      │ tutor app: POST /api/v1/launch (single use) ───────►│                             │
      │ WS /api/v1/live (auth msg) ═══ audio/video/text ═══►│═══ server-side relay ══════►│
      │                        │ ◄── signed xAPI (server-to-server, retried) ─────────────│
```

## 1. Register the host
The tutor operator adds the host to `TUTOR_HOSTS` with: `id`, `apiKeySha256` (SHA-256 of the API key — the tutor never stores the raw key), `webhookSecret`, `allowedCallbackOrigins` (SSRF protection), `allowedEmbedOrigins` (CSP `frame-ancestors`), `homePage` (xAPI actor account home page).

## 2. Create a session from your backend
```bash
curl -X POST http://localhost:4000/api/v1/sessions \
  -H "Authorization: Bearer $TUTOR_API_KEY" -H "Content-Type: application/json" \
  -d @request.json
# → 201 {"sessionId":"…","launchUrl":"http://localhost:5174/#launch=…","launchExpiresAt":"…","expiresAt":"…"}
```
`request.json` = `{ "learnerId": "<pseudonym>", "config": {…}, "content": {…} }` — see
`packages/shared/examples/*.json` and `docs/schemas/*.schema.json`.

Rules:
- **Never call this from the browser.** The API key must stay on your server.
- `learnerId` must be a pseudonym (8–128 chars of `[A-Za-z0-9_-]`; e-mails are rejected). Derive it with an HMAC of your internal id, as the demo does.
- `content` may include `hidden.solution` and `hidden.rubric` per exercise. They stay on the tutor backend: they are never sent to the browser **nor to the AI model**.
- `config.callback.url` must belong to one of your registered callback origins.

## 3. Open the launch URL in an iframe modal
```html
<iframe src="{launchUrl}" allow="microphone; camera; display-capture" referrerpolicy="no-referrer"></iframe>
```
- The URL is valid once, for `launchTtlSeconds` (default 120 s). Request a new one each time the learner opens the tutor.
- The token is in the URL fragment (`#launch=`), so it never reaches server logs or `Referer` headers. The tutor removes it from the address bar immediately.
- When the learner closes your modal, call `POST /api/v1/sessions/{id}/end` from your backend so that `completed` is emitted and session data is purged right away. Otherwise the session ends 60 s after the tutor disconnects, or at `maxDurationMinutes`.
- Optional: listen for `window.postMessage({type:"mobiletic-tutor:ended"})` from the tutor origin.

## 4. Receive xAPI statements
Expose a `POST` endpoint at `config.callback.url`:
1. Read the **raw** body and verify `X-Tutor-Signature: t=<unix>,v1=<hex>` = HMAC-SHA256(webhookSecret, `t + "." + rawBody`), with a ±5 min tolerance.
2. Validate the xAPI statement (`docs/schemas/xapi-statement.schema.json`).
3. De-duplicate by `statement.id`. Ids are deterministic per logical event, so retries can never double-count.
4. Respond `200`. Any 5xx, 408 or 429 response, or a timeout, is retried 6 times over ≈ 42 min. Pending statements survive tutor restarts.

See `docs/xapi.md` for the exact emission rules.
