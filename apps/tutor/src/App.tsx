import { useCallback, useEffect, useRef, useState } from "react";
import type { ExerciseProgress, ProgressionSummary, PublicSessionView, ServerMessage } from "@tutor/shared";
import { Celebration, celebratable, JourneyChip, JourneyDashboard, TodayGoals, ToastStack, toastsFor } from "./journey/JourneyDashboard.tsx";
import { AvatarStage } from "./avatar/AvatarStage.tsx";
import { AvatarFallback } from "./avatar/AvatarFallback.tsx";
import type { FrameSink } from "./avatar/AvatarVideo.tsx";
import { useAvatarState, type Connection, type TutorActivity } from "./avatar/useAvatarState.ts";
import { Icon } from "./avatar/icons.tsx";
import { LiveClient, launchFromUrl } from "./lib/live.ts";
import { Camera, Mic, Player, Recognizer, ScreenShare, speak, speechRecognitionSupported } from "./lib/media.ts";

type Phase = "launching" | "lobby" | "connecting" | "live" | "reconnecting" | "ended" | "error";
interface Line {
  id: number;
  role: "learner" | "tutor";
  text: string;
  open: boolean;
}
let seq = 0;

/** Seconds of tutor speech without any avatar frame before the real-time video avatar is declared unavailable. */
const NO_FRAMES_TIMEOUT_MS = 4000;

export default function App() {
  const [phase, setPhase] = useState<Phase>("launching");
  const [error, setError] = useState("");
  const [view, setView] = useState<PublicSessionView>();
  const [lines, setLines] = useState<Line[]>([]);
  const [progress, setProgress] = useState<ExerciseProgress[]>([]);
  const [activeEx, setActiveEx] = useState<string>();
  const [activity, setActivityState] = useState<TutorActivity>("idle");
  const [micOn, setMicOn] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [cameraOn, setCameraOn] = useState(false);
  const [speakerMuted, setSpeakerMuted] = useState(false);
  const [captions, setCaptions] = useState(true);
  const [notice, setNotice] = useState("");
  const [interim, setInterim] = useState("");
  const [input, setInput] = useState("");
  const [latency, setLatency] = useState<{ last?: number; samples: number[] }>({ samples: [] });
  const [journey, setJourney] = useState<ProgressionSummary>();
  const [journeyOpen, setJourneyOpen] = useState(false);
  const [toasts, setToasts] = useState<ReturnType<typeof toastsFor>>([]);
  const [dismissed, setDismissed] = useState<Set<number>>(() => new Set());
  const [sessionXp, setSessionXp] = useState(0);

  const avatar = useAvatarState(view?.avatar);

  const token = useRef("");
  const client = useRef<LiveClient>(undefined);
  const player = useRef<Player>(undefined);
  const mic = useRef<Mic>(undefined);
  const recog = useRef<Recognizer>(undefined);
  const screen = useRef<ScreenShare>(undefined);
  const camera = useRef<Camera>(undefined);
  const preview = useRef<HTMLVideoElement>(null);
  const selfView = useRef<HTMLVideoElement>(null);
  const transcriptBox = useRef<HTMLDivElement>(null);
  const activityRef = useRef<TutorActivity>("idle");
  const micOnRef = useRef(false);
  const speakerMutedRef = useRef(false);
  const ttsSpeaking = useRef(false);
  const lastSpeechAt = useRef(0);
  const turnEndedAt = useRef(0);
  const awaitingFirstChunk = useRef(true);
  const textSentAt = useRef(0);
  const viewRef = useRef<PublicSessionView>(undefined);
  const frameSink = useRef<FrameSink>(undefined);
  const framesSeen = useRef(0);
  const speechStartedAt = useRef(0);
  const micHistory = useRef(new Float32Array(24));
  const micLevelAt = useRef(0);

  const setActivity = (a: TutorActivity) => {
    activityRef.current = a;
    setActivityState(a);
  };
  const restingActivity = (): TutorActivity => (micOnRef.current ? "listening" : "idle");

  const recordLatency = (ms: number) => {
    setLatency((l) => ({ last: ms, samples: [...l.samples.slice(-19), ms] }));
    client.current?.send({ type: "metric", latencyMs: ms });
  };

  /** Server-computed progression (read-only). Works during the session and for 10 min after it ends. */
  const loadJourney = useCallback(() => {
    if (!token.current) return;
    fetch("/api/v1/session/progression", { headers: { authorization: `Bearer ${token.current}` } })
      .then((r) => (r.ok ? r.json() : undefined))
      .then((s?: ProgressionSummary) => s && setJourney(s))
      .catch(() => {});
  }, []);

  const ackCelebrations = useCallback((ids: number[]) => {
    setDismissed((d) => new Set([...d, ...ids]));
    void fetch("/api/v1/session/progression/achievements/ack", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token.current}` },
      body: JSON.stringify({ ids }),
    }).catch(() => {});
  }, []);
  const dismissToast = useCallback((id: number) => setToasts((ts) => ts.filter((t) => t.id !== id)), []);
  const registerFrames = useCallback((sink: FrameSink | undefined) => {
    frameSink.current = sink;
  }, []);

  useEffect(() => {
    launchFromUrl()
      .then((r) => {
        token.current = r.accessToken;
        if (r.session.mode === "course_tutor") loadJourney();
        viewRef.current = r.session;
        setView(r.session);
        setActiveEx(r.session.course?.exercises[0]?.id);
        setPhase("lobby");
      })
      .catch((e: Error) => {
        setError(e.message);
        setPhase("error");
      });
  }, []);

  useEffect(() => {
    const el = transcriptBox.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines, interim]);

  // Return to listening/idle once queued audio has finished playing.
  useEffect(() => {
    const t = setInterval(() => {
      if (activityRef.current === "speaking" && viewRef.current?.provider === "gemini" && !player.current?.playing) setActivity(restingActivity());
    }, 200);
    return () => clearInterval(t);
  }, []);

  // Reliability: if the tutor has been speaking for a while but Google's avatar sent no video at all,
  // stop waiting and show the labelled fallback (never a frozen "live" frame).
  useEffect(() => {
    if (!avatar.isRealVideo || phase !== "live") return;
    const t = setInterval(() => {
      if (framesSeen.current === 0 && speechStartedAt.current && Date.now() - speechStartedAt.current > NO_FRAMES_TIMEOUT_MS) {
        avatar.markUnavailable("Google's avatar sent no video for this session, so the tutor continues with voice and the illustrated avatar.");
      }
    }, 500);
    return () => clearInterval(t);
  }, [avatar.isRealVideo, avatar.markUnavailable, phase]);

  const addText = (role: Line["role"], text: string, final: boolean) =>
    setLines((ls) => {
      const closed = ls.map((l) => (l.open && l.role !== role ? { ...l, open: false } : l));
      const last = closed[closed.length - 1];
      if (last && last.role === role && last.open) return [...closed.slice(0, -1), { ...last, text: last.text + text, open: !final }];
      return [...closed.slice(-120), { id: ++seq, role, text, open: !final }];
    });
  const closeLines = () => setLines((ls) => ls.map((l) => (l.open ? { ...l, open: false } : l)));

  /** Avatar mouth/halo level: measured from the real tutor audio only (Gemini). Demo TTS gives no signal → 0. */
  const getLevel = useCallback(() => (viewRef.current?.provider === "gemini" ? (player.current?.level() ?? 0) : 0), []);

  /** Waveform: tutor voice spectrum while it speaks, else the learner's measured mic level history. */
  const getBands = useCallback((n: number, out: Float32Array) => {
    if (player.current?.playing) return player.current.bands(n, out);
    if (micOnRef.current && Date.now() - micLevelAt.current < 400) {
      const h = micHistory.current;
      for (let i = 0; i < n; i++) out[i] = h[Math.floor((i / n) * h.length)];
      return out;
    }
    return out.fill(0);
  }, []);

  const cleanup = () => {
    mic.current?.stop();
    recog.current?.stop();
    screen.current?.stop();
    camera.current?.stop();
    player.current?.close();
    if ("speechSynthesis" in window) speechSynthesis.cancel();
    client.current?.close();
    micOnRef.current = false;
    setMicOn(false);
    setSharing(false);
    setCameraOn(false);
  };

  const onMessage = (m: ServerMessage) => {
    const v = viewRef.current!;
    switch (m.type) {
      case "ready":
        setPhase("live");
        setNotice(m.resumed ? "Reconnected — conversation resumed." : "");
        break;
      case "audio":
        if (awaitingFirstChunk.current) {
          awaitingFirstChunk.current = false;
          if (!speechStartedAt.current) speechStartedAt.current = Date.now();
          if (lastSpeechAt.current > turnEndedAt.current && Date.now() - lastSpeechAt.current < 15_000) recordLatency(Date.now() - lastSpeechAt.current);
        }
        setActivity("speaking");
        player.current?.play(m.data);
        break;
      case "avatar_frame":
        framesSeen.current++;
        frameSink.current?.(m.mimeType, m.data);
        break;
      case "avatar":
        avatar.markUnavailable(m.reason);
        break;
      case "transcript":
        addText(m.role, m.text, m.final);
        if (m.role === "learner") setInterim("");
        if (m.role === "tutor" && v.provider === "demo" && m.final) {
          speechSynthesis.cancel();
          speak(
            m.text,
            v.language,
            () => {
              ttsSpeaking.current = true;
              setActivity("speaking");
              if (textSentAt.current) recordLatency(Date.now() - textSentAt.current);
              textSentAt.current = 0;
            },
            () => {
              ttsSpeaking.current = false;
              setActivity(restingActivity());
            },
            speakerMutedRef.current ? 0 : 1,
          );
        }
        break;
      case "interrupted":
        player.current?.stop();
        closeLines();
        awaitingFirstChunk.current = true;
        turnEndedAt.current = Date.now();
        setActivity(restingActivity());
        break;
      case "turnComplete":
        closeLines();
        awaitingFirstChunk.current = true;
        turnEndedAt.current = Date.now();
        if (v.provider === "demo" && !ttsSpeaking.current && activityRef.current === "thinking") setActivity(restingActivity());
        break;
      case "progress":
        setProgress(m.exercises);
        if (m.activeExerciseId) setActiveEx(m.activeExerciseId);
        break;
      case "status":
        setNotice(m.state === "reconnecting_provider" ? "Reconnecting to the AI service…" : "");
        break;
      case "error":
        if (m.fatal) {
          cleanup();
          setError(m.message);
          setPhase("error");
        } else setNotice(m.message);
        break;
      case "progression":
        setJourney(m.summary);
        if (m.events.length) {
          setToasts((ts) => [...ts, ...toastsFor(m.events)]);
          setSessionXp((n) => n + m.events.reduce((a, e) => a + (e.kind === "xp" ? e.amount : 0), 0));
        }
        break;
      case "ended":
        cleanup();
        setPhase("ended");
        window.parent?.postMessage({ type: "mobiletic-tutor:ended", reason: m.reason }, "*");
        break;
    }
  };

  const start = async () => {
    setPhase("connecting");
    player.current = new Player();
    player.current.setMuted(speakerMutedRef.current);
    await player.current.resume();
    client.current = new LiveClient(token.current, {
      onMessage,
      onState: (s) => {
        if (s === "reconnecting") setPhase("reconnecting");
        if (s === "closed") setPhase((p) => (p === "ended" || p === "error" ? p : "ended"));
      },
    });
    client.current.connect();
    if (view?.interaction.voice) void toggleMic(true);
  };

  const toggleMic = async (on = !micOnRef.current) => {
    const v = viewRef.current!;
    if (!on) {
      mic.current?.stop();
      recog.current?.stop();
      if (v.provider === "gemini") client.current?.send({ type: "audioStreamEnd" });
      micOnRef.current = false;
      setMicOn(false);
      if (activityRef.current === "listening") setActivity("idle");
      return;
    }
    try {
      if (v.provider === "gemini") {
        mic.current = new Mic();
        await mic.current.start((data, rms) => {
          client.current?.send({ type: "audio", data });
          const now = Date.now();
          const h = micHistory.current;
          h.copyWithin(1, 0);
          h[0] = Math.min(1, rms * 8);
          micLevelAt.current = now;
          if (rms > 0.015 && !player.current?.playing) {
            lastSpeechAt.current = now;
            if (activityRef.current !== "speaking") setActivity("listening");
          } else if (activityRef.current === "listening" && lastSpeechAt.current > turnEndedAt.current && now - lastSpeechAt.current > 450) {
            setActivity("thinking");
          }
        });
      } else {
        if (!speechRecognitionSupported()) {
          setNotice("Voice input is not supported in this browser in demo mode — please type your messages.");
          return;
        }
        recog.current = new Recognizer(
          v.language,
          (text) => {
            if (!ttsSpeaking.current && text) sendText(text);
          },
          (t) => !ttsSpeaking.current && setInterim(t),
        );
        recog.current.start();
      }
      micOnRef.current = true;
      setMicOn(true);
      if (activityRef.current === "idle") setActivity("listening");
    } catch {
      setNotice("Microphone access was denied. You can still type your messages.");
    }
  };

  const toggleShare = async () => {
    if (sharing) {
      screen.current?.stop();
      setSharing(false);
      return;
    }
    try {
      screen.current = new ScreenShare();
      const stream = await screen.current.start(
        (data) => client.current?.send({ type: "video", data, source: "screen" }),
        () => setSharing(false),
      );
      setSharing(true);
      requestAnimationFrame(() => {
        if (preview.current) preview.current.srcObject = stream;
      });
    } catch {
      setNotice("Screen sharing was cancelled or is not supported by this browser.");
    }
  };

  const toggleCamera = async () => {
    if (cameraOn) {
      camera.current?.stop();
      setCameraOn(false);
      return;
    }
    try {
      camera.current = new Camera();
      const stream = await camera.current.start((data) => client.current?.send({ type: "video", data, source: "camera" }));
      setCameraOn(true);
      requestAnimationFrame(() => {
        if (selfView.current) selfView.current.srcObject = stream;
      });
    } catch {
      setNotice("Camera access was denied or no camera is available.");
    }
  };

  const toggleSpeaker = () => {
    const muted = !speakerMutedRef.current;
    speakerMutedRef.current = muted;
    setSpeakerMuted(muted);
    player.current?.setMuted(muted);
    if (muted && "speechSynthesis" in window) speechSynthesis.cancel();
  };

  const interrupt = () => {
    player.current?.stop();
    if ("speechSynthesis" in window) speechSynthesis.cancel();
    ttsSpeaking.current = false;
    client.current?.send({ type: "interrupt" });
    awaitingFirstChunk.current = true;
    turnEndedAt.current = Date.now();
    closeLines();
    setActivity(restingActivity());
  };

  const sendText = (text: string) => {
    const t = text.trim();
    if (!t) return;
    if (viewRef.current?.provider === "gemini") {
      addText("learner", t, true);
      lastSpeechAt.current = Date.now(); // latency measured from message sent
    } else textSentAt.current = Date.now();
    client.current?.send({ type: "text", text: t });
    setInterim("");
    setActivity("thinking");
  };

  const focus = (id: string) => {
    setActiveEx(id);
    client.current?.send({ type: "focus", exerciseId: id });
  };

  const end = async () => {
    if (client.current?.open) client.current.send({ type: "end" });
    else await fetch("/api/v1/session/end", { method: "POST", headers: { authorization: `Bearer ${token.current}` } }).catch(() => {});
    setTimeout(() => {
      cleanup();
      setPhase("ended");
    }, 800);
  };

  // ─────────────────────────────── Render ───────────────────────────────
  if (phase === "launching")
    return (
      <Center>
        <Spinner />
        <p className="mt-4 text-sm text-slate-400">Opening your secure tutor session…</p>
      </Center>
    );
  if (phase === "error")
    return (
      <Center>
        <div className="glass max-w-md rounded-3xl p-8 text-center">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-red-500/15 text-2xl text-red-300 ring-1 ring-red-400/30">!</div>
          <h1 className="text-lg font-semibold text-white">Session unavailable</h1>
          <p className="mt-2 text-sm text-slate-300">{error}</p>
          <p className="mt-3 text-xs text-slate-400">Close this window and launch the tutor again from your course.</p>
        </div>
      </Center>
    );
  if (!view) return null;
  const exercises = view.course?.exercises ?? [];
  const masteredCount = progress.filter((p) => p.status === "mastered").length;
  const median = latency.samples.length ? [...latency.samples].sort((a, b) => a - b)[Math.floor(latency.samples.length / 2)] : undefined;

  // Full-screen celebrations never interrupt a live conversation: only in the lobby, after the session, or in the journey panel.
  const pendingCelebrations = celebratable(journey).filter((a) => !dismissed.has(a.id));
  const canCelebrate = phase === "lobby" || phase === "ended" || journeyOpen;
  const celebration = canCelebrate && pendingCelebrations.length > 0 && <Celebration items={pendingCelebrations} onClose={ackCelebrations} />;

  if (phase === "ended")
    return (
      <div className="h-full overflow-y-auto">
        <div className="mx-auto max-w-5xl space-y-6 p-4 sm:p-8">
          <div className="glass rounded-3xl p-6 text-center sm:p-8">
            <h1 className="text-xl font-semibold text-white">Session ended</h1>
            {exercises.length > 0 && <p className="mt-2 text-slate-300">You mastered {masteredCount} of {exercises.length} exercises.</p>}
            {sessionXp > 0 && (
              <p className="jr-pop mx-auto mt-4 w-fit rounded-full bg-cyan-400/10 px-4 py-1.5 text-sm font-semibold text-cyan-200 ring-1 ring-cyan-300/30">⚡ +{sessionXp} XP earned this session</p>
            )}
            <p className="mt-4 text-xs text-slate-400">No audio or video was recorded. You can close this window.</p>
          </div>
          {journey && (
            <div className="rounded-3xl bg-[#f8f7fc] p-4 text-slate-900 sm:p-6">
              <JourneyDashboard summary={journey} />
            </div>
          )}
        </div>
        {celebration}
      </div>
    );

  if (phase === "lobby")
    return (
      <Center>
        <div className="glass w-full max-w-xl rounded-[28px] p-6 text-center sm:p-8">
          <div className="stage-bg relative mx-auto flex h-72 items-center justify-center overflow-hidden rounded-3xl ring-1 ring-white/10 sm:h-80">
            <div className="pointer-events-none absolute h-56 w-56 rounded-full bg-blue-500/25 blur-3xl" aria-hidden />
            {avatar.isRealVideo ? (
              <div className="relative text-sm text-slate-300">
                <p className="text-3xl" aria-hidden>🎥</p>
                <p className="mt-2 font-medium text-white">Google Live Avatar</p>
                <p className="text-xs text-slate-400">Real-time video starts with the conversation</p>
              </div>
            ) : (
              <div className="relative scale-[0.72] sm:scale-[0.8]">
                <AvatarFallback mode={avatar.mode === "portrait" ? "portrait" : "illustrated"} name={view.persona.name} activity="idle" getLevel={() => 0} portraitUrl={view.avatar.portraitUrl} />
              </div>
            )}
          </div>
          <h1 className="mt-5 text-xl font-semibold text-white">
            {view.persona.name} <span className="font-normal text-slate-400">· {view.persona.role}</span>
          </h1>
          <p className="mt-1 text-sm text-slate-400">{view.course?.title ?? view.guide?.title}</p>
          <p className="mx-auto mt-3 w-fit rounded-full bg-white/5 px-3 py-1 text-[11px] text-slate-300 ring-1 ring-white/10" data-testid="lobby-avatar-mode">
            {avatar.label}
          </p>
          {avatar.note && <p className="mx-auto mt-2 max-w-md text-xs text-slate-400">{avatar.note}</p>}
          {view.provider === "demo" && (
            <p className="mt-4 rounded-xl bg-amber-400/10 px-3 py-2 text-xs text-amber-200 ring-1 ring-amber-300/30">
              Demo mode: no Gemini API key is configured. A server-side Socratic demo engine answers, with your browser's speech recognition and voice.
            </p>
          )}
          <button onClick={start} className="mt-6 w-full rounded-2xl bg-gradient-to-r from-blue-600 to-cyan-500 px-6 py-3.5 font-semibold text-white shadow-lg shadow-blue-600/30 transition hover:brightness-110 focus:outline-none focus-visible:ring-4 focus-visible:ring-cyan-300/50">
            Start conversation
          </button>
          <p className="mt-3 text-xs text-slate-400">🔒 Audio, camera and screen are processed live by the AI service (Google Gemini) and never recorded by this platform.</p>
          {journey && (
            <div className="mt-6 rounded-2xl bg-white p-4 text-left text-slate-900">
              <div className="mb-2 flex items-center justify-between text-xs">
                <span className="font-semibold">Today's goals</span>
                <span className="text-slate-500">⭐ Lv {journey.level.level} · 🔥 {journey.streak.current}-day streak</span>
              </div>
              <TodayGoals summary={journey} />
            </div>
          )}
        </div>
        {celebration}
      </Center>
    );

  const connection: Connection = phase === "live" ? "live" : phase === "reconnecting" ? "reconnecting" : "connecting";
  const openTutor = lines.filter((l) => l.role === "tutor").at(-1);
  const subtitles = captions ? { tutor: openTutor && (openTutor.open || activity === "speaking") ? openTutor.text.slice(-220) : undefined, learner: interim || undefined } : undefined;
  const conn = { live: ["Connected", "bg-emerald-400"], reconnecting: ["Reconnecting…", "bg-amber-400 animate-pulse"], connecting: ["Connecting…", "bg-amber-400 animate-pulse"], offline: ["Offline", "bg-red-400"] }[connection];

  return (
    <div className="flex h-full flex-col">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-white/5 bg-[#050a1a]/80 px-4 py-2.5 backdrop-blur">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-white">{view.course?.title ?? view.guide?.title}</p>
          <p className="text-xs text-slate-400">{view.persona.name} · {view.mode === "course_tutor" ? "Course tutor" : "Platform guide"}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {journey && <JourneyChip summary={journey} open={journeyOpen} onClick={() => setJourneyOpen((o) => !o)} />}
          {latency.last !== undefined && (
            <span className={`rounded-full px-2.5 py-1 ring-1 ${latency.last < 800 ? "bg-emerald-400/10 text-emerald-200 ring-emerald-300/30" : "bg-amber-400/10 text-amber-200 ring-amber-300/30"}`} title="Measured: end of your speech → first tutor audio">
              ⏱ {latency.last} ms{median !== undefined && latency.samples.length > 1 ? ` · median ${median}` : ""}
            </span>
          )}
          <span className="rounded-full bg-blue-500/10 px-2.5 py-1 text-blue-200 ring-1 ring-blue-400/30">{view.provider === "gemini" ? "Gemini Live" : "Demo engine"}</span>
          <span className="flex items-center gap-1.5 rounded-full bg-white/5 px-2.5 py-1 text-slate-200 ring-1 ring-white/10" role="status" data-testid="connection">
            <span className={`h-2 w-2 rounded-full ${conn[1]}`} />
            {conn[0]}
          </span>
        </div>
      </header>

      <main className="grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-y-auto p-3 sm:p-4 lg:grid-cols-[minmax(0,1fr)_360px] lg:overflow-hidden">
        <AvatarStage
          view={view.avatar}
          avatar={avatar}
          name={view.persona.name}
          activity={activity}
          connection={connection}
          getLevel={getLevel}
          getBands={getBands}
          registerFrames={registerFrames}
          videoMuted={speakerMuted || (player.current ? Date.now() - player.current.lastChunkAt < 2000 : false)}
          subtitles={subtitles}
          notice={notice}
        >
          {(sharing || cameraOn) && (
            <div className="absolute bottom-4 right-4 z-20 flex flex-col gap-2">
              {cameraOn && (
                <div className="relative w-28 overflow-hidden rounded-xl ring-2 ring-cyan-300/60 sm:w-40">
                  <video ref={selfView} autoPlay muted playsInline className="block w-full -scale-x-100" />
                  <span className="absolute left-1 top-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-semibold text-white">You</span>
                </div>
              )}
              {sharing && (
                <div className="relative w-36 overflow-hidden rounded-xl ring-2 ring-white/60 sm:w-52">
                  <video ref={preview} autoPlay muted playsInline className="block w-full" />
                  <span className="absolute left-1 top-1 rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-semibold text-white">SHARING</span>
                </div>
              )}
            </div>
          )}
        </AvatarStage>

        <aside className="flex min-h-0 min-w-0 flex-col gap-4">
          {exercises.length > 0 && (
            <div className="glass rounded-3xl p-4">
              <div className="mb-2 flex items-center justify-between">
                <h2 className="text-sm font-semibold text-white">Exercises</h2>
                <span className="text-xs text-slate-400">{masteredCount}/{exercises.length} mastered</span>
              </div>
              <ul className="max-h-[30vh] space-y-1.5 overflow-y-auto pr-1">
                {exercises.map((e) => {
                  const st = progress.find((p) => p.id === e.id)?.status ?? "not_started";
                  return (
                    <li key={e.id}>
                      <button
                        onClick={() => focus(e.id)}
                        aria-current={activeEx === e.id}
                        className={`w-full rounded-xl px-3 py-2 text-left text-sm transition ${activeEx === e.id ? "bg-blue-500/15 ring-1 ring-blue-400/40" : "hover:bg-white/5"}`}
                      >
                        <span className="flex items-center justify-between gap-2">
                          <span className="truncate font-medium text-slate-100">{e.title}</span>
                          <StatusBadge status={st} />
                        </span>
                        {activeEx === e.id && <pre className="mt-1.5 whitespace-pre-wrap font-mono text-xs text-slate-300">{e.prompt}</pre>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          <div className="glass flex min-h-[220px] flex-1 flex-col rounded-3xl">
            <h2 className="border-b border-white/5 px-4 py-3 text-sm font-semibold text-white">Conversation</h2>
            <div ref={transcriptBox} className="max-h-[45vh] flex-1 space-y-2 overflow-y-auto px-4 py-3 lg:max-h-none" aria-live="polite">
              {lines.map((l) => (
                <div key={l.id} className={`flex ${l.role === "learner" ? "justify-end" : ""}`}>
                  <p className={`max-w-[85%] rounded-2xl px-3 py-2 text-sm ${l.role === "learner" ? "bg-blue-600 text-white" : "bg-white/[0.06] text-slate-100 ring-1 ring-white/5"}`}>{l.text}</p>
                </div>
              ))}
            </div>
            {view.interaction.text && (
              <form
                className="flex gap-2 border-t border-white/5 p-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  sendText(input);
                  setInput("");
                }}
              >
                <label htmlFor="msg" className="sr-only">Message</label>
                <input id="msg" value={input} onChange={(e) => setInput(e.target.value)} maxLength={2000} placeholder="Type your answer or question…" className="min-w-0 flex-1 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:border-cyan-400/60 focus:outline-none focus:ring-2 focus:ring-cyan-400/20" />
                <button disabled={phase !== "live"} className="rounded-xl bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-40">Send</button>
              </form>
            )}
          </div>
        </aside>
      </main>

      {journeyOpen && journey && (
        <div className="fixed inset-0 z-40 flex justify-end bg-slate-950/50" onMouseDown={(e) => e.target === e.currentTarget && setJourneyOpen(false)}>
          <aside className="jr-rise h-full w-full max-w-3xl overflow-y-auto bg-[#f8f7fc] p-4 text-slate-900 shadow-2xl sm:p-6" aria-label="Learning journey">
            <div className="mb-3 flex items-center justify-between">
              <p className="text-xs text-slate-500">Your session continues in the background.</p>
              <button onClick={() => setJourneyOpen(false)} className="rounded-xl bg-white px-3 py-1.5 text-sm font-medium text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50">
                ← Back to tutor
              </button>
            </div>
            <JourneyDashboard summary={journey} />
          </aside>
        </div>
      )}
      {celebration}
      <ToastStack toasts={toasts} onDone={dismissToast} />

      <footer className="flex flex-wrap items-center justify-center gap-2 border-t border-white/5 bg-[#050a1a]/80 px-3 py-3 backdrop-blur sm:gap-3">
        {view.interaction.voice && (
          <CallButton onClick={() => toggleMic()} label={micOn ? "Mute microphone" : "Unmute microphone"} pressed={micOn} off={!micOn} icon={micOn ? "mic" : "micOff"} caption={micOn ? "Mic on" : "Muted"} />
        )}
        {view.interaction.camera && Camera.supported() && (
          <CallButton onClick={toggleCamera} label={cameraOn ? "Turn camera off" : "Turn camera on"} pressed={cameraOn} active={cameraOn} icon={cameraOn ? "cam" : "camOff"} caption="Camera" />
        )}
        {view.interaction.screenShare && (
          <CallButton onClick={toggleShare} label={sharing ? "Stop sharing screen" : "Share screen"} pressed={sharing} active={sharing} icon="screen" caption={sharing ? "Sharing" : "Share"} />
        )}
        <CallButton onClick={toggleSpeaker} label={speakerMuted ? "Unmute tutor voice" : "Mute tutor voice"} pressed={speakerMuted} off={speakerMuted} icon={speakerMuted ? "speakerOff" : "speaker"} caption={speakerMuted ? "Tutor muted" : "Speaker"} />
        <CallButton onClick={() => setCaptions((c) => !c)} label={captions ? "Hide live subtitles" : "Show live subtitles"} pressed={captions} active={captions} icon="cc" caption="Subtitles" />
        <CallButton onClick={interrupt} label="Interrupt the tutor" disabled={activity !== "speaking"} icon="hand" caption="Interrupt" />
        <button onClick={end} aria-label="End session" className="flex h-12 items-center gap-2 rounded-full bg-red-600 px-5 text-sm font-semibold text-white shadow-lg shadow-red-900/40 transition hover:bg-red-500 focus:outline-none focus-visible:ring-4 focus-visible:ring-red-400/40">
          <Icon name="end" />
          <span className="hidden sm:inline">End</span>
        </button>
      </footer>
    </div>
  );
}

function CallButton(p: { onClick: () => void; label: string; icon: Parameters<typeof Icon>[0]["name"]; caption: string; pressed?: boolean; active?: boolean; off?: boolean; disabled?: boolean }) {
  const tone = p.off ? "bg-red-500/20 text-red-100 ring-red-400/40" : p.active ? "bg-gradient-to-br from-blue-600 to-cyan-500 text-white ring-cyan-300/40" : "bg-white/[0.07] text-slate-100 ring-white/10 hover:bg-white/[0.12]";
  return (
    <div className="flex flex-col items-center gap-1">
      <button
        onClick={p.onClick}
        aria-label={p.label}
        aria-pressed={p.pressed}
        title={p.label}
        disabled={p.disabled}
        className={`flex h-12 w-12 items-center justify-center rounded-full ring-1 transition focus:outline-none focus-visible:ring-4 focus-visible:ring-cyan-300/40 disabled:opacity-35 ${tone}`}
      >
        <Icon name={p.icon} />
      </button>
      <span className="hidden text-[10px] text-slate-400 sm:block">{p.caption}</span>
    </div>
  );
}

function StatusBadge({ status }: { status: ExerciseProgress["status"] }) {
  const s = { mastered: ["Mastered", "bg-emerald-400/15 text-emerald-200"], in_progress: ["In progress", "bg-amber-400/15 text-amber-200"], not_started: ["To do", "bg-white/10 text-slate-300"] }[status];
  return <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${s[1]}`}>{s[0]}</span>;
}

const Center = ({ children }: { children: React.ReactNode }) => (
  <div className="h-full overflow-y-auto">
    <div className="flex min-h-full flex-col items-center justify-center p-4">{children}</div>
  </div>
);
const Spinner = () => <div className="h-10 w-10 animate-spin rounded-full border-4 border-blue-500/20 border-t-cyan-300" aria-label="Loading" />;
