import type { Exercise, RubricMatch } from "@tutor/shared";

const NUMBER_WORDS: Record<string, string> = {
  zero: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9",
  ten: "10", eleven: "11", twelve: "12", thirteen: "13", fourteen: "14", fifteen: "15", sixteen: "16",
  seventeen: "17", eighteen: "18", nineteen: "19", twenty: "20",
  deux: "2", trois: "3", quatre: "4", cinq: "5", sept: "7", huit: "8", neuf: "9", dix: "10", onze: "11",
  douze: "12", treize: "13", quatorze: "14", quinze: "15", seize: "16", vingt: "20",
};

/** Lower-case, strip accents & punctuation, map spoken number words to digits ("ten" → "10"). */
export function normalize(input: string): string {
  return input
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/(\d)\.(\d)/g, "$1\u0000$2")
    .replace(/[^a-z0-9\u0000]+/g, " ")
    .replace(/\u0000/g, ".")
    .split(" ")
    .filter(Boolean)
    .map((w) => NUMBER_WORDS[w] ?? w)
    .join(" ");
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function containsPhrase(normalizedText: string, keyword: string): boolean {
  const prefix = keyword.trim().endsWith("*");
  const k = normalize(keyword.replace(/\*+$/, ""));
  if (!k) return false;
  return new RegExp(`(^| )${escapeRe(k)}${prefix ? "" : "( |$)"}`).test(normalizedText);
}

const numbersIn = (normalizedText: string) => (normalizedText.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
/** "5 or 10" / "5 ou 10" — hedged guesses never count as an answer. */
const isHedged = (normalizedText: string) => /\d+ (or|ou|maybe|peut etre) \d+/.test(normalizedText);

export function matchCriterion(match: RubricMatch, answerNorm: string, fullNorm: string): boolean {
  switch (match.kind) {
    case "number": {
      const nums = numbersIn(answerNorm);
      // The committed answer is the first or last number stated ("10, because i goes 1..4" / "so it prints 10").
      return nums.length > 0 && (nums[0] === match.value || nums[nums.length - 1] === match.value) && !isHedged(answerNorm);
    }
    case "numbers_in_order": {
      if (isHedged(answerNorm)) return false;
      const nums = numbersIn(answerNorm);
      let i = 0;
      for (const n of nums) if (n === match.values[i]) i++;
      return i === match.values.length;
    }
    case "keywords":
      return match.anyOf.filter((k) => containsPhrase(fullNorm, k)).length >= match.minMatches;
  }
}

export interface EvaluationInput {
  answer: string;
  reasoning?: string;
  observedWork?: string;
}

export interface EvaluationResult {
  raw: number;
  max: number;
  scaled: number;
  met: string[];
  unmet: { id: string; tutorFeedback: string }[];
}

/** Deterministic, server-side rubric evaluation. Uses the hidden rubric; never returns the solution. */
export function evaluate(exercise: Exercise, input: EvaluationInput): EvaluationResult {
  const answerNorm = normalize(input.answer);
  const fullNorm = normalize([input.answer, input.reasoning, input.observedWork].filter(Boolean).join(" "));
  let raw = 0;
  let max = 0;
  const met: string[] = [];
  const unmet: EvaluationResult["unmet"] = [];
  for (const c of exercise.hidden.rubric.criteria) {
    max += c.points;
    // For code-review exercises the "answer" may be described in observedWork too.
    const answerScope = exercise.type === "code_review" ? fullNorm : answerNorm;
    if (matchCriterion(c.match, answerScope, fullNorm)) {
      raw += c.points;
      met.push(c.id);
    } else unmet.push({ id: c.id, tutorFeedback: c.tutorFeedback });
  }
  return { raw, max, scaled: max ? Math.round((raw / max) * 1000) / 1000 : 0, met, unmet };
}
