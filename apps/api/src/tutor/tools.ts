import type { Session } from "../sessions/store.ts";
import type { StatementInput } from "../xapi/statements.ts";
import { evaluate } from "./evaluator.ts";
import type { SemanticGrader } from "./llm-grader.ts";
import { XAPI_EXTENSIONS } from "@tutor/shared";

export interface TutorHooks {
  emitXapi(s: Session, input: StatementInput): void;
  onProgress(s: Session): void;
}

/** Function declarations exposed to the AI model (JSON Schema). No solution data is reachable through them. */
export const TOOL_DECLARATIONS = [
  {
    name: "get_hint",
    description:
      "Get the next progressive hint for an exercise when the learner is stuck. Hints are released one at a time. Never invent hints that give away the answer.",
    parametersJsonSchema: {
      type: "object",
      properties: { exerciseId: { type: "string", description: "Exercise id from the course context" } },
      required: ["exerciseId"],
      additionalProperties: false,
    },
  },
  {
    name: "evaluate_answer",
    description:
      "Submit the learner's proposed final answer (in their own words) for server-side evaluation against protected criteria. Call this whenever the learner proposes an answer; never judge correctness yourself.",
    parametersJsonSchema: {
      type: "object",
      properties: {
        exerciseId: { type: "string" },
        learnerAnswer: { type: "string", description: "The learner's answer, verbatim or faithfully paraphrased. Never your own answer." },
        learnerReasoning: { type: "string", description: "How the learner justified the answer, if they did." },
        observedWork: { type: "string", description: "For screen-share reviews: a factual description of the learner's code/work you observed." },
      },
      required: ["exerciseId", "learnerAnswer"],
      additionalProperties: false,
    },
  },
] as const;

const str = (v: unknown, max = 2000) => (typeof v === "string" ? v.slice(0, max) : "");

export class TutorTools {
  constructor(private s: Session, private hooks: TutorHooks, private grader?: SemanticGrader) {}

  private exercise(id: string) {
    return this.s.content.kind === "course" ? this.s.content.course.exercises.find((e) => e.id === id) : undefined;
  }

  focus(exerciseId: string) {
    if (!this.exercise(exerciseId)) return false;
    this.s.activeExerciseId = exerciseId;
    this.hooks.onProgress(this.s);
    return true;
  }

  async execute(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const exerciseId = str(args.exerciseId, 64);
    const ex = this.exercise(exerciseId);
    const state = this.s.exercises.get(exerciseId);
    if (!ex || !state) return { error: "unknown_exercise", validExerciseIds: [...this.s.exercises.keys()] };
    this.s.activeExerciseId = exerciseId;

    if (name === "get_hint") {
      if (state.mastered) return { status: "already_mastered" };
      const limit = Math.min(this.s.config.interaction.maxHintsPerExercise, ex.hints.length);
      if (state.hintsGiven >= limit) {
        return { status: "no_more_hints", instruction: "Ask the learner to explain their current reasoning step by step and build on it." };
      }
      const hint = ex.hints[state.hintsGiven++];
      this.hooks.onProgress(this.s);
      return { status: "ok", hint, hintNumber: state.hintsGiven, hintsRemaining: limit - state.hintsGiven, instruction: "Rephrase the hint as a question." };
    }

    if (name === "evaluate_answer") {
      if (state.mastered) return { status: "already_mastered", instruction: "Move on to the next exercise or deepen understanding." };
      const max = this.s.config.session.maxAttemptsPerExercise;
      if (state.attempts >= max) {
        return { status: "attempt_limit_reached", instruction: "Stop evaluating; review the underlying concept with the learner instead." };
      }
      const answer = str(args.learnerAnswer);
      if (!answer.trim()) return { error: "empty_answer" };
      state.attempts++;
      const input = { answer, reasoning: str(args.learnerReasoning), observedWork: str(args.observedWork, 4000) };
      const r = evaluate(ex, input);
      const threshold = ex.hidden.rubric.masteryThreshold ?? this.s.config.session.masteryThreshold;
      let gradedBy = "deterministic";
      // Optional semantic pass: may only ADD credit for unmet keyword criteria (paraphrases),
      // and is only worth a model call if those criteria could change the mastery decision.
      const criterion = (id: string) => ex.hidden.rubric.criteria.find((c) => c.id === id)!;
      const semanticIds = r.unmet.map((u) => u.id).filter((id) => criterion(id).match.kind === "keywords");
      const reachable = r.raw + semanticIds.reduce((n, id) => n + criterion(id).points, 0);
      if (this.grader && semanticIds.length && r.scaled < threshold && reachable / r.max >= threshold) {
        const extra = await this.grader(ex, semanticIds, [input.answer, input.reasoning, input.observedWork].filter(Boolean).join("\n"));
        if (extra.length) {
          gradedBy = "deterministic+llm";
          for (const id of extra) {
            r.raw += criterion(id).points;
            r.met.push(id);
          }
          r.unmet = r.unmet.filter((u) => !extra.includes(u.id));
          r.scaled = Math.round((r.raw / r.max) * 1000) / 1000;
        }
      }
      const success = r.scaled >= threshold;
      state.bestScaled = Math.max(state.bestScaled, r.scaled);
      const score = { scaled: r.scaled, raw: r.raw, min: 0, max: r.max };
      this.hooks.emitXapi(this.s, {
        verb: "answered",
        exerciseId,
        eventKey: `answered:${exerciseId}:${state.attempts}`,
        result: { score, success, completion: true },
        extensions: { [XAPI_EXTENSIONS.attempt]: state.attempts, [XAPI_EXTENSIONS.hintsUsed]: state.hintsGiven },
      });
      if (success) {
        state.mastered = true;
        this.hooks.emitXapi(this.s, {
          verb: "mastered",
          exerciseId,
          eventKey: `mastered:${exerciseId}`,
          result: { score, success: true, completion: true },
          extensions: { [XAPI_EXTENSIONS.attempt]: state.attempts, [XAPI_EXTENSIONS.hintsUsed]: state.hintsGiven },
        });
      }
      this.hooks.onProgress(this.s);
      return {
        status: success ? "mastered" : r.scaled > 0 ? "partially_correct" : "incorrect",
        scorePercent: Math.round(r.scaled * 100),
        gradedBy,
        attempt: state.attempts,
        feedbackForTutor: r.unmet.map((u) => u.tutorFeedback),
        instruction: success
          ? "Congratulate the learner on their reasoning, ask them to summarise it in one sentence, then propose the next exercise. Do not state an official solution."
          : "Do not reveal or confirm any answer. Use feedbackForTutor to ask ONE guiding question.",
      };
    }
    return { error: "unknown_tool" };
  }
}
