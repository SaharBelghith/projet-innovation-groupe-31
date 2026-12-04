import type { AvatarView } from "@tutor/shared";
import { AvatarFallback } from "./AvatarFallback.tsx";
import { AvatarVideo, type FrameSink } from "./AvatarVideo.tsx";
import { Waveform } from "./Waveform.tsx";
import type { Connection, TutorActivity, useAvatarState } from "./useAvatarState.ts";

const STATE: Record<TutorActivity, { text: string; dot: string }> = {
  idle: { text: "Ready", dot: "bg-slate-400" },
  listening: { text: "Listening", dot: "bg-cyan-300 animate-pulse" },
  thinking: { text: "Thinking", dot: "bg-blue-400 animate-pulse" },
  speaking: { text: "Speaking", dot: "bg-sky-300" },
};

interface Props {
  view: AvatarView;
  avatar: ReturnType<typeof useAvatarState>;
  name: string;
  activity: TutorActivity;
  connection: Connection;
  getLevel: () => number;
  getBands: (n: number, out: Float32Array) => Float32Array;
  registerFrames: (sink: FrameSink | undefined) => void;
  videoMuted: boolean;
  subtitles?: { tutor?: string; learner?: string };
  notice?: string;
  children?: React.ReactNode;
}

/** The visual centrepiece: avatar (real video or labelled fallback), state, waveform and live subtitles. */
export function AvatarStage(p: Props) {
  const st = p.connection === "live" ? STATE[p.activity] : { text: p.connection === "reconnecting" ? "Reconnecting…" : "Connecting…", dot: "bg-amber-300 animate-pulse" };
  return (
    <section className="stage-bg relative flex min-h-[420px] min-w-0 flex-col overflow-hidden rounded-[28px] ring-1 ring-white/10" aria-label="AI tutor video">
      {/* lighting */}
      <div className="pointer-events-none absolute left-1/2 top-[38%] h-[70%] w-[70%] -translate-x-1/2 -translate-y-1/2 rounded-full bg-blue-500/20 blur-3xl" aria-hidden />
      <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-cyan-300/50 to-transparent" aria-hidden />

      <div className="relative z-10 flex items-start justify-between gap-2 p-4">
        <span className="flex items-center gap-2 rounded-full bg-black/30 px-3 py-1.5 text-xs font-medium text-white ring-1 ring-white/10 backdrop-blur" role="status" aria-live="polite">
          <span className={`h-2 w-2 rounded-full ${st.dot}`} />
          {st.text}
        </span>
        <span
          className={`flex max-w-[65%] items-center gap-2 rounded-full px-3 py-1.5 text-[11px] font-medium ring-1 backdrop-blur ${p.avatar.isRealVideo ? "bg-red-500/15 text-red-100 ring-red-400/40" : "bg-white/5 text-slate-300 ring-white/15"}`}
          title={p.avatar.note ?? p.avatar.label}
          data-testid="avatar-mode"
        >
          {p.avatar.isRealVideo ? <span className="h-1.5 w-1.5 rounded-full bg-red-400" /> : <span aria-hidden>ⓘ</span>}
          <span className="truncate">{p.avatar.label}</span>
        </span>
      </div>

      {p.notice && <div className="absolute inset-x-4 top-16 z-20 rounded-xl bg-slate-950/80 px-3 py-2 text-center text-xs text-slate-100 ring-1 ring-white/10 backdrop-blur">{p.notice}</div>}

      <div className="relative z-0 flex min-h-0 flex-1 items-center justify-center px-4">
        {p.avatar.mode === "google_live_video" ? (
          <AvatarVideo name={p.name} register={p.registerFrames} onUnsupported={p.avatar.markUnavailable} muted={p.videoMuted} />
        ) : (
          <AvatarFallback mode={p.avatar.mode} name={p.name} activity={p.activity} getLevel={p.getLevel} portraitUrl={p.view.portraitUrl} />
        )}
      </div>

      <div className="relative z-10 space-y-3 p-4 pt-2">
        {p.subtitles && (p.subtitles.tutor || p.subtitles.learner) && (
          <div className="mx-auto max-w-2xl text-center" aria-live="polite" data-testid="subtitles">
            {p.subtitles.learner && <p className="mb-1 text-sm italic text-cyan-100/80">“{p.subtitles.learner}”</p>}
            {p.subtitles.tutor && (
              <p className="inline rounded-lg bg-black/55 box-decoration-clone px-2 py-1 text-base leading-8 text-white sm:text-lg">{p.subtitles.tutor}</p>
            )}
          </div>
        )}
        <div className="mx-auto max-w-md">
          <Waveform getBands={p.getBands} />
        </div>
        {p.avatar.note && !p.avatar.isRealVideo && <p className="mx-auto max-w-xl text-center text-[11px] text-slate-400">{p.avatar.note}</p>}
      </div>
      {p.children}
    </section>
  );
}
