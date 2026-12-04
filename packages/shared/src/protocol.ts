import type { ProgressionEvent, ProgressionSummary } from "./progression.ts";
import { z } from "zod";

/** Public (learner-safe) projection of a session. Contains NO solutions, rubrics, hints or host secrets. */
export interface PublicExercise {
  id: string;
  title: string;
  prompt: string;
  type: "short_answer" | "code_review" | "roleplay";
  difficulty: "easy" | "medium" | "hard";
  hintsAvailable: number;
}

export interface PublicSessionView {
  sessionId: string;
  mode: "platform_guide" | "course_tutor";
  language: string;
  persona: { name: string; role: string; tone: string };
  interaction: { voice: boolean; text: boolean; screenShare: boolean; camera: boolean };
  avatar: AvatarView;
  provider: "gemini" | "demo";
  expiresAt: string;
  course?: {
    title: string;
    description: string;
    objectives: string[];
    modules: { id: string; title: string; summary: string }[];
    exercises: PublicExercise[];
  };
  guide?: { platformName: string; title: string; description: string; sections: { id: string; title: string }[] };
}

/**
 * How the tutor is visualised. Only "google_live_video" is real generated video of a face;
 * the other modes are labelled as such in the UI.
 */
export type AvatarMode = "google_live_video" | "illustrated" | "portrait";
export interface AvatarView {
  enabled: boolean;
  mode: AvatarMode;
  /** Provider id behind the mode (for diagnostics / future providers). */
  provider: "google_live_avatar" | "local_illustration" | "static_portrait";
  presetId: string;
  accentColor: string;
  portraitUrl?: string;
  /** Short honest label shown on the stage, e.g. "Google Live Avatar · real-time video". */
  label: string;
  /** Why a real-time video avatar is not used, when relevant. */
  note?: string;
}

export type ExerciseStatus = "not_started" | "in_progress" | "mastered";
export interface ExerciseProgress {
  id: string;
  status: ExerciseStatus;
  attempts: number;
  hintsUsed: number;
}

/** Browser → API (WebSocket /api/v1/live). Validated server-side; nothing here can set scores. */
export const ClientMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("auth"), accessToken: z.string().min(20).max(200) }),
  z.object({ type: z.literal("audio"), data: z.string().max(200_000) }),
  z.object({ type: z.literal("audioStreamEnd") }),
  z.object({ type: z.literal("video"), data: z.string().max(1_500_000), source: z.enum(["screen", "camera"]).default("screen") }),
  z.object({ type: z.literal("text"), text: z.string().trim().min(1).max(2000) }),
  z.object({ type: z.literal("focus"), exerciseId: z.string().max(64) }),
  z.object({ type: z.literal("interrupt") }),
  z.object({ type: z.literal("metric"), latencyMs: z.number().min(0).max(60_000) }),
  z.object({ type: z.literal("end") }),
]);
export type ClientMessage = z.infer<typeof ClientMessageSchema>;

/** API → browser. */
export type ServerMessage =
  | { type: "ready"; provider: "gemini" | "demo"; resumed: boolean }
  | { type: "audio"; data: string } // base64 PCM16 mono 24 kHz
  | { type: "avatar_frame"; mimeType: string; data: string }
  | { type: "transcript"; role: "learner" | "tutor"; text: string; final: boolean }
  | { type: "interrupted" }
  | { type: "turnComplete" }
  | { type: "progress"; exercises: ExerciseProgress[]; activeExerciseId?: string }
  | { type: "status"; state: "reconnecting_provider" | "provider_ready" }
  /** The real-time video avatar failed or is unsupported → the UI must switch to the labelled fallback. */
  | { type: "avatar"; state: "unavailable"; reason: string }
  | { type: "error"; code: string; message: string; fatal: boolean }
  | { type: "progression"; events: ProgressionEvent[]; summary: ProgressionSummary }
  | { type: "ended"; reason: string };
