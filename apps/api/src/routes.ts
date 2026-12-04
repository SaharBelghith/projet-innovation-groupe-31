import { readFileSync } from "node:fs";
import path from "node:path";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z, ZodError } from "zod";
import { CreateSessionRequestSchema } from "@tutor/shared";
import { authenticateHost, RateLimiter } from "./security.ts";
import type { SessionService } from "./sessions/service.ts";
import { toPublicView } from "./sessions/public-view.ts";
import type { XapiDispatcher } from "./xapi/dispatcher.ts";

const fail = (reply: FastifyReply, status: number, code: string, message: string, details?: unknown) =>
  reply.code(status).send({ error: { code, message, ...(details ? { details } : {}) } });

/** Zod issues → safe details (paths + messages only, never the submitted values). */
const issues = (e: ZodError) => e.issues.slice(0, 50).map((i) => ({ path: i.path.join("."), message: i.message }));

const bearer = (h: string | undefined) => /^Bearer\s+(\S+)$/.exec(h ?? "")?.[1];

export function registerRoutes(app: FastifyInstance, service: SessionService, xapi: XapiDispatcher) {
  const env = service.env;
  const hostLimiter = new RateLimiter(60, 60_000);
  const launchLimiter = new RateLimiter(30, 60_000);
  const openapiPath = path.resolve(import.meta.dirname, "../../../docs/openapi.yaml");

  const health = async () => ({ ok: true, provider: env.provider, grader: env.grader ? "llm+deterministic" : "deterministic" });
  app.get("/healthz", health);
  app.get("/api/v1/healthz", health);
  app.get("/api/v1/openapi.yaml", async (_req, reply) => reply.type("application/yaml").send(readFileSync(openapiPath, "utf8")));

  // ── Host (server-to-server) ────────────────────────────────────────────────
  app.post("/api/v1/sessions", async (req, reply) => {
    const host = authenticateHost(req.headers.authorization, env.hosts);
    if (!host) return fail(reply, 401, "unauthorized", "Valid host credentials are required.");
    if (!hostLimiter.allow(host.id)) return fail(reply, 429, "rate_limited", "Too many requests.");
    const parsed = CreateSessionRequestSchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 422, "invalid_payload", "Configuration or content JSON is invalid.", issues(parsed.error));
    const cb = new URL(parsed.data.config.callback.url);
    if (!host.allowedCallbackOrigins.some((o) => new URL(o).origin === cb.origin)) {
      return fail(reply, 422, "callback_not_allowed", "config.callback.url origin is not registered for this host.");
    }
    const { session, launchToken } = service.create(host, parsed.data);
    // Token travels in the URL fragment: never sent to servers, proxies or Referer headers.
    return reply.code(201).send({
      sessionId: session.id,
      launchUrl: `${env.tutorPublicUrl}/#launch=${launchToken}`,
      launchExpiresAt: new Date(session.launchExpiresAt).toISOString(),
      expiresAt: new Date(session.expiresAt).toISOString(),
    });
  });

  app.post<{ Params: { id: string } }>("/api/v1/sessions/:id/end", async (req, reply) => {
    const host = authenticateHost(req.headers.authorization, env.hosts);
    if (!host) return fail(reply, 401, "unauthorized", "Valid host credentials are required.");
    const s = service.store.get(req.params.id);
    if (!s || s.host.id !== host.id) return fail(reply, 404, "not_found", "Session not found.");
    service.end(s, "host_ended");
    return reply.code(204).send();
  });

  // Pending (undelivered) xAPI statements for the calling host — ids/verbs/attempts only.
  app.get("/api/v1/xapi/outbox", async (req, reply) => {
    const host = authenticateHost(req.headers.authorization, env.hosts);
    if (!host) return fail(reply, 401, "unauthorized", "Valid host credentials are required.");
    return { pending: xapi.pending(host.id), deadLetters: xapi.deadLetters.length, delivered: xapi.delivered };
  });

  // ── Tutor iframe (browser) ────────────────────────────────────────────────
  app.post("/api/v1/launch", async (req, reply) => {
    if (!launchLimiter.allow(req.ip)) return fail(reply, 429, "rate_limited", "Too many requests.");
    const body = z.object({ launchToken: z.string().min(20).max(200) }).safeParse(req.body);
    if (!body.success) return fail(reply, 400, "bad_request", "launchToken is required.");
    const r = service.launch(body.data.launchToken);
    if (!r.ok) {
      return r.code === "expired"
        ? fail(reply, 410, "launch_expired", "This tutor link has expired. Please relaunch the tutor from your course.")
        : fail(reply, 404, "launch_invalid", "This tutor link is invalid or has already been used.");
    }
    return { accessToken: r.accessToken, session: toPublicView(r.session, env) };
  });

  app.get("/api/v1/session", async (req, reply) => {
    const s = service.store.byAccessToken(bearer(req.headers.authorization));
    if (!s) return fail(reply, 401, "unauthorized", "Session is invalid or has expired.");
    return { session: toPublicView(s, env), progress: service.store.progress(s) };
  });

  app.post("/api/v1/session/end", async (req, reply) => {
    const s = service.store.byAccessToken(bearer(req.headers.authorization));
    if (!s) return fail(reply, 401, "unauthorized", "Session is invalid or has expired.");
    service.end(s, "learner_ended");
    return reply.code(204).send();
  });
}
