# Privacy (RGPD/GDPR) and security design

## Data inventory and retention

| Data | Where | Retention |
|---|---|---|
| Host API key | Host backend only. The tutor stores only its SHA-256 (`TUTOR_HOSTS`) | Config |
| Learner id | Pseudonym chosen by the host (format-enforced, e-mails rejected) | Session memory, plus xAPI statements at the host |
| Config + content JSON (incl. solutions, rubrics) | Tutor API **process memory** | Deleted when the session ends (explicit end, 60 s after disconnect, max duration, or an unredeemed link expiring) |
| Launch token / session access token | Only their SHA-256 hashes on the server. The access token lives in iframe JS memory | Launch token: single use and `launchTtlSeconds`. Access token: session lifetime |
| Microphone audio, screen and camera frames | Relayed in memory from browser → API → Gemini Live. **Never written to disk, logged or stored by this platform** (test-verified, `claims.test.ts`). Google processes them under its Gemini API terms (see below) | None on our side |
| Tutor audio | Relayed in memory to the browser and played | None |
| Transcripts | Shown in the learner's iframe only. Not persisted server-side | None |
| Gemini resumption handle | Session memory (opaque) | Session |
| xAPI statements | Durable outbox file (`XAPI_OUTBOX_FILE`) until delivered (≈ 42 min of retries, then dead letter), then the host's LRS/LMS | Until delivery; then host's policy |
| Learning progression (XP ledger, streak days, exercise attempts, challenges, achievements, time zone) | SQLite `PROGRESSION_DB_FILE`, keyed by the pseudonym | Until erased: `DELETE /api/v1/learners/{id}/progression` (export: `GET …/progression/export`) |
| Logs | Event names, session ids, statement ids, latency. No tokens, payloads, transcripts, solutions or media (auth headers redacted) | Log rotation |

**Gemini data terms (verified 2026-11-23, Gemini API Additional Terms, effective 2026-03-23).**
- **Free (unpaid) tier:** Google may use content to improve its products, and human reviewers may read it ("Do not submit … personal information to the Unpaid Services").
- **Production requirement:** use **Paid Services**, meaning a billed Cloud project (`GEMINI_PAID_TIER=true`) or Vertex AI (`GEMINI_BACKEND=vertex`), under Google's Data Processing Addendum.
- **EEA, UK and Switzerland:** only Paid Services may be used for users there.
- **Age:** users must be 18 or older.
- **Startup warning:** the API logs `gdpr.gemini_free_tier` until the paid tier is declared.

Full claim-by-claim evidence: [CLAIMS_VERIFICATION.md](CLAIMS_VERIFICATION.md).

Data flows to a sub-processor: in Gemini mode, audio, screen frames and the **learner-safe** system instruction (course text without solutions or rubrics) go to Google's Gemini Live API. In demo mode, the browser's Web Speech API may send speech to the browser vendor's recognition service. Typed input avoids this.

## Camera, microphone and screen: opt-in only
- All three are **off when the tutor opens** (`micOn`, `sharing`, `cameraOn` start as `false` in `apps/tutor/src/App.tsx`). Nothing starts them automatically.
- Each one starts only after the learner clicks its button, and the browser then shows its own permission prompt (`getUserMedia` / `getDisplayMedia`). Refusing it leaves the session usable by text.
- The iframe may use these devices only when the host allows it (`Permissions-Policy` in `deploy/Caddyfile`, `allow="…"` on the host's iframe).
- A visible indicator stays on while a device is active, and clicking the button again stops the stream.

## RGPD/GDPR: what the platform provides, and what remains to decide
The platform is **designed to make compliance easier**: pseudonymous learner ids, no stored audio, video or transcripts, data minimisation, export and erasure endpoints, and media off by default. **Compliance itself depends on decisions Mobiletic and each host LMS must make.** Until they are made, the product must not be described as "RGPD-compliant".

| Point to decide | Why it matters | Current state / recommendation |
|---|---|---|
| Roles (controller / processor) | The LMS or school decides the purpose, so it is usually the controller. Mobiletic is a processor, and Google is a sub-processor | Sign a data processing agreement (art. 28) between the host and Mobiletic; list Google as a sub-processor |
| Legal basis and learner notice | Learners must be told what is processed, by whom, and for how long (art. 13) | Add the notice to the host LMS before launch; this repository provides the data inventory above |
| Learner age | Google's Gemini API terms require users to be **18 or older**. Minors need a specific legal assessment and, in France, parental consent under 15 for consent-based processing | **Not enforced by the tutor.** The host must restrict access to adults or obtain a legal assessment first |
| Processing region | Learner content goes to Google. `GOOGLE_CLOUD_LOCATION` defaults to `us-central1` (Vertex AI), and the Developer API does not let you choose a region | For EU learners: `GEMINI_BACKEND=vertex` with a European region (e.g. `europe-west1`), after checking that the Live model and Live Avatar are offered there. The API and its SQLite database should also be hosted in the EU |
| Retention of progression data | XP, streaks and attempts are kept until erased | Agree on a retention period with the host (for example the end of the course + N months) and run the erasure endpoint accordingly |
| Impact assessment (DPIA) | Live audio and video processing by AI for learners can require one | To be assessed by the controller with its DPO |

## Security controls
- **Host authentication:** bearer API key compared by constant-time SHA-256 match, plus per-host rate limiting.
- **Rate limits behind a reverse proxy:** the launch endpoint is limited per client IP. By default (`TRUST_PROXY=false`) the API uses the TCP peer address, which is correct only when the API is exposed directly. Behind Caddy, Nginx or a load balancer, set `TRUST_PROXY` to the proxy IPs/CIDRs (`docker-compose.yml` uses `uniquelocal`). Otherwise all learners share one limit. `true` and hop counts are refused, so clients cannot spoof `X-Forwarded-For` (`apps/api/test/trust-proxy.test.ts`).
- **Payload validation:** strict Zod schemas (unknown fields rejected), size limits and a 512 KB body limit. Callback URLs are restricted to registered origins (SSRF), and redirects are refused on delivery.
- **Launch URLs:** 256-bit random tokens in the URL fragment, stored hashed, single use (deleted before any other check), expiring, and bound to one session. Redeeming one issues a separate session-bound access token.
- **Iframe:** CSP `frame-ancestors` limited to registered embed origins, `Referrer-Policy: no-referrer`. The WebSocket checks `Origin`, and authentication happens in the first message (no token in the URL).
- **Protected content:** the public session view is an explicit allow-list projection (tested). Solutions and rubrics are never placed in the AI system prompt. The model can only call `get_hint` (progressive hints) and `evaluate_answer` (returns status, score and guidance, never the answer).
- **Socratic enforcement and prompt injection:** (1) architectural: the model never has the answer, so it cannot leak it. (2) A system instruction that marks learner input and screen content as data and forbids revealing answers or changing roles. (3) An injection detector for logging and for the demo engine. (4) An output guard that redacts the active exercise's answer from relayed transcripts. Limitation: spoken audio cannot be redacted after generation. This is why (1) is the primary control.
- **Scores:** computed only server-side. The WebSocket protocol has no message that can set progress or emit xAPI. Attempts are capped.
- **Secrets:** `.env` is generated locally (`npm run setup`) and git-ignored. The Gemini API key never leaves the API process.
- **Deliverable archive:** build it with `npm run package`. The ZIP contains `.env.example` only (no real values). It leaves out `.env`, `.claude/settings.local.json`, learner data (`.data/`), `node_modules` and builds. It refuses to build if a secret value from `.env`, a Google API key or a local machine path appears in any shipped file. Each recipient creates their own keys.
