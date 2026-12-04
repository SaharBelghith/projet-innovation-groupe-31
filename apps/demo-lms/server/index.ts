/**
 * Demo LMS backend = reference "host platform" integration.
 * - Holds the tutor API key (never sent to the browser).
 * - Builds config + content JSON (with hidden solutions) server-side and requests a session.
 * - Receives signed xAPI statements server-to-server and exposes them to the LMS UI.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import Fastify from "fastify";
import { XapiStatementSchema, type XapiStatement } from "@tutor/shared";

try {
  process.loadEnvFile(path.resolve(import.meta.dirname, "../../../.env"));
} catch {
  /* optional */
}
const env = {
  port: Number(process.env.LMS_PORT ?? 3000),
  tutorApi: process.env.LMS_TUTOR_API_URL ?? "http://localhost:4000",
  apiKey: process.env.LMS_TUTOR_API_KEY ?? "",
  webhookSecret: process.env.LMS_WEBHOOK_SECRET ?? "",
  pseudonymSecret: process.env.LMS_PSEUDONYM_SECRET ?? "",
  callbackUrl: process.env.LMS_PUBLIC_CALLBACK_URL ?? "http://localhost:3000/lms-api/xapi/statements",
};
if (!env.apiKey || !env.webhookSecret || !env.pseudonymSecret) {
  console.error("Missing LMS_* secrets. Run `npm run setup` first.");
  process.exit(1);
}

const examples = path.resolve(import.meta.dirname, "../../../packages/shared/examples");
const load = (f: string) => JSON.parse(readFileSync(path.join(examples, f), "utf8"));
const courseContent = load("content.course.json");

/** The LMS knows its learner as "student-42"; the tutor only ever sees an HMAC pseudonym. */
const DEMO_LEARNER = { internalId: "student-42", displayName: "Alex" };
const pseudonym = (id: string) => "lrn_" + createHmac("sha256", env.pseudonymSecret).update(id).digest("base64url").slice(0, 24);

const statements: XapiStatement[] = [];
const statementIds = new Set<string>();

function verifySignature(body: string, header: string | undefined) {
  const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header ?? "");
  if (!m || Math.abs(Date.now() / 1000 - Number(m[1])) > 300) return false;
  const expected = createHmac("sha256", env.webhookSecret).update(`${m[1]}.${body}`).digest();
  const given = Buffer.from(m[2], "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

const app = Fastify({ logger: { level: "info" }, disableRequestLogging: true });
app.addContentTypeParser("application/json", { parseAs: "string" }, (req, body, done) => {
  (req as { rawBody?: string }).rawBody = body as string;
  try {
    done(null, body ? JSON.parse(body as string) : {});
  } catch (e) {
    done(e as Error);
  }
});

// Public course view for the LMS UI — hidden solutions/rubrics/hints stripped.
app.get("/lms-api/course", async () => {
  const c = courseContent.course;
  return {
    learner: { displayName: DEMO_LEARNER.displayName },
    course: {
      id: load("config.course.json").activities.courseActivityId,
      title: c.title,
      description: c.description,
      objectives: c.objectives,
      modules: c.modules,
      exercises: c.exercises.map((e: { id: string; title: string; prompt: string; type: string }) => ({ id: e.id, title: e.title, prompt: e.prompt, type: e.type })),
      exerciseActivityIds: load("config.course.json").activities.exerciseActivityIds,
    },
  };
});

// Server-to-server session creation (host token stays here).
app.post<{ Body: { mode?: "course_tutor" | "platform_guide"; timezone?: string } }>("/lms-api/tutor-sessions", async (req, reply) => {
  const guide = req.body?.mode === "platform_guide";
  // Learner's time zone (from the browser) → daily streaks/challenges follow their local calendar.
  const tz = typeof req.body?.timezone === "string" && /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){0,2}$|^UTC$/.test(req.body.timezone) ? req.body.timezone : undefined;
  const config = load(guide ? "config.guide.json" : "config.course.json");
  config.callback.url = env.callbackUrl;
  const content = load(guide ? "content.guide.json" : "content.course.json");
  try {
    const res = await fetch(`${env.tutorApi}/api/v1/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${env.apiKey}` },
      body: JSON.stringify({ learnerId: pseudonym(DEMO_LEARNER.internalId), ...(tz ? { learnerTimezone: tz } : {}), config, content }),
      signal: AbortSignal.timeout(8000),
    });
    const body = await res.json();
    if (!res.ok) {
      req.log.warn({ status: res.status, code: body?.error?.code }, "tutor session request rejected");
      return reply.code(502).send({ error: body?.error?.message ?? "Tutor service rejected the request." });
    }
    return { sessionId: body.sessionId, launchUrl: body.launchUrl, expiresAt: body.expiresAt };
  } catch {
    return reply.code(502).send({ error: "Tutor service is unreachable." });
  }
});

app.post<{ Params: { id: string } }>("/lms-api/tutor-sessions/:id/end", async (req, reply) => {
  if (!/^[0-9a-f-]{36}$/.test(req.params.id)) return reply.code(400).send();
  await fetch(`${env.tutorApi}/api/v1/sessions/${req.params.id}/end`, { method: "POST", headers: { authorization: `Bearer ${env.apiKey}` } }).catch(() => {});
  return reply.code(204).send();
});

// Learning Journey: server-to-server read of the learner's progression (host key stays on this server).
app.get("/lms-api/progression", async (_req, reply) => {
  try {
    const res = await fetch(`${env.tutorApi}/api/v1/learners/${pseudonym(DEMO_LEARNER.internalId)}/progression`, {
      headers: { authorization: `Bearer ${env.apiKey}` },
      signal: AbortSignal.timeout(5000),
    });
    if (res.status === 404) return { summary: null };
    if (!res.ok) return reply.code(502).send({ error: "Progression unavailable." });
    return { summary: await res.json() };
  } catch {
    return reply.code(502).send({ error: "Tutor service is unreachable." });
  }
});
app.post<{ Body: { ids?: unknown } }>("/lms-api/progression/ack", async (req, reply) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter((n): n is number => Number.isInteger(n) && n > 0).slice(0, 100) : [];
  if (!ids.length) return reply.code(400).send();
  await fetch(`${env.tutorApi}/api/v1/learners/${pseudonym(DEMO_LEARNER.internalId)}/progression/achievements/ack`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${env.apiKey}` },
    body: JSON.stringify({ ids }),
  }).catch(() => {});
  return reply.code(204).send();
});

// xAPI callback endpoint (receives statements from the tutor backend only — HMAC verified).
app.post("/lms-api/xapi/statements", async (req, reply) => {
  const raw = (req as { rawBody?: string }).rawBody ?? "";
  if (!verifySignature(raw, req.headers["x-tutor-signature"] as string | undefined)) return reply.code(401).send({ error: "bad signature" });
  const list = Array.isArray(req.body) ? req.body : [req.body];
  const parsed = list.map((s) => XapiStatementSchema.safeParse(s));
  if (parsed.some((p) => !p.success)) return reply.code(400).send({ error: "invalid xAPI statement" });
  const ids: string[] = [];
  for (const p of parsed) {
    const s = p.data!;
    ids.push(s.id);
    if (statementIds.has(s.id)) continue; // idempotent: duplicates ignored
    statementIds.add(s.id);
    statements.unshift(s);
    if (statements.length > 500) statements.pop();
    req.log.info({ id: s.id, verb: s.verb.display["en-US"] }, "xAPI statement received");
  }
  return reply.code(200).send(ids);
});

app.get("/lms-api/xapi/statements", async () => ({ statements }));
// Demo convenience only. Disabled in production so nobody (including the learner) can wipe recorded results.
const allowDemoReset = (process.env.LMS_ALLOW_DEMO_RESET ?? (process.env.NODE_ENV === "production" ? "false" : "true")) === "true";
app.delete("/lms-api/xapi/statements", async (_req, reply) => {
  if (!allowDemoReset) return reply.code(403).send({ error: "Demo reset is disabled." });
  statements.length = 0;
  statementIds.clear();
  return reply.code(204).send();
});

await app.listen({ port: env.port, host: process.env.LMS_HOST ?? "127.0.0.1" });
