import { Modality, type LiveConnectConfig } from "@google/genai";
import type { AvatarMode, AvatarView, TutorConfig } from "@tutor/shared";
import type { AppEnv } from "../env.ts";

/**
 * Provider-independent avatar layer. The AI tutor (voice, pedagogy, tools) is unchanged; an
 * AvatarProvider only decides how the tutor is *shown*, and — for model-rendered avatars — which
 * extra Live API options are needed. Credentials never leave the backend.
 */
export interface AvatarProvider {
  readonly id: AvatarView["provider"];
  readonly mode: AvatarMode;
  /** Honest, user-facing label rendered on the stage. */
  readonly label: string;
  /** Extra Live API setup for avatars rendered by the AI service itself (undefined = none). */
  liveConfig?(): Pick<LiveConnectConfig, "responseModalities" | "avatarConfig">;
}

export interface Capability {
  ok: boolean;
  /** Technical reason (server logs / docs). */
  reason?: string;
}

/** Learner-facing explanation (no configuration jargon). */
export const NO_GOOGLE_AVATAR_NOTE =
  "Google's real-time video avatar isn't available on this platform yet, so an illustrated avatar is shown. The tutor's voice is generated live by Gemini.";

/**
 * Google Live Avatar (Gemini 3.8 Live, Gemini Enterprise). Documented only for the Vertex AI /
 * Gemini Enterprise Agent Platform Live API (OAuth, Google Cloud project):
 * https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/live-api/configure-live-avatars
 * Verified 2026-11-23: the Gemini Developer API (AI Studio key) rejects `avatar_config` with
 * close 1007 "Unknown name "avatarName" at 'setup.avatar_config'".
 */
export class GoogleAvatarProvider implements AvatarProvider {
  readonly id = "google_live_avatar" as const;
  readonly mode = "google_live_video" as const;
  readonly label = "Google Live Avatar · real-time video";
  constructor(private avatarName: string) {}

  static capability(env: AppEnv): Capability {
    const g = env.gemini;
    if (!g) return { ok: false, reason: "The Gemini Live provider is not configured." };
    if (!g.liveAvatar) return { ok: false, reason: "Google Live Avatar is not enabled on this server (GEMINI_LIVE_AVATAR=false)." };
    if (g.backend !== "vertex")
      return {
        ok: false,
        reason: "Google Live Avatar requires the Vertex AI backend (GEMINI_BACKEND=vertex) with Gemini Enterprise access; the Gemini Developer API key does not support it.",
      };
    return { ok: true };
  }

  liveConfig() {
    // Per Google's docs: response modality VIDEO + avatar_config.avatar_name (prebuilt avatar, e.g. "Ben").
    return { responseModalities: [Modality.VIDEO], avatarConfig: { avatarName: this.avatarName } };
  }
}

/** Local animated illustration (SVG). Not a real face; its mouth follows the voice volume, not phonemes. */
export class IllustratedAvatarProvider implements AvatarProvider {
  readonly id = "local_illustration" as const;
  readonly mode = "illustrated" as const;
  readonly label = "Illustrated avatar · not a real video";
}

/** Host-supplied still photo. Never animated (no simulated lip-sync on a real face). */
export class PortraitAvatarProvider implements AvatarProvider {
  readonly id = "static_portrait" as const;
  readonly mode = "portrait" as const;
  readonly label = "Photo · still image, not a live video";
  constructor(readonly url: string) {}
}

/** Picks the avatar for a session: Google real-time video when available, else the labelled fallback. */
export function resolveAvatar(env: AppEnv, config: TutorConfig): { provider: AvatarProvider; view: AvatarView } {
  const a = config.avatar;
  const wantsGoogle = a.enabled && a.provider !== "local";
  const google = GoogleAvatarProvider.capability(env);
  const fallback: AvatarProvider = a.portraitUrl ? new PortraitAvatarProvider(a.portraitUrl) : new IllustratedAvatarProvider();
  const provider: AvatarProvider = wantsGoogle && google.ok ? new GoogleAvatarProvider(env.gemini!.liveAvatarName ?? "Ben") : fallback;
  // Explain why there is no real-time video when it was asked for (host config or server flag).
  const askedForGoogle = a.provider === "google_live_avatar" || !!env.gemini?.liveAvatar;
  const note = provider.mode !== "google_live_video" && askedForGoogle && !google.ok ? NO_GOOGLE_AVATAR_NOTE : undefined;
  return {
    provider,
    view: {
      enabled: a.enabled,
      mode: provider.mode,
      provider: provider.id,
      presetId: a.presetId,
      accentColor: a.accentColor,
      ...(a.portraitUrl ? { portraitUrl: a.portraitUrl } : {}),
      label: provider.label,
      ...(note ? { note } : {}),
    },
  };
}

/** Avatar for a live session, honouring a runtime downgrade (Google avatar rejected/failed earlier in this session). */
export function sessionAvatar(env: AppEnv, s: { config: TutorConfig; avatarUnavailable?: string }) {
  const r = resolveAvatar(env, s.config);
  if (!s.avatarUnavailable || r.provider.mode !== "google_live_video") return r;
  const p = fallbackAvatar(s.config);
  return { provider: p, view: { ...r.view, mode: p.mode, provider: p.id, label: p.label, note: s.avatarUnavailable } };
}

/** Fallback provider used when Google rejects or fails the avatar at runtime. */
export function fallbackAvatar(config: TutorConfig): AvatarProvider {
  return config.avatar.portraitUrl ? new PortraitAvatarProvider(config.avatar.portraitUrl) : new IllustratedAvatarProvider();
}

/** A Live API close caused by the avatar setup (unsupported field, no access) rather than the network. */
export function isAvatarSetupError(code?: number, reason?: string) {
  return (code === 1007 || code === 1008) && /avatar/i.test(reason ?? "");
}
