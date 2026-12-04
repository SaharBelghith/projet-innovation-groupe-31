import { buildApp } from "./app.ts";
import { loadDotEnv, parseEnv } from "./env.ts";

loadDotEnv();
const env = parseEnv(process.env);
const { app, service, xapi } = await buildApp({ env });
xapi.restore();
service.startSweeper();
await app.listen({ port: env.port, host: process.env.API_HOST ?? "127.0.0.1" });
app.log.info(
  { provider: env.provider, model: env.gemini?.model, grader: env.grader ? env.grader.model : "deterministic", tutor: env.tutorPublicUrl, hosts: env.hosts.map((h) => h.id) },
  env.provider === "gemini" ? "AI provider: Gemini Live" : "AI provider: DEMO engine (set GEMINI_API_KEY for real-time Gemini voice)",
);
if (env.provider === "gemini" && !env.geminiDataProtected) {
  app.log.warn(
    "gdpr.gemini_free_tier — Gemini free tier: Google may use learner prompts/audio/video to improve its products (human review possible). " +
      "Do not use with real learners or EEA/UK/CH users. Use a billed Cloud project (then set GEMINI_PAID_TIER=true) or GEMINI_BACKEND=vertex. See docs/CLAIMS_VERIFICATION.md",
  );
}
