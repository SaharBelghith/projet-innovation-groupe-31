import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { FastifyBaseLogger } from "fastify";
import { XAPI_VERSION, XapiStatementSchema, type XapiStatement } from "@tutor/shared";
import { signBody } from "../security.ts";

/** Where to deliver. The signing secret is NOT stored here — it is resolved from the host registry at send time. */
export interface DeliveryTarget {
  url: string;
  hostId: string;
}

interface OutboxRecord extends DeliveryTarget {
  statement: XapiStatement;
  attempt: number;
  nextAttemptAt: number;
}

export interface DispatcherOptions {
  fetchImpl?: typeof fetch;
  /** Delays before retry n (ms). Length = max retries. */
  backoffMs?: number[];
  timeoutMs?: number;
  /** JSON file used as a durable outbox ("" or undefined = memory only). */
  outboxFile?: string;
  resolveSecret?: (hostId: string) => string | undefined;
}

/**
 * Reliable server-to-server xAPI delivery: validation, HMAC signature, timeout,
 * exponential-backoff retries, idempotent statement ids, de-duplication, and a durable
 * file outbox so pending statements survive restarts. Delivered statements are removed
 * from the outbox (only their ids are kept in memory for de-duplication).
 */
export class XapiDispatcher {
  private seen = new Set<string>();
  private outbox = new Map<string, OutboxRecord>();
  private timers = new Map<string, NodeJS.Timeout>();
  private inflight = new Set<Promise<void>>();
  readonly deadLetters: { id: string; verb: string; reason: string; at: string }[] = [];
  delivered = 0;
  private fetchImpl: typeof fetch;
  private backoff: number[];
  private timeoutMs: number;
  private file?: string;
  private resolveSecret: (hostId: string) => string | undefined;

  constructor(private log: FastifyBaseLogger, opts: DispatcherOptions = {}) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.backoff = opts.backoffMs ?? [1000, 5000, 30_000, 120_000, 600_000, 1_800_000]; // ≈ 42 min total
    this.timeoutMs = opts.timeoutMs ?? 5000;
    this.file = opts.outboxFile || undefined;
    this.resolveSecret = opts.resolveSecret ?? (() => undefined);
  }

  /** Reloads pending statements from the durable outbox (call once at startup). */
  restore(): number {
    if (!this.file) return 0;
    let records: OutboxRecord[] = [];
    try {
      records = JSON.parse(readFileSync(this.file, "utf8"));
    } catch {
      return 0; // no outbox yet
    }
    for (const r of records) {
      if (!XapiStatementSchema.safeParse(r.statement).success) continue;
      this.seen.add(r.statement.id);
      this.outbox.set(r.statement.id, r);
      this.schedule(r, Math.max(0, r.nextAttemptAt - Date.now()));
    }
    if (records.length) this.log.info({ pending: this.outbox.size }, "xapi.outbox_restored");
    return this.outbox.size;
  }

  /** Returns false if the statement was a duplicate. */
  enqueue(statement: XapiStatement, target: DeliveryTarget): boolean {
    XapiStatementSchema.parse(statement);
    if (this.seen.has(statement.id)) return false;
    this.seen.add(statement.id);
    if (this.seen.size > 50_000) this.seen.delete(this.seen.values().next().value!);
    const rec: OutboxRecord = { ...target, statement, attempt: 0, nextAttemptAt: Date.now() };
    this.outbox.set(statement.id, rec);
    this.persist();
    this.schedule(rec, 0);
    return true;
  }

  /** Pending (not yet delivered) statements, optionally for one host. */
  pending(hostId?: string) {
    return [...this.outbox.values()]
      .filter((r) => !hostId || r.hostId === hostId)
      .map((r) => ({ id: r.statement.id, verb: r.statement.verb.display["en-US"], attempt: r.attempt, nextAttemptAt: new Date(r.nextAttemptAt).toISOString(), url: r.url }));
  }

  /** Resolves when nothing is in flight or scheduled. Used by tests. */
  async drain() {
    while (this.inflight.size || this.timers.size) {
      if (this.inflight.size) await Promise.allSettled([...this.inflight]);
      else await new Promise((r) => setTimeout(r, 5));
    }
  }

  /** Stops timers without dropping the outbox (pending records stay on disk). */
  stop() {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }

  private schedule(rec: OutboxRecord, delay: number) {
    const id = rec.statement.id;
    clearTimeout(this.timers.get(id));
    const t = setTimeout(() => {
      this.timers.delete(id);
      const p = this.attempt(rec);
      this.inflight.add(p);
      p.finally(() => this.inflight.delete(p));
    }, delay);
    t.unref?.();
    this.timers.set(id, t);
  }

  private persist() {
    if (!this.file) return;
    try {
      mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify([...this.outbox.values()]), { mode: 0o600 });
      renameSync(tmp, this.file);
    } catch (err) {
      this.log.error({ err: (err as Error).message }, "xapi.outbox_persist_failed");
    }
  }

  private async attempt(rec: OutboxRecord): Promise<void> {
    const body = JSON.stringify(rec.statement);
    const verb = rec.statement.verb.display["en-US"];
    const id = rec.statement.id;
    const secret = this.resolveSecret(rec.hostId);
    let outcome: "ok" | "retry" | "fatal";
    let reason = "";
    if (!secret) {
      outcome = "fatal";
      reason = "unknown_host";
    } else {
      try {
        const res = await this.fetchImpl(rec.url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-experience-api-version": XAPI_VERSION,
            "x-tutor-signature": signBody(secret, body),
          },
          body,
          signal: AbortSignal.timeout(this.timeoutMs),
          redirect: "error",
        });
        reason = `HTTP ${res.status}`;
        if (res.ok || res.status === 409) outcome = "ok"; // 409 = receiver already has this id
        else if (res.status === 408 || res.status === 429 || res.status >= 500) outcome = "retry";
        else outcome = "fatal";
      } catch (err) {
        outcome = "retry";
        reason = (err as Error).name;
      }
    }
    if (outcome === "ok") {
      this.delivered++;
      this.outbox.delete(id);
      this.persist();
      this.log.info({ statementId: id, verb, attempt: rec.attempt + 1 }, "xapi.delivered");
      return;
    }
    if (outcome === "retry" && rec.attempt < this.backoff.length) {
      const delay = this.backoff[rec.attempt];
      rec.attempt++;
      rec.nextAttemptAt = Date.now() + delay;
      this.persist();
      this.log.warn({ statementId: id, verb, attempt: rec.attempt, reason, retryInMs: delay }, "xapi.retry");
      this.schedule(rec, delay);
      return;
    }
    this.outbox.delete(id);
    this.persist();
    this.log.error({ statementId: id, verb, reason }, "xapi.delivery_failed");
    this.deadLetters.push({ id, verb, reason, at: new Date().toISOString() });
    if (this.deadLetters.length > 100) this.deadLetters.shift();
  }
}
