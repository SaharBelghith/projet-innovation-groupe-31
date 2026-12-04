import { useEffect, useRef, useState } from "react";
import { fromBase64 } from "../lib/media.ts";

export type FrameSink = (mimeType: string, b64: string) => void;

interface Props {
  name: string;
  /** Registers the imperative frame sink (frames arrive ~24/s; they bypass React state). */
  register: (sink: FrameSink | undefined) => void;
  onUnsupported: (reason: string) => void;
  /** Mute the video's own audio track when the tutor's voice already arrives as PCM (avoids double audio). */
  muted: boolean;
}

/**
 * Renders Google Live Avatar output relayed by the API (`avatar_frame` messages).
 * - image/* frames  → swapped into an <img> (blob URLs, previous one revoked)
 * - video/* chunks  → Media Source Extensions, if the browser supports the exact MIME/codec
 * Google does not document the frame format for the Live API, so anything else is reported as
 * unsupported and the stage falls back to the labelled avatar.
 */
export function AvatarVideo({ name, register, onUnsupported, muted }: Props) {
  const img = useRef<HTMLImageElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [kind, setKind] = useState<"none" | "image" | "video">("none");

  useEffect(() => {
    let lastUrl = "";
    let ms: MediaSource | undefined;
    let sb: SourceBuffer | undefined;
    const queue: ArrayBuffer[] = [];
    let failed = false;
    const pump = () => {
      if (sb && !sb.updating && queue.length) {
        try {
          sb.appendBuffer(queue.shift()!);
        } catch (e) {
          failed = true;
          onUnsupported(`The avatar video stream could not be decoded (${(e as Error).name}).`);
        }
      }
    };
    const sink: FrameSink = (mime, b64) => {
      if (failed) return;
      if (mime.startsWith("image/")) {
        setKind("image");
        const url = URL.createObjectURL(new Blob([fromBase64(b64)], { type: mime }));
        if (img.current) img.current.src = url;
        if (lastUrl) URL.revokeObjectURL(lastUrl);
        lastUrl = url;
        return;
      }
      if (mime.startsWith("video/")) {
        if (!ms) {
          if (typeof MediaSource === "undefined" || !MediaSource.isTypeSupported(mime)) {
            failed = true;
            onUnsupported(`This browser cannot play the avatar video format "${mime}".`);
            return;
          }
          setKind("video");
          ms = new MediaSource();
          const v = video.current!;
          v.src = URL.createObjectURL(ms);
          ms.addEventListener("sourceopen", () => {
            sb = ms!.addSourceBuffer(mime);
            sb.mode = "sequence";
            sb.addEventListener("updateend", pump);
            pump();
            void v.play().catch(() => {});
          });
        }
        queue.push(fromBase64(b64));
        pump();
      }
    };
    register(sink);
    return () => {
      register(undefined);
      if (lastUrl) URL.revokeObjectURL(lastUrl);
    };
  }, [register, onUnsupported]);

  return (
    <div className="relative aspect-[3/4] h-full max-h-[62vh] w-auto overflow-hidden rounded-[28px] bg-black/40 ring-1 ring-white/10 shadow-2xl shadow-blue-950/60">
      <img ref={img} alt={`${name}, AI tutor (Google Live Avatar video)`} className={`h-full w-full object-cover ${kind === "image" ? "" : "hidden"}`} />
      <video ref={video} muted={muted} playsInline className={`h-full w-full object-cover ${kind === "video" ? "" : "hidden"}`} aria-label={`${name}, AI tutor (Google Live Avatar video)`} />
      {kind === "none" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-sm text-slate-300">
          <span className="h-8 w-8 animate-spin rounded-full border-2 border-cyan-300/30 border-t-cyan-300" />
          Waiting for Google's avatar video…
        </div>
      )}
    </div>
  );
}
