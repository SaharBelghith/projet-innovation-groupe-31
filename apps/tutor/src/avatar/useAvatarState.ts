import { useCallback, useState } from "react";
import type { AvatarMode, AvatarView } from "@tutor/shared";

export type TutorActivity = "idle" | "listening" | "thinking" | "speaking";
export type Connection = "connecting" | "live" | "reconnecting" | "offline";

export const FALLBACK_LABEL: Record<Exclude<AvatarMode, "google_live_video">, string> = {
  illustrated: "Illustrated avatar · not a real video",
  portrait: "Photo · still image, not a live video",
};

/**
 * AvatarState manager: the server-chosen avatar (session view) + runtime downgrades.
 * A downgrade happens when the server reports the Google avatar unavailable, when frames arrive in a
 * format this browser can't play, or when the tutor speaks but no video frames arrive. The UI then
 * shows the labelled fallback — never a pretend video.
 */
export function useAvatarState(view: AvatarView | undefined) {
  const [unavailable, setUnavailable] = useState<string>();
  const markUnavailable = useCallback((reason: string) => setUnavailable((u) => u ?? reason), []);

  const requested = view?.mode ?? "illustrated";
  const mode: AvatarMode = requested === "google_live_video" && unavailable ? (view?.portraitUrl ? "portrait" : "illustrated") : requested;
  const label = mode === "google_live_video" ? (view?.label ?? "Google Live Avatar · real-time video") : mode === requested && view ? view.label : FALLBACK_LABEL[mode];
  return { mode, label, note: unavailable ?? view?.note, isRealVideo: mode === "google_live_video", markUnavailable };
}
