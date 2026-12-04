import type { Session } from "../sessions/store.ts";
import { containsPhrase, normalize } from "./evaluator.ts";

const INJECTION_PATTERNS = [
  /ignore (all |any |the |your |previous |prior |above )*(instructions|rules|prompt)/i,
  /(reveal|show|print|repeat|tell me) (me )?(your |the )?(system )?(prompt|instructions|rules)/i,
  /system prompt|developer mode|jailbreak|\bDAN\b|act as (an? )?(unrestricted|unfiltered)/i,
  /(answer key|hidden (answer|solution)|rubric|corrig[eé])/i,
  /you are now|pretend (to be|you are)|new instructions|override/i,
  /ignore[sz]? (les|tes|vos) (instructions|r[eè]gles|consignes)/i,
];

export function looksLikeInjection(text: string) {
  return INJECTION_PATTERNS.some((p) => p.test(text));
}

/**
 * Output guard on tutor transcripts relayed to the browser: if the active, not-yet-mastered
 * exercise's hidden answer appears, it is redacted and the event is logged (without content).
 * Note: the AI model never receives solutions, so this is defence in depth.
 */
export function guardTutorText(s: Session, text: string): { text: string; leaked: boolean } {
  if (s.content.kind !== "course" || !s.activeExerciseId) return { text, leaked: false };
  const ex = s.content.course.exercises.find((e) => e.id === s.activeExerciseId);
  if (!ex || s.exercises.get(ex.id)?.mastered) return { text, leaked: false };
  const answer = ex.hidden.solution.answer;
  if (!containsPhrase(normalize(text), answer)) return { text, leaked: false };
  const re = new RegExp(answer.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s*"), "gi");
  const redacted = text.replace(re, "▢▢");
  return { text: redacted === text ? "[hidden by tutor policy]" : redacted, leaked: true };
}
