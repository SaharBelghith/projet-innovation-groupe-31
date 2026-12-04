import type { FastifyBaseLogger } from "fastify";
import type { CreateSessionRequest } from "@tutor/shared";
import type { AppEnv, HostConfig } from "../env.ts";
import { buildStatement, isoDuration, type StatementInput } from "../xapi/statements.ts";
import type { XapiDispatcher } from "../xapi/dispatcher.ts";
import type { ProgressionEvent } from "@tutor/shared";
import type { ProgressionService } from "../progression/engine.ts";
import { SessionStore, type Session } from "./store.ts";
import { sha256Hex } from "../security.ts";

/**
 * Session lifecycle + xAPI event rules:
 *  - launched : once, when the single-use launch link is redeemed by the tutor iframe.
 *  - answered : every server-side evaluation of a learner answer (evaluate_answer tool).
 *  - mastered : once per exercise, the first time an evaluation reaches the mastery threshold.
 *  - completed: once, when a launched session ends (learner/host ends it, or it expires / is abandoned).
 */
export class SessionService {
  readonly store: SessionStore;
  private progressListeners = new Map<string, (s: Session) => void>();
  private progressionListeners = new Map<string, (events: ProgressionEvent[]) => void>();
  private sweepTimer?: NodeJS.Timeout;
  /** accessTokenHash → learner identity, kept briefly after a session ends for the read-only progression view. */
  private endedAccess = new Map<string, { hostId: string; learnerId: string; until: number }>();
  static readonly POST_SESSION_PROGRESSION_MS = 10 * 60_000;

  constructor(
    readonly env: AppEnv,
    private xapi: XapiDispatcher,
    private log: FastifyBaseLogger,
    now: () => number = Date.now,
    readonly progression?: ProgressionService,
  ) {
    this.store = new SessionStore(now);
  }

  startSweeper(intervalMs = 15_000) {
    this.sweepTimer = setInterval(() => this.sweep(), intervalMs);
    this.sweepTimer.unref();
  }
  stopSweeper() {
    clearInterval(this.sweepTimer);
  }

  /** Learner identity for an access token of a live session, or of one that ended < 10 min ago (progression only). */
  learnerForToken(token: string | undefined): { hostId: string; learnerId: string; sessionId?: string } | undefined {
    const s = this.store.byAccessToken(token);
    if (s) return { hostId: s.host.id, learnerId: s.learnerId, sessionId: s.id };
    if (!token) return undefined;
    const e = this.endedAccess.get(sha256Hex(token));
    if (!e || Date.now() > e.until) return undefined;
    return e;
  }

  sweep() {
    const t = Date.now();
    for (const [h, e] of this.endedAccess) if (t > e.until) this.endedAccess.delete(h);
    for (const s of this.store.due()) this.end(s, s.launchedAt ? "expired" : "launch_link_expired");
  }

  create(host: HostConfig, req: CreateSessionRequest) {
    const r = this.store.create(host, req);
    try {
      this.progression?.registerSession(r.session, req);
    } catch (err) {
      this.log.error({ sessionId: r.session.id, err: (err as Error).message }, "progression.register_failed");
    }
    this.log.info({ sessionId: r.session.id, host: host.id, mode: req.config.mode }, "session.created");
    return r;
  }

  launch(token: string) {
    const r = this.store.consumeLaunch(token);
    if (r.ok) {
      this.emit(r.session, { verb: "launched", eventKey: "launched" });
      this.log.info({ sessionId: r.session.id }, "session.launched");
    }
    return r;
  }

  emit(s: Session, input: StatementInput) {
    try {
      const statement = buildStatement(s, input);
      this.xapi.enqueue(statement, { url: s.config.callback.url, hostId: s.host.id });
      // Gamification consumes the same server-generated event (xAPI semantics unchanged).
      const events = this.progression?.onStatement(s, input, statement.id, Date.parse(statement.timestamp)) ?? [];
      this.progressionListeners.get(s.id)?.(events);
    } catch (err) {
      this.log.error({ sessionId: s.id, verb: input.verb, err: (err as Error).message }, "xapi.build_failed");
    }
  }

  onProgress(s: Session, fn: ((s: Session) => void) | undefined) {
    if (fn) this.progressListeners.set(s.id, fn);
    else this.progressListeners.delete(s.id);
  }
  /** Live listener for progression changes (called after every applied event, even with no new rewards). */
  onProgression(s: Session, fn: ((events: ProgressionEvent[]) => void) | undefined) {
    if (fn) this.progressionListeners.set(s.id, fn);
    else this.progressionListeners.delete(s.id);
  }
  notifyProgress(s: Session) {
    this.progressListeners.get(s.id)?.(s);
  }

  /** Ends a session: emits `completed` if it was launched, closes the live link, purges all data. */
  end(s: Session, reason: string) {
    if (s.ended) return;
    s.ended = true;
    clearTimeout(s.abandonTimer);
    if (s.launchedAt) {
      const states = [...s.exercises.values()];
      const mastered = states.filter((e) => e.mastered).length;
      const total = states.length;
      this.emit(s, {
        verb: "completed",
        eventKey: "completed",
        result: {
          completion: true,
          ...(total ? { success: mastered === total, score: { scaled: Math.round((mastered / total) * 1000) / 1000, raw: mastered, min: 0, max: total } } : {}),
          duration: isoDuration(Date.now() - s.launchedAt),
        },
      });
    }
    s.detachLive?.(reason);
    if (s.accessTokenHash && s.content.kind === "course") {
      this.endedAccess.set(s.accessTokenHash, { hostId: s.host.id, learnerId: s.learnerId, until: Date.now() + SessionService.POST_SESSION_PROGRESSION_MS });
    }
    this.progressListeners.delete(s.id);
    this.progressionListeners.delete(s.id);
    this.store.delete(s);
    this.log.info({ sessionId: s.id, reason }, "session.ended");
  }
}
