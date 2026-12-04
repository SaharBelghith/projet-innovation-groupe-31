import Fastify from "fastify";
import websocket from "@fastify/websocket";
import type { AppEnv } from "./env.ts";
import { registerRoutes } from "./routes.ts";
import { SessionService } from "./sessions/service.ts";
import { registerLive, type ProviderFactory } from "./tutor/live.ts";
import { XapiDispatcher, type DispatcherOptions } from "./xapi/dispatcher.ts";
import { ProgressionDb } from "./progression/db.ts";
import { ProgressionService, type ProgressionHooks } from "./progression/engine.ts";
import { registerProgressionRoutes } from "./progression/routes.ts";

export interface BuildOptions {
  env: AppEnv;
  logger?: boolean;
  /** Tests: capture log output (verifies that no learner content, media or secret is ever logged). */
  logStream?: NodeJS.WritableStream;
  dispatcher?: DispatcherOptions;
  now?: () => number;
  providerFactory?: ProviderFactory;
  progressionHooks?: ProgressionHooks;
}

export async function buildApp(opts: BuildOptions) {
  const app = Fastify({
    bodyLimit: 512 * 1024,
    trustProxy: opts.env.trustProxy,
    logger:
      opts.logger === false
        ? false
        : { level: opts.env.logLevel, redact: ["req.headers.authorization", "req.headers.cookie"], ...(opts.logStream ? { stream: opts.logStream } : {}) },
  });
  const xapi = new XapiDispatcher(app.log, {
    outboxFile: opts.env.xapiOutboxFile,
    resolveSecret: (id) => opts.env.hosts.find((h) => h.id === id)?.webhookSecret,
    ...opts.dispatcher,
  });
  const progressionDb = new ProgressionDb(opts.env.progressionDbFile);
  const progression = new ProgressionService(progressionDb, app.log, opts.now, opts.progressionHooks);
  const service = new SessionService(opts.env, xapi, app.log, opts.now, progression);

  app.addHook("onSend", async (_req, reply) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "no-referrer");
    reply.header("cache-control", "no-store");
    reply.header("x-frame-options", "DENY");
  });

  await app.register(websocket, { options: { maxPayload: 2 * 1024 * 1024 } });
  registerRoutes(app, service, xapi);
  registerProgressionRoutes(app, service, progression);
  registerLive(app, service, opts.providerFactory);
  app.addHook("onClose", async () => {
    service.stopSweeper();
    for (const s of service.store.all()) service.end(s, "shutdown");
    xapi.stop(); // pending statements stay in the durable outbox and resume on next start
    progressionDb.close();
  });
  return { app, service, xapi, progression };
}
