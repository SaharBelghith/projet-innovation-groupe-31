import type { PublicSessionView } from "@tutor/shared";
import type { AppEnv } from "../env.ts";
import type { Session } from "./store.ts";
import { sessionAvatar } from "../avatar/providers.ts";

/**
 * Explicit allow-list projection of a session for the learner's browser.
 * Solutions, rubrics, hints text, callback URL, host data and tokens are never copied.
 */
export function toPublicView(s: Session, env: AppEnv): PublicSessionView {
  const { config, content } = s;
  const view: PublicSessionView = {
    sessionId: s.id,
    mode: config.mode,
    language: config.language,
    persona: { name: config.persona.name, role: config.persona.role, tone: config.persona.tone },
    interaction: {
      voice: config.interaction.voice,
      text: config.interaction.text,
      screenShare: config.interaction.screenShare,
      camera: config.interaction.camera,
    },
    // The demo engine has no video avatar; Google's avatar is only possible with the Gemini provider.
    avatar: sessionAvatar(env, s).view,
    provider: env.provider,
    expiresAt: new Date(s.expiresAt).toISOString(),
  };
  if (content.kind === "course") {
    const c = content.course;
    view.course = {
      title: c.title,
      description: c.description,
      objectives: [...c.objectives],
      modules: c.modules.map((m) => ({ id: m.id, title: m.title, summary: m.summary })),
      exercises: c.exercises.map((e) => ({
        id: e.id,
        title: e.title,
        prompt: e.prompt,
        type: e.type,
        difficulty: e.difficulty,
        hintsAvailable: Math.min(e.hints.length, config.interaction.maxHintsPerExercise),
      })),
    };
  } else {
    const g = content.guide;
    view.guide = {
      platformName: g.platformName,
      title: g.title,
      description: g.description,
      sections: g.sections.map((x) => ({ id: x.id, title: x.title })),
    };
  }
  return view;
}
