# Verification of the five product claims

Verified 2026-11-23 in three ways:
- **Automated tests:** `apps/api/test/claims.test.ts` (12 tests) runs a full tutor session and inspects everything sent to the browser, everything logged and everything written to disk.
- **Runtime checks:** against the running stack (curl, production builds).
- **Browser checks:** in a real Chromium browser.

| # | Claim | Verdict |
|---|---|---|
| 1 | Protected solutions | ✅ True (wording clarified) |
| 2 | Protected token | ✅ True (wording clarified) |
| 3 | Reliable scores | ✅ True on the tutor side. ⚠️ One demo-LMS gap was **fixed** |
| 4 | GDPR | ✅ True after fixes. The owner confirmed on 2026-11-23 that the Gemini key belongs to a **billed** Cloud project (`GEMINI_PAID_TIER=true`, Google DPA; the startup warning is gone). Billing itself can't be checked from the code. ⚠️ The age ≥ 18 rule still needs a decision |
| 5 | Universal integration | ⚠️ True, but **only on registered origins**, and the iframe now also needs `camera` |

---

## 1. Protected solutions

**Claim:** solutions and grading rubrics stay on the service's server and are never sent to the learner's browser.

**Evidence**
- `claims.test.ts` runs a complete session: wrong answer, answer request, prompt injection, correct answer, progression APIs, end. It concatenates **every** HTTP body and **every** WebSocket message the browser received and checks that none contains:
  - the solution or its explanation;
  - any rubric criterion;
  - any of the keys `hidden`, `solution`, `rubric`, `criteria`, `masteryThreshold`, `anyOf`.
- **Hints are not sent up front:** the launch view only contains a hint count.
- **The tutor's speech never states the answer before mastery.** This combines the output guard with the Socratic engine.
- **The model never receives the solution or rubric:** the system prompt contains neither (`tutor.test.ts`). The model only calls two server-side tools, `get_hint` and `evaluate_answer`.
- **Production bundles** (`npm run build`) contain no solution or rubric fields.
- **The host page's course view** (`GET /lms-api/course`) contains no `hidden`, `solution`, `rubric`, `hints` or `answer` field.

**Nuance (wording):**
- **Optional grader:** when `LLM_GRADER=gemini`, a separate server-to-Google call sends the **descriptions** of the open-ended rubric criteria, never the solution, so the grader can recognise paraphrases.
- **Hints:** these are progressive pedagogical aids. They are released to the learner one at a time, on request.

## 2. Protected token

**Claim:** the access token stays on the host platform's server. The browser only receives the temporary session URL.

**Evidence**
- **Session-creation response:** it contains exactly `sessionId`, `launchUrl`, `launchExpiresAt` and `expiresAt`.
  - The launch token travels in the URL **fragment** (`#launch=`), which is never sent over the network. There is no query string.
  - The URL expires in ≤ 10 minutes (default 2 minutes) and is **single use**: a second use returns 404.
- **The host key never appears** in any response to the browser or in the logs (test).
- **Runtime:** the LMS browser endpoint returns only `sessionId, launchUrl, expiresAt`. Neither the host key, the webhook secret, the pseudonymisation secret nor the Gemini key appears in it, nor in the production bundles. Values were compared without being displayed.
- **Clarification:** after redeeming the URL, the iframe receives a **session-scoped access token**, held in memory only. That token is useless for host operations: creating a session, reading the xAPI outbox or reading host progression all return 401 (test).

## 3. Reliable scores

**Claim:** xAPI statements go server to server, so the learner cannot change their score.

**Evidence**
- **Fabricated results are refused.** WebSocket messages sent by the browser (`answered`, `mastered`, `xp`, `statement`) are rejected (`bad_message`) and produce **no** statement. Only real evaluations produce one: `launched, answered, answered, mastered, completed`.
- **Built and signed server-side.** Every statement is built and validated server-side (xAPI 1.0.3) and **HMAC-signed**. Changing the score invalidates the signature (test).
- **Never through the browser.** The browser never receives a statement or the webhook secret (test). The progression API has no write route.
- **Forgery is rejected at runtime.** A forged statement POSTed to the LMS receiver gets **401** without a signature, with a fake signature, and when signed with the wrong secret.
- **Gap fixed in the demo LMS.** `DELETE /lms-api/xapi/statements`, the "Clear demo data" button, was open to anyone, including the learner. It is now **disabled in production** (403, verified) and can be re-enabled only with `LMS_ALLOW_DEMO_RESET=true`.

## 4. GDPR

**Claim:** the learner is known only by a pseudonymous identifier. Audio and video are processed in memory and never stored. Only xAPI data is kept.

**What is true (verified)**
- **Pseudonymous identifiers.** E-mails, names with spaces and short identifiers are rejected (422). The LMS sends an HMAC pseudonym (`lrn_…`).
- **Nothing sensitive is logged.** The logs contain no learner text, no audio, no video, no token and no solution (captured during a session in a test).
- **Only two files are written to disk:** the xAPI outbox and the progression database, neither of which contains media or learner text (test).

**What was inaccurate, and fixed**
- **"Only xAPI data is kept" was false.** The service also keeps, pseudonymously:
  - the **progression database**: XP, streaks, attempts per exercise, challenges, and the time zone;
  - the **xAPI outbox**, until each statement is delivered.
- **Data-subject rights added.**
  - `GET /api/v1/learners/{id}/progression/export` gives the right of access and portability.
  - `DELETE /api/v1/learners/{id}/progression` gives the right to erasure.
  - Both use host authentication and are tested.
- **The learner notice was misleading.** It now reads "processed live by the AI service (Google Gemini) and never recorded by this platform".

**What is still false in production (manual action required)**
- **Free tier:** with an **unpaid** Gemini key, Google's terms (Gemini API Additional Terms, effective March 23, 2026) say Google "uses the content you submit… to… improve… Google products", that "human reviewers may read" it, and "Do not submit… personal information to the Unpaid Services".
  - Users in the **EEA, Switzerland or the United Kingdom** may only be served through **Paid Services**, which come with Google's Data Processing Addendum.
- **Age:** the terms also require users to be 18 or older, and the client must not be "directed towards… individuals under the age of 18". For minors, check whether a Google Cloud / Vertex AI offer covers your case.
- **What to do:**
  - Use a key from a Google Cloud project **with billing enabled**, then set `GEMINI_PAID_TIER=true`; or use `GEMINI_BACKEND=vertex`.
  - Have a DPA in place, and record Google as a sub-processor in your register.
  - Until then, the API logs `gdpr.gemini_free_tier` at startup (verified).
- **Retention:**
  - **xAPI outbox:** statements are deleted once delivered, or kept as dead letters after about 42 minutes of retries.
  - **Progression database:** kept until erased through the API.
  - **Sessions:** purged from memory when they end.

## 5. Universal integration

**Claim:** the modal works in any web page. The iframe must allow the microphone and screen sharing (`allow="microphone; display-capture"`).

**Evidence**
- **Any page, any framework.** `apps/demo-lms/public/embed-plain.html` is a page with **no framework and no build step**: one button, one `fetch` to its own backend, one iframe. It opens the tutor (verified in the browser).
  - The browser confirms that `microphone`, `camera` and `display-capture` are delegated to the iframe.
  - The launch URL has no query string.
- **Registered origins only.** The same page served from an **unregistered origin** (`http://[::1]:5173`) is **blocked** by the browser: "Framing 'http://localhost:5174/' violates … frame-ancestors". This protection against clickjacking is intentional.
- **Production config.** `deploy/Caddyfile` sends `frame-ancestors` (registered origins) and `Permissions-Policy: microphone, camera, display-capture`.

**Corrections**
- **Registered origins.** The modal works in any page **whose origin is registered** by the host (`allowedEmbedOrigins`), whatever its technology.
- **Camera.** The `allow` attribute must now be `"microphone; camera; display-capture"` (camera is optional, enabled per configuration).
- **HTTPS.** In production the page must be served over HTTPS, which browsers require for the microphone, camera and screen sharing.

---

## Corrected wording (French, ready to paste)

- **Solutions protégées :** les solutions et les grilles d'évaluation restent sur le serveur du service. Elles ne sont jamais envoyées au navigateur de l'apprenant, ni au modèle d'IA du tuteur. Seuls les indices sont délivrés progressivement, à la demande.
- **Token protégé :** la clé d'API de la plateforme hôte reste sur son serveur. Le navigateur ne reçoit qu'une URL de session temporaire, à usage unique, dont le jeton voyage dans le fragment d'URL. L'iframe obtient ensuite un jeton limité à cette session, sans aucun droit d'hôte.
- **Scores fiables :** les statements xAPI sont construits, validés et signés (HMAC) par le serveur, puis envoyés de serveur à serveur. Aucun message du navigateur ne peut créer ou modifier un score, et un statement falsifié est rejeté par la plateforme hôte.
- **RGPD :** l'apprenant n'est connu que par un identifiant pseudonymisé. L'audio, la vidéo et le texte de la conversation sont traités en mémoire et jamais stockés par la plateforme ; ils sont transmis en direct à Google Gemini. Les données conservées sont les statements xAPI (jusqu'à leur livraison) et la progression pédagogique pseudonymisée, exportable et effaçable via l'API. En production, utiliser un projet Google Cloud facturé (Gemini API payante ou Vertex AI, avec l'avenant de traitement des données de Google) : l'offre gratuite n'est pas adaptée aux données personnelles.
- **Intégration universelle :** la modale fonctionne dans n'importe quelle page web, quelle que soit sa technologie (exemple HTML pur fourni), dès lors que son origine est déclarée par la plateforme hôte. L'iframe doit autoriser le micro, la caméra et le partage d'écran (`allow="microphone; camera; display-capture"`), et la page doit être servie en HTTPS.

## How to re-verify

```powershell
npx vitest run apps/api/test/claims.test.ts
```

For the browser checks, open http://localhost:5173/embed-plain.html (it works), then http://[::1]:5173/embed-plain.html (it is blocked by `frame-ancestors`).
