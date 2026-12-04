import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { LearnerIdSchema } from "@tutor/shared";
import { authenticateHost, RateLimiter } from "../security.ts";
import type { SessionService } from "../sessions/service.ts";
import { learnerKeyOf, type ProgressionService } from "./engine.ts";
import { LEVELS } from "./levels.ts";

const fail = (reply: FastifyReply, status: number, code: string, message: string) => reply.code(status).send({ error: { code, message } });
const bearer = (h: string | undefined) => /^Bearer\s+(\S+)$/.exec(h ?? "")?.[1];

const ChallengeQuery = z.object({
  period: z.enum(["daily", "weekly"]).optional(),
  status: z.enum(["active", "completed", "expired", "all"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
const HistoryQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(20), before: z.coerce.number().int().positive().optional() });
const CalendarQuery = z.object({ days: z.coerce.number().int().min(1).max(366).default(30) });
const AckBody = z.object({ ids: z.array(z.number().int().positive()).min(1).max(100) }).strict();

/**
 * Read-only progression API (+ celebration acknowledgement). There is deliberately NO endpoint that
 * accepts XP, progress, completions or streak days: all of it derives from server-generated events.
 *
 * Two authenticated scopes, same resources:
 *   learner  /api/v1/session/progression/…            Bearer <session access token>  → own data only
 *   host     /api/v1/learners/:learnerId/progression/… Bearer <host API key>          → that host's learners only
 */
export function registerProgressionRoutes(app: FastifyInstance, service: SessionService, progression: ProgressionService) {
  const env = service.env;
  const limiter = new RateLimiter(240, 60_000);

  type Resolver = (req: FastifyRequest, reply: FastifyReply) => string | undefined;
  const learnerScope: Resolver = (req, reply) => {
    // Live session token, or the token of a session that ended a few minutes ago (read-only progression view).
    const who = service.learnerForToken(bearer(req.headers.authorization));
    if (!who) {
      fail(reply, 401, "unauthorized", "Session is invalid or has expired.");
      return;
    }
    if (!limiter.allow(`l:${who.hostId}:${who.learnerId}`)) {
      fail(reply, 429, "rate_limited", "Too many requests.");
      return;
    }
    return learnerKeyOf(who.hostId, who.learnerId);
  };
  const hostScope: Resolver = (req, reply) => {
    const host = authenticateHost(req.headers.authorization, env.hosts);
    if (!host) {
      fail(reply, 401, "unauthorized", "Valid host credentials are required.");
      return;
    }
    if (!limiter.allow(`h:${host.id}`)) {
      fail(reply, 429, "rate_limited", "Too many requests.");
      return;
    }
    const id = LearnerIdSchema.safeParse((req.params as { learnerId?: string }).learnerId);
    if (!id.success) {
      fail(reply, 400, "bad_request", "Invalid learnerId.");
      return;
    }
    return learnerKeyOf(host.id, id.data); // a host can only ever address its own learners
  };

  const mount = (prefix: string, resolve: Resolver) => {
    const withKey =
      <T>(fn: (key: string, req: FastifyRequest) => T | undefined) =>
      async (req: FastifyRequest, reply: FastifyReply) => {
        const key = resolve(req, reply);
        if (!key) return reply;
        const out = fn(key, req);
        if (out === undefined) return fail(reply, 404, "not_found", "No learning progress recorded for this learner yet.");
        return out;
      };
    const parse = <S extends z.ZodType>(schema: S, v: unknown, reply: FastifyReply): z.infer<S> | undefined => {
      const r = schema.safeParse(v);
      if (!r.success) {
        fail(reply, 400, "bad_request", "Invalid query parameters.");
        return;
      }
      return r.data;
    };

    app.get(prefix, withKey((key) => progression.summary(key)));
    app.get(`${prefix}/levels`, withKey((key) => (progression.learner(key) ? { levels: LEVELS } : undefined)));
    app.get(
      `${prefix}/xp`,
      withKey((key, req) => {
        if (!progression.learner(key)) return undefined;
        const q = HistoryQuery.safeParse(req.query);
        return q.success ? progression.xpHistory(key, q.data.limit, q.data.before) : progression.xpHistory(key);
      }),
    );
    app.get(
      `${prefix}/streak`,
      withKey((key) => {
        const s = progression.summary(key);
        return s && { streak: s.streak, week: s.week, timezone: s.timezone, today: s.today };
      }),
    );
    app.get(`${prefix}/calendar`, async (req, reply) => {
      const q = parse(CalendarQuery, req.query, reply);
      if (!q) return reply;
      return withKey((key) => progression.calendar(key, q.days))(req, reply);
    });
    app.get(`${prefix}/challenges`, async (req, reply) => {
      const q = parse(ChallengeQuery, req.query, reply);
      if (!q) return reply;
      return withKey((key) => {
        const list = progression.challenges(key, { period: q.period, status: q.status ?? "active", limit: q.limit });
        return list && { challenges: list };
      })(req, reply);
    });
    app.get(`${prefix}/challenges/completed`, withKey((key) => {
      const list = progression.challenges(key, { status: "completed" });
      return list && { challenges: list };
    }));
    app.get(`${prefix}/export`, withKey((key) => progression.exportLearner(key)));
    app.get(`${prefix}/achievements`, withKey((key) => (progression.learner(key) ? { achievements: progression.achievements(key, 50) } : undefined)));
    app.post(`${prefix}/achievements/ack`, async (req, reply) => {
      const body = AckBody.safeParse(req.body);
      if (!body.success) return fail(reply, 400, "bad_request", "ids must be a list of achievement ids.");
      return withKey((key) => (progression.learner(key) ? { acknowledged: progression.ackAchievements(key, body.data.ids) } : undefined))(req, reply);
    });
  };

  mount("/api/v1/session/progression", learnerScope);
  mount("/api/v1/learners/:learnerId/progression", hostScope);

  // GDPR right to erasure — host only (the host platform handles data-subject requests for its learners).
  app.delete("/api/v1/learners/:learnerId/progression", async (req, reply) => {
    const key = hostScope(req, reply);
    if (!key) return reply;
    if (!progression.eraseLearner(key)) return fail(reply, 404, "not_found", "No learning progress recorded for this learner.");
    req.log.info({ host: key.slice(0, key.indexOf(":")) }, "progression.learner_erased");
    return reply.code(204).send();
  });
}
