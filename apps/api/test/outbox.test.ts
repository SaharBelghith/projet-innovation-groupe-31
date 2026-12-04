import { mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import Fastify from "fastify";
import { CreateSessionRequestSchema } from "@tutor/shared";
import { XapiDispatcher } from "../src/xapi/dispatcher.ts";
import { buildStatement } from "../src/xapi/statements.ts";
import { SessionStore } from "../src/sessions/store.ts";
import { verifySignature } from "../src/security.ts";
import { sessionBody, testEnv, WEBHOOK_SECRET } from "./helpers.ts";

const log = Fastify({ logger: false }).log;
const resolveSecret = (id: string) => (id === "demo-lms" ? WEBHOOK_SECRET : undefined);

function statements() {
  const s = new SessionStore().create(testEnv().hosts[0], CreateSessionRequestSchema.parse(sessionBody())).session;
  return [buildStatement(s, { verb: "launched", eventKey: "launched" }), buildStatement(s, { verb: "completed", eventKey: "completed", result: { completion: true } })];
}

describe("durable xAPI outbox", () => {
  it("keeps undelivered statements across a restart and delivers them afterwards", async () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), "outbox-")), "outbox.json");
    const target = { url: "http://localhost:3000/lms-api/xapi/statements", hostId: "demo-lms" };

    // Process 1: the LMS callback is down → statements stay pending on disk.
    const down = (async () => new Response("down", { status: 503 })) as unknown as typeof fetch;
    const d1 = new XapiDispatcher(log, { fetchImpl: down, backoffMs: [60_000], outboxFile: file, resolveSecret });
    for (const st of statements()) d1.enqueue(st, target);
    await new Promise((r) => setTimeout(r, 50));
    d1.stop(); // simulated crash/restart
    const onDisk = JSON.parse(readFileSync(file, "utf8"));
    expect(onDisk).toHaveLength(2);
    expect(JSON.stringify(onDisk)).not.toContain(WEBHOOK_SECRET); // secrets are never persisted

    // Process 2: callback is back → restored statements are delivered, signed, and removed.
    const received: { body: string; sig: string }[] = [];
    const up = (async (_u: string, init: RequestInit) => {
      received.push({ body: String(init.body), sig: (init.headers as Record<string, string>)["x-tutor-signature"] });
      return new Response("[]", { status: 200 });
    }) as unknown as typeof fetch;
    const d2 = new XapiDispatcher(log, { fetchImpl: up, backoffMs: [5], outboxFile: file, resolveSecret });
    expect(d2.restore()).toBe(2);
    // Force immediate retry instead of waiting for the persisted 60 s backoff.
    for (const p of d2.pending()) expect(p.attempt).toBe(1);
    (d2 as any).outbox.forEach((r: any) => (d2 as any).schedule(r, 0));
    await d2.drain();
    expect(received.map((r) => JSON.parse(r.body).verb.display["en-US"]).sort()).toEqual(["completed", "launched"]);
    for (const r of received) expect(verifySignature(WEBHOOK_SECRET, r.body, r.sig)).toBe(true);
    expect(d2.pending()).toHaveLength(0);
    expect(JSON.parse(readFileSync(file, "utf8"))).toHaveLength(0);
  });

  it("does not deliver to an unknown host (secret unresolvable) and does not retry 4xx", async () => {
    const calls: number[] = [];
    const f = (async () => {
      calls.push(1);
      return new Response("bad", { status: 400 });
    }) as unknown as typeof fetch;
    const d = new XapiDispatcher(log, { fetchImpl: f, backoffMs: [5, 5], resolveSecret });
    const [a, b] = statements();
    d.enqueue(a, { url: "http://x.test/cb", hostId: "unknown" });
    d.enqueue(b, { url: "http://x.test/cb", hostId: "demo-lms" });
    await d.drain();
    expect(calls).toHaveLength(1);
    expect(d.deadLetters.map((x) => x.reason).sort()).toEqual(["HTTP 400", "unknown_host"]);
  });
});
