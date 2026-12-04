import { describe, expect, it } from "vitest";
import { Modality } from "@google/genai";
import { CreateSessionRequestSchema } from "@tutor/shared";
import { isAvatarSetupError, resolveAvatar, sessionAvatar } from "../src/avatar/providers.ts";
import { GeminiLiveProvider } from "../src/tutor/providers/gemini.ts";
import { TutorTools } from "../src/tutor/tools.ts";
import { SessionStore } from "../src/sessions/store.ts";
import { toPublicView } from "../src/sessions/public-view.ts";
import type { ProviderSink } from "../src/tutor/providers/types.ts";
import { sessionBody, testEnv } from "./helpers.ts";

const gem = (extra: Record<string, string>) => testEnv({ TUTOR_PROVIDER: "auto", GEMINI_API_KEY: "test-key-not-real", ...extra });
const config = (avatar: Record<string, unknown> = {}) => {
  const b = sessionBody();
  b.config.avatar = { ...b.config.avatar, ...avatar };
  return CreateSessionRequestSchema.parse(b).config;
};
/** Exact close reason returned by the Gemini Developer API on 2026-11-23 (setup-only probe). */
const GOOGLE_DEV_API_REJECTION = `Invalid JSON payload received. Unknown name "avatarName" at 'setup.avatar_config': Cannot find field.`;

describe("avatar provider selection", () => {
  it("never pretends to have Google's avatar: Developer API key → labelled illustrated fallback with the reason", () => {
    const r = resolveAvatar(gem({ GEMINI_LIVE_AVATAR: "true" }), config());
    expect(r.view).toMatchObject({ mode: "illustrated", provider: "local_illustration", label: expect.stringContaining("not a real video") });
    expect(r.view.note).toMatch(/isn't available/);
    expect(r.view.note).not.toMatch(/GEMINI_|Vertex/); // no configuration jargon for learners
    expect(r.provider.liveConfig).toBeUndefined();
  });

  it("selects Google Live Avatar only with the Vertex backend + flag, and adds the documented Live API fields", () => {
    const r = resolveAvatar(gem({ GEMINI_LIVE_AVATAR: "true", GEMINI_BACKEND: "vertex", GOOGLE_CLOUD_PROJECT: "my-proj", GEMINI_LIVE_AVATAR_NAME: "Ben" }), config());
    expect(r.view).toMatchObject({ mode: "google_live_video", provider: "google_live_avatar" });
    expect(r.provider.liveConfig!()).toEqual({ responseModalities: [Modality.VIDEO], avatarConfig: { avatarName: "Ben" } });
    // Host can opt out per session.
    expect(resolveAvatar(gem({ GEMINI_LIVE_AVATAR: "true", GEMINI_BACKEND: "vertex", GOOGLE_CLOUD_PROJECT: "p" }), config({ provider: "local" })).view.mode).toBe("illustrated");
  });

  it("uses a host portrait as a still image only, and validates its path", () => {
    const r = resolveAvatar(gem({}), config({ portraitUrl: "/avatars/tutor.jpg" }));
    expect(r.view).toMatchObject({ mode: "portrait", portraitUrl: "/avatars/tutor.jpg", label: expect.stringContaining("still image") });
    expect(r.view.note).toBeUndefined(); // Google avatar was never requested
    const bad = sessionBody();
    bad.config.avatar.portraitUrl = "https://evil.example.com/x.jpg";
    expect(CreateSessionRequestSchema.safeParse(bad).success).toBe(false);
  });

  it("requires a project for Vertex and keeps credentials server-side", () => {
    expect(() => testEnv({ GEMINI_BACKEND: "vertex", TUTOR_PROVIDER: "auto" })).toThrow(/GOOGLE_CLOUD_PROJECT/);
    const env = gem({ GEMINI_LIVE_AVATAR: "true", GEMINI_BACKEND: "vertex", GOOGLE_CLOUD_PROJECT: "secret-project-id" });
    const store = new SessionStore();
    const s = store.create(env.hosts[0], CreateSessionRequestSchema.parse(sessionBody())).session;
    const view = JSON.stringify(toPublicView(s, env));
    expect(view).not.toContain("secret-project-id");
    expect(view).not.toContain("test-key-not-real");
  });

  it("classifies avatar setup rejections", () => {
    expect(isAvatarSetupError(1007, GOOGLE_DEV_API_REJECTION)).toBe(true);
    expect(isAvatarSetupError(1008, "Permission denied for avatar")).toBe(true);
    expect(isAvatarSetupError(1007, "Invalid JSON payload received. Unknown name \"foo\"")).toBe(false);
    expect(isAvatarSetupError(1006, "avatar")).toBe(false);
  });
});

describe("runtime fallback when Google rejects the avatar", () => {
  it("reconnects without avatarConfig, keeps the voice tutor running, resends the pending input and tells the UI", async () => {
    const env = gem({ GEMINI_LIVE_AVATAR: "true", GEMINI_BACKEND: "vertex", GOOGLE_CLOUD_PROJECT: "p" });
    const store = new SessionStore();
    const s = store.create(env.hosts[0], CreateSessionRequestSchema.parse(sessionBody())).session;
    const connects: any[] = [];
    const sent: any[] = [];
    // Fake Live client: the first (avatar) setup is rejected exactly like Google did; later ones succeed.
    const fakeAi = {
      live: {
        connect: async ({ config, callbacks }: any) => {
          connects.push(config);
          const n = connects.length;
          if (n === 1) setTimeout(() => callbacks.onclose({ code: 1007, reason: GOOGLE_DEV_API_REJECTION }), 5);
          return { sendRealtimeInput: (m: any) => sent.push({ n, ...m }), sendToolResponse() {}, close() {} };
        },
      },
    } as any;
    const events: string[] = [];
    const sink: ProviderSink = {
      audio() {}, avatarFrame() {}, transcript() {}, interrupted() {}, turnComplete() {},
      avatarUnavailable: (r) => events.push(`avatar:${r}`),
      status: (st) => events.push(st),
      error: (code) => events.push(`error:${code}`),
    };
    const log = { info() {}, warn() {}, error() {}, debug() {} } as any;
    const p = new GeminiLiveProvider(s, new TutorTools(s, { emitXapi() {}, onProgress() {} }), sink, env.gemini!, log, sessionAvatar(env, s).provider, fakeAi);
    await p.start(false);
    await new Promise((r) => setTimeout(r, 400));
    p.close();

    expect(connects[0]).toMatchObject({ responseModalities: [Modality.VIDEO], avatarConfig: { avatarName: "Ben" } });
    expect(connects[1].avatarConfig).toBeUndefined();
    expect(connects[1].responseModalities).toEqual([Modality.AUDIO]);
    expect(events.some((e) => e.startsWith("avatar:"))).toBe(true);
    expect(events).not.toContain("error:provider_unavailable");
    expect(sent.filter((m) => m.n === 2 && m.text)).toHaveLength(1); // kickoff resent on the new connection
    // Persisted for the session: a page reload now shows the fallback with the reason.
    expect(sessionAvatar(env, s).view).toMatchObject({ mode: "illustrated", note: expect.stringContaining("unavailable") });
  });
});
