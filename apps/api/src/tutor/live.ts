import type { FastifyInstance } from "fastify";
import type { WebSocket } from "ws";
import { ClientMessageSchema, type ProgressionEvent, type ServerMessage } from "@tutor/shared";
import { learnerKeyOf } from "../progression/engine.ts";
import type { SessionService } from "../sessions/service.ts";
import type { Session } from "../sessions/store.ts";
import { guardTutorText, looksLikeInjection } from "./guard.ts";
import { TutorTools } from "./tools.ts";
import { createGeminiGrader } from "./llm-grader.ts";
import { DemoProvider } from "./providers/demo.ts";
import { GeminiLiveProvider } from "./providers/gemini.ts";
import type { ProviderSink, TutorProvider } from "./providers/types.ts";
import { GoogleAvatarProvider, sessionAvatar } from "../avatar/providers.ts";

export type ProviderFactory = (s: Session, tools: TutorTools, sink: ProviderSink) => TutorProvider;

export const ABANDON_AFTER_MS = 60_000;

/**
 * WebSocket /api/v1/live — browser ⇄ API ⇄ AI provider relay.
 * Auth: first message must be {type:"auth", accessToken} (token never in the URL).
 * Audio/video are relayed in memory only; nothing is written to disk or logs.
 */
export function registerLive(app: FastifyInstance, service: SessionService, factory?: ProviderFactory) {
  const env = service.env;
  if (env.gemini?.liveAvatar) {
    const cap = GoogleAvatarProvider.capability(env);
    if (!cap.ok) app.log.warn({ reason: cap.reason }, "avatar.google_live_avatar_disabled");
  }
  const grader = env.grader ? createGeminiGrader(env.grader.apiKey, env.grader.model, app.log, env.grader.timeoutMs) : undefined;
  const makeProvider: ProviderFactory =
    factory ??
    ((s, tools, sink) =>
      env.provider === "gemini" && env.gemini
        ? new GeminiLiveProvider(s, tools, sink, env.gemini, app.log, sessionAvatar(env, s).provider)
        : new DemoProvider(s, tools, sink));

  app.get("/api/v1/live", { websocket: true }, (socket: WebSocket, req) => {
    if (req.headers.origin !== env.tutorOrigin) {
      socket.close(4403, "forbidden origin");
      return;
    }
    let session: Session | undefined;
    let provider: TutorProvider | undefined;
    let detach: ((reason: string) => void) | undefined;
    let tools: TutorTools | undefined;
    const lastVideoAt = { screen: 0, camera: 0 };
    let tutorTurn = "";
    const send = (m: ServerMessage) => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(m));
    };
    const authTimer = setTimeout(() => !session && socket.close(4401, "auth timeout"), 5000);

    const sink = (s: Session): ProviderSink => ({
      audio: (data) => send({ type: "audio", data }),
      avatarFrame: (mimeType, data) => send({ type: "avatar_frame", mimeType, data }),
      avatarUnavailable: (reason) => send({ type: "avatar", state: "unavailable", reason }),
      transcript: (role, text, final) => {
        if (role === "tutor") {
          tutorTurn += text;
          const g = guardTutorText(s, text);
          const whole = guardTutorText(s, tutorTurn);
          if (g.leaked || whole.leaked) app.log.warn({ sessionId: s.id }, "guard.solution_leak_redacted");
          send({ type: "transcript", role, text: g.text, final });
        } else {
          if (looksLikeInjection(text)) app.log.warn({ sessionId: s.id }, "guard.prompt_injection_attempt");
          send({ type: "transcript", role, text, final });
        }
      },
      interrupted: () => {
        tutorTurn = "";
        send({ type: "interrupted" });
      },
      turnComplete: () => {
        tutorTurn = "";
        send({ type: "turnComplete" });
      },
      status: (state) => send({ type: "status", state }),
      error: (code, message, fatal) => send({ type: "error", code, message, fatal }),
    });

    socket.on("message", async (raw) => {
      let msg;
      try {
        msg = ClientMessageSchema.parse(JSON.parse(raw.toString()));
      } catch {
        send({ type: "error", code: "bad_message", message: "Invalid message", fatal: false });
        return;
      }

      if (!session) {
        const s = msg.type === "auth" ? service.store.byAccessToken(msg.accessToken) : undefined;
        if (!s) {
          send({ type: "error", code: "unauthorized", message: "Session is invalid or has expired.", fatal: true });
          socket.close(4401, "unauthorized");
          return;
        }
        clearTimeout(authTimer);
        session = s;
        clearTimeout(s.abandonTimer);
        s.detachLive?.("replaced_by_new_connection");
        const resumed = s.liveCount++ > 0;
        detach = (reason) => {
          send({ type: "ended", reason });
          provider?.close();
          socket.close(1000, "session ended");
        };
        s.detachLive = detach;
        tools = new TutorTools(s, { emitXapi: (x, i) => service.emit(x, i), onProgress: (x) => service.notifyProgress(x) }, grader);
        service.onProgress(s, (x) => send({ type: "progress", exercises: service.store.progress(x), activeExerciseId: x.activeExerciseId }));
        const pushProgression = (events: ProgressionEvent[]) => {
          const summary = service.progression?.summary(learnerKeyOf(s.host.id, s.learnerId));
          if (summary) send({ type: "progression", events, summary });
        };
        service.onProgression(s, pushProgression);
        provider = makeProvider(s, tools, sink(s));
        try {
          await provider.start(resumed);
        } catch (err) {
          app.log.error({ sessionId: s.id, err: (err as Error).message }, "provider.start_failed");
          send({ type: "error", code: "provider_unavailable", message: "Could not connect to the AI service.", fatal: true });
          socket.close(1011, "provider unavailable");
          return;
        }
        send({ type: "ready", provider: provider.name, resumed });
        service.notifyProgress(s);
        return;
      }

      if (session.ended || !provider) return;
      switch (msg.type) {
        case "audio":
          provider.audio(msg.data);
          break;
        case "audioStreamEnd":
          provider.audioStreamEnd();
          break;
        case "video": {
          const now = Date.now();
          const allowed = msg.source === "camera" ? session.config.interaction.camera : session.config.interaction.screenShare;
          if (!allowed || now - lastVideoAt[msg.source] < 900) return; // ≤ ~1 fps per source, frames never stored
          lastVideoAt[msg.source] = now;
          provider.video(msg.data);
          break;
        }
        case "text":
          if (!session.config.interaction.text) return;
          provider.text(msg.text);
          break;
        case "focus": {
          if (tools?.focus(msg.exerciseId)) provider.focusChanged(msg.exerciseId);
          break;
        }
        case "interrupt":
          provider.interrupt();
          break;
        case "metric":
          app.log.info({ sessionId: session.id, latencyMs: Math.round(msg.latencyMs), provider: provider.name }, "tutor.response_latency");
          break;
        case "end":
          service.end(session, "learner_ended");
          break;
      }
    });

    socket.on("close", () => {
      clearTimeout(authTimer);
      provider?.close();
      const s = session;
      if (!s || s.ended || s.detachLive !== detach) return; // replaced by a newer connection
      s.detachLive = undefined;
      service.onProgress(s, undefined);
      service.onProgression(s, undefined);
      s.abandonTimer = setTimeout(() => service.end(s, "abandoned"), ABANDON_AFTER_MS);
      s.abandonTimer.unref();
    });
  });
}
