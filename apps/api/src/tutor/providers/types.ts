export interface ProviderSink {
  audio(base64Pcm24k: string): void;
  avatarFrame(mimeType: string, data: string): void;
  /** The real-time video avatar is unavailable for this session (UI switches to its labelled fallback). */
  avatarUnavailable(reason: string): void;
  transcript(role: "learner" | "tutor", text: string, final: boolean): void;
  interrupted(): void;
  turnComplete(): void;
  status(state: "reconnecting_provider" | "provider_ready"): void;
  error(code: string, message: string, fatal: boolean): void;
}

/** Adapter isolating the AI engine (Gemini Live, or the local demo engine). */
export interface TutorProvider {
  readonly name: "gemini" | "demo";
  start(resumed: boolean): Promise<void>;
  audio(base64Pcm16k: string): void;
  audioStreamEnd(): void;
  video(base64Jpeg: string): void;
  text(text: string): void;
  focusChanged(exerciseId: string): void;
  interrupt(): void;
  close(): void;
}
