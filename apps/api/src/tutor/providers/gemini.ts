import { Behavior, GoogleGenAI, Modality, type LiveConnectConfig, type LiveServerMessage, type Session as LiveSession } from "@google/genai";
import type { FastifyBaseLogger } from "fastify";
import type { AppEnv } from "../../env.ts";
import type { Session } from "../../sessions/store.ts";
import { buildSystemInstruction, kickoffPrompt } from "../policy.ts";
import { TOOL_DECLARATIONS, type TutorTools } from "../tools.ts";
import type { ProviderSink, TutorProvider } from "./types.ts";
import { fallbackAvatar, isAvatarSetupError, type AvatarProvider } from "../../avatar/providers.ts";

/** Close codes/reasons that indicate a configuration problem rather than a transient network issue. */
export function isConfigError(code?: number, reason?: string) {
  return (code === 1008 || code === 1007) && /api key|permission|not found|not supported|unauthor|forbidden/i.test(reason ?? "");
}

/** Watchdog timings (ms). Measured against gemini-3.8-live: turnComplete can lag generationComplete by several seconds. */
export const WATCHDOG = {
  /** Close the turn for the browser if turnComplete lags this long after generationComplete. */
  synthesizeTurnCompleteMs: 3000,
  /** Treat the server-side turn as stuck (later input gets ignored) → resume the session. */
  stuckTurnMs: 12_000,
  /** No model output this long after learner input → resume the session and resend the input. */
  noResponseMs: 12_000,
};

/**
 * Server-side relay to the Gemini Live API (official @google/genai SDK).
 * The API key, system instruction and tool results never reach the browser.
 * Audio/video frames are forwarded in memory and never persisted.
 *
 * Resilience: Gemini Live occasionally leaves a turn open (generationComplete without turnComplete)
 * and then ignores further input. A watchdog detects this and transparently resumes the session with
 * the session-resumption handle (verified to preserve conversation context), resending the last input.
 */
export class GeminiLiveProvider implements TutorProvider {
  readonly name = "gemini" as const;
  private ai: GoogleGenAI;
  private live?: LiveSession;
  private connId = 0;
  private closed = false;
  private reconnecting = false;
  private reconnects = 0;
  private suppressTurn = false;
  private turnClosed = true;
  private pendingInput?: { text: string; fromSpeech: boolean; retried: boolean };
  private timers: { synth?: NodeJS.Timeout; stuck?: NodeJS.Timeout; response?: NodeJS.Timeout } = {};

  constructor(
    private s: Session,
    private tools: TutorTools,
    private sink: ProviderSink,
    private gem: NonNullable<AppEnv["gemini"]>,
    private log: FastifyBaseLogger,
    private avatar?: AvatarProvider,
    ai?: GoogleGenAI,
  ) {
    // Developer API: API key. Vertex AI: Application Default Credentials (OAuth) — never exposed to the browser.
    this.ai =
      ai ?? (gem.backend === "vertex" ? new GoogleGenAI({ vertexai: true, project: gem.project, location: gem.location }) : new GoogleGenAI({ apiKey: gem.apiKey }));
  }

  /** Exposed for tests. */
  liveConfig() {
    return this.config();
  }

  private config(): LiveConnectConfig {
    const isCourse = this.s.config.mode === "course_tutor";
    const avatar = this.avatar?.liveConfig?.();
    return {
      responseModalities: avatar?.responseModalities ?? [Modality.AUDIO],
      systemInstruction: buildSystemInstruction(this.s),
      tools: isCourse ? [{ functionDeclarations: TOOL_DECLARATIONS.map((d) => ({ ...d, behavior: Behavior.BLOCKING })) }] : undefined,
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      sessionResumption: { handle: this.s.resumptionHandle },
      contextWindowCompression: { slidingWindow: {} },
      speechConfig: this.gem.voice ? { voiceConfig: { prebuiltVoiceConfig: { voiceName: this.gem.voice } } } : undefined,
      // Only set by GoogleAvatarProvider (Vertex AI + Gemini Enterprise access); see avatar/providers.ts.
      avatarConfig: avatar?.avatarConfig,
    };
  }

  async start(resumed: boolean) {
    await this.connect();
    if (!resumed || !this.s.resumptionHandle) this.sendText(kickoffPrompt(this.s));
  }

  private async connect() {
    const id = ++this.connId;
    this.live = await this.ai.live.connect({
      model: this.gem.model,
      config: this.config(),
      callbacks: {
        onmessage: (m) => id === this.connId && this.onMessage(m),
        onerror: (e) => this.log.warn({ sessionId: this.s.id, err: String((e as { message?: string }).message ?? e) }, "gemini.error"),
        onclose: (e) => id === this.connId && this.onClose(e as CloseEvent), // ignore closes of replaced connections
      },
    });
  }

  private clearTimer(k: keyof typeof this.timers) {
    clearTimeout(this.timers[k]);
    this.timers[k] = undefined;
  }

  private closeTurnForClient() {
    if (this.turnClosed) return;
    this.turnClosed = true;
    this.suppressTurn = false;
    this.sink.turnComplete();
  }

  private onMessage(m: LiveServerMessage) {
    // Content-free trace (message kinds + tool names only) — enable with LOG_LEVEL=debug.
    this.log.debug(
      {
        sessionId: this.s.id,
        kinds: Object.keys(m).filter((k) => (m as unknown as Record<string, unknown>)[k] !== undefined),
        sc: m.serverContent ? Object.keys(m.serverContent).filter((k) => k !== "modelTurn" || !!m.serverContent?.modelTurn) : undefined,
        tools: m.toolCall?.functionCalls?.map((f) => f.name),
      },
      "gemini.message",
    );
    const upd = m.sessionResumptionUpdate;
    if (upd?.resumable && upd.newHandle) this.s.resumptionHandle = upd.newHandle;
    if (m.goAway) void this.reconnect("go_away");

    const sc = m.serverContent;
    if (sc?.modelTurn || m.toolCall) {
      // The model is responding → input was received.
      this.clearTimer("response");
      this.pendingInput = undefined;
      this.turnClosed = false;
    }
    if (sc) {
      if (sc.interrupted) {
        this.suppressTurn = false;
        this.turnClosed = true;
        this.sink.interrupted();
      }
      for (const part of sc.modelTurn?.parts ?? []) {
        const d = part.inlineData;
        if (!d?.data || this.suppressTurn) continue;
        if (d.mimeType?.startsWith("audio/")) this.sink.audio(d.data);
        else if (d.mimeType && /^(image|video)\//.test(d.mimeType)) this.sink.avatarFrame(d.mimeType, d.data);
      }
      if (sc.inputTranscription?.text) {
        this.sink.transcript("learner", sc.inputTranscription.text, !!sc.inputTranscription.finished);
        // Learner is speaking: remember what they said, expect a reply.
        const prev = this.pendingInput?.fromSpeech ? this.pendingInput.text : "";
        this.pendingInput = { text: (prev + sc.inputTranscription.text).slice(-2000), fromSpeech: true, retried: false };
        if (this.pendingInput.text.trim().split(/\s+/).length >= 2) this.armResponseWatchdog(); // ignore isolated noise
      }
      if (sc.outputTranscription?.text && !this.suppressTurn)
        this.sink.transcript("tutor", sc.outputTranscription.text, !!sc.outputTranscription.finished);
      if (sc.generationComplete) {
        this.clearTimer("synth");
        this.clearTimer("stuck");
        this.timers.synth = setTimeout(() => this.closeTurnForClient(), WATCHDOG.synthesizeTurnCompleteMs);
        this.timers.stuck = setTimeout(() => void this.recover("stuck_turn"), WATCHDOG.stuckTurnMs);
      }
      if (sc.turnComplete) {
        this.clearTimer("synth");
        this.clearTimer("stuck");
        this.reconnects = 0; // healthy turn
        this.closeTurnForClient();
      }
    }

    const calls = m.toolCall?.functionCalls;
    if (calls?.length) {
      void Promise.all(
        calls.map(async (fc) => {
          const response = await this.tools.execute(fc.name ?? "", (fc.args ?? {}) as Record<string, unknown>);
          this.log.info({ sessionId: this.s.id, tool: fc.name, status: response.status ?? response.error }, "tutor.tool_call");
          return { id: fc.id, name: fc.name, response };
        }),
      )
        .then((functionResponses) => {
          this.live?.sendToolResponse({ functionResponses });
          this.armResponseWatchdog();
        })
        .catch((err) => this.log.error({ sessionId: this.s.id, err: (err as Error).message }, "tutor.tool_call_failed"));
    }
  }

  private armResponseWatchdog() {
    this.clearTimer("response");
    this.timers.response = setTimeout(() => void this.recover("no_response"), WATCHDOG.noResponseMs);
  }

  /** Resume the Live session (context preserved) and resend the learner's last input if it went unanswered. */
  private async recover(reason: "stuck_turn" | "no_response") {
    if (this.closed || this.reconnecting) return;
    this.clearTimer("stuck");
    this.clearTimer("response");
    const input = this.pendingInput;
    if (reason === "no_response" && input?.retried) return; // one retry per input
    this.log.warn({ sessionId: this.s.id, reason, resend: !!input }, "gemini.stall_recovery");
    this.closeTurnForClient();
    await this.reconnect(reason);
    if (input && !this.closed) {
      this.pendingInput = { ...input, retried: true };
      this.live?.sendRealtimeInput({ text: input.fromSpeech ? `(The learner said: "${input.text.trim()}")` : input.text });
      this.armResponseWatchdog();
    }
  }

  private onClose(e: CloseEvent) {
    if (this.closed || this.reconnecting) return;
    // Google rejected the avatar (no access / unsupported field): keep tutoring with voice + the labelled fallback.
    if (this.avatar?.liveConfig && isAvatarSetupError(e?.code, e?.reason)) {
      void this.downgradeAvatar(e?.reason ?? "");
      return;
    }
    // Configuration errors (revoked/invalid key, no access to the model) can't be fixed by retrying.
    if (isConfigError(e?.code, e?.reason)) {
      this.log.error(
        { sessionId: this.s.id, code: e?.code, reason: e?.reason?.slice(0, 200), model: this.gem.model },
        "gemini.auth_failed — check GEMINI_API_KEY / GEMINI_LIVE_MODEL in .env; the API reloads .env only on restart",
      );
      this.closed = true;
      this.sink.error("provider_unavailable", "The AI tutor is temporarily unavailable. Please try again later.", true);
      return;
    }
    this.log.warn({ sessionId: this.s.id, code: e?.code, reason: e?.reason }, "gemini.closed");
    void this.reconnect("closed");
  }

  private async downgradeAvatar(reason: string) {
    const msg = "Google Live Avatar is unavailable for this account, so the tutor continues with voice and the illustrated avatar.";
    this.log.warn({ sessionId: this.s.id, reason: reason.slice(0, 200) }, "avatar.google_unavailable_fallback");
    this.avatar = fallbackAvatar(this.s.config);
    this.s.avatarUnavailable = msg;
    this.sink.avatarUnavailable(msg);
    const input = this.pendingInput;
    await this.reconnect("avatar_fallback");
    if (input && !this.closed) {
      this.live?.sendRealtimeInput({ text: input.fromSpeech ? `(The learner said: "${input.text.trim()}")` : input.text });
      this.armResponseWatchdog();
    }
  }

  /** Reconnects with the session-resumption handle so the conversation context is kept. */
  private async reconnect(why: string): Promise<void> {
    if (this.closed || this.reconnecting) return;
    if (this.reconnects >= 3) {
      this.sink.error("provider_unavailable", "The AI service connection was lost.", true);
      return;
    }
    this.reconnecting = true;
    this.reconnects++;
    this.sink.status("reconnecting_provider");
    const old = this.live;
    try {
      await new Promise((r) => setTimeout(r, 200 * this.reconnects));
      await this.connect();
      try {
        old?.close();
      } catch {
        /* already closed */
      }
      this.sink.status("provider_ready");
      this.log.info({ sessionId: this.s.id, why, attempt: this.reconnects }, "gemini.reconnected");
    } catch (err) {
      this.log.error({ sessionId: this.s.id, err: (err as Error).message }, "gemini.reconnect_failed");
      this.reconnecting = false;
      return this.reconnect(why);
    }
    this.reconnecting = false;
  }

  private sendText(text: string) {
    this.pendingInput = { text, fromSpeech: false, retried: false };
    this.live?.sendRealtimeInput({ text });
    this.armResponseWatchdog();
  }

  audio(data: string) {
    this.live?.sendRealtimeInput({ audio: { data, mimeType: "audio/pcm;rate=16000" } });
  }
  audioStreamEnd() {
    this.live?.sendRealtimeInput({ audioStreamEnd: true });
  }
  video(data: string) {
    this.live?.sendRealtimeInput({ video: { data, mimeType: "image/jpeg" } });
  }
  text(text: string) {
    this.sendText(text);
  }
  focusChanged(exerciseId: string) {
    const ex = this.s.content.kind === "course" ? this.s.content.course.exercises.find((e) => e.id === exerciseId) : undefined;
    if (ex) this.sendText(`(The learner switched to exercise ${ex.id}: ${ex.title}. Briefly acknowledge it and ask an opening question.)`);
  }
  interrupt() {
    this.suppressTurn = true; // drop the rest of the current model turn
  }
  close() {
    this.closed = true;
    for (const k of Object.keys(this.timers) as (keyof typeof this.timers)[]) this.clearTimer(k);
    try {
      this.live?.close();
    } catch {
      /* already closed */
    }
  }
}
