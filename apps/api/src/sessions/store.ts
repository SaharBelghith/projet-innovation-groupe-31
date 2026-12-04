import { randomUUID } from "node:crypto";
import type { CreateSessionRequest, ExerciseProgress } from "@tutor/shared";
import type { HostConfig } from "../env.ts";
import { randomToken, sha256Hex } from "../security.ts";

export interface ExerciseState {
  attempts: number;
  hintsGiven: number;
  bestScaled: number;
  mastered: boolean;
}

/** Server-side session. Lives in memory only; deleted when ended/expired (no raw media is ever stored here). */
export interface Session {
  id: string;
  host: HostConfig;
  learnerId: string;
  config: CreateSessionRequest["config"];
  content: CreateSessionRequest["content"];
  createdAt: number;
  expiresAt: number;
  launchTokenHash: string;
  launchExpiresAt: number;
  launchedAt?: number;
  accessTokenHash?: string;
  ended: boolean;
  exercises: Map<string, ExerciseState>;
  activeExerciseId?: string;
  /** Gemini session-resumption handle (opaque, short-lived). */
  resumptionHandle?: string;
  /** Close hook of the currently attached live connection. */
  detachLive?: (reason: string) => void;
  /** Set when the real-time video avatar failed for this session (the labelled fallback is used from then on). */
  avatarUnavailable?: string;
  /** Number of live connections opened so far (>0 → a reconnect resumes the conversation). */
  liveCount: number;
  /** Ends the session if the learner does not reconnect in time. */
  abandonTimer?: NodeJS.Timeout;
}

export type ConsumeResult =
  | { ok: true; session: Session; accessToken: string }
  | { ok: false; code: "invalid_or_used" | "expired" };

export class SessionStore {
  private sessions = new Map<string, Session>();
  private byLaunchHash = new Map<string, string>();
  private byAccessHash = new Map<string, string>();

  constructor(private now: () => number = Date.now) {}

  create(host: HostConfig, req: CreateSessionRequest): { session: Session; launchToken: string } {
    const launchToken = randomToken();
    const t = this.now();
    const s: Session = {
      id: randomUUID(),
      host,
      learnerId: req.learnerId,
      config: req.config,
      content: req.content,
      createdAt: t,
      expiresAt: t + req.config.session.maxDurationMinutes * 60_000,
      launchTokenHash: sha256Hex(launchToken),
      launchExpiresAt: t + req.config.session.launchTtlSeconds * 1000,
      ended: false,
      liveCount: 0,
      exercises: new Map(
        req.content.kind === "course"
          ? req.content.course.exercises.map((e) => [e.id, { attempts: 0, hintsGiven: 0, bestScaled: 0, mastered: false }])
          : [],
      ),
      activeExerciseId: req.content.kind === "course" ? req.content.course.exercises[0]?.id : undefined,
    };
    this.sessions.set(s.id, s);
    this.byLaunchHash.set(s.launchTokenHash, s.id);
    return { session: s, launchToken };
  }

  /** Atomically consumes a launch token: single use, time-limited, bound to one session. */
  consumeLaunch(launchToken: string): ConsumeResult {
    const hash = sha256Hex(launchToken);
    const id = this.byLaunchHash.get(hash);
    this.byLaunchHash.delete(hash); // single use — removed before any other check
    const s = id ? this.sessions.get(id) : undefined;
    if (!s || s.ended || s.launchedAt) return { ok: false, code: "invalid_or_used" };
    if (this.now() > s.launchExpiresAt) {
      this.sessions.delete(s.id);
      return { ok: false, code: "expired" };
    }
    const accessToken = randomToken();
    s.launchedAt = this.now();
    s.accessTokenHash = sha256Hex(accessToken);
    this.byAccessHash.set(s.accessTokenHash, s.id);
    return { ok: true, session: s, accessToken };
  }

  byAccessToken(token: string | undefined): Session | undefined {
    if (!token) return undefined;
    const id = this.byAccessHash.get(sha256Hex(token));
    const s = id ? this.sessions.get(id) : undefined;
    if (!s || s.ended || this.now() > s.expiresAt) return undefined;
    return s;
  }

  get(id: string) {
    return this.sessions.get(id);
  }

  /** Removes all traces of the session (content, solutions, tokens). */
  delete(s: Session) {
    s.ended = true;
    this.sessions.delete(s.id);
    this.byLaunchHash.delete(s.launchTokenHash);
    if (s.accessTokenHash) this.byAccessHash.delete(s.accessTokenHash);
  }

  /** Returns sessions due for cleanup: unlaunched with expired link, or past max duration. */
  due(): Session[] {
    const t = this.now();
    return [...this.sessions.values()].filter((s) => (!s.launchedAt && t > s.launchExpiresAt) || t > s.expiresAt);
  }

  progress(s: Session): ExerciseProgress[] {
    return [...s.exercises.entries()].map(([id, e]) => ({
      id,
      status: e.mastered ? "mastered" : e.attempts > 0 || e.hintsGiven > 0 ? "in_progress" : "not_started",
      attempts: e.attempts,
      hintsUsed: e.hintsGiven,
    }));
  }

  all(): Session[] {
    return [...this.sessions.values()];
  }

  get size() {
    return this.sessions.size;
  }
}
