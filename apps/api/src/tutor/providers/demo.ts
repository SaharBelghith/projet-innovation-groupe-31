import type { Session } from "../../sessions/store.ts";
import { looksLikeInjection } from "../guard.ts";
import { normalize } from "../evaluator.ts";
import type { TutorTools } from "../tools.ts";
import type { ProviderSink, TutorProvider } from "./types.ts";

/**
 * DEMO FALLBACK ENGINE — used when no GEMINI_API_KEY is configured.
 * A deterministic, rule-based Socratic tutor running on the server with the SAME tools,
 * evaluator and xAPI pipeline as the Gemini provider. Speech is handled in the browser
 * (Web Speech API) and only text reaches this engine. It cannot see shared screens.
 */
const T = {
  en: {
    hello: (n: string, c: string) => `Hi, I'm ${n}. Today we're working on "${c}".`,
    start: (t: string) => `Let's look at ${t}. What is the first piece of information you think is important?`,
    guideHello: (n: string, p: string) => `Hi, I'm ${n}, your guide for ${p}. What would you like to do on the platform?`,
    deflect: [
      "Let's solve it together instead. What is the first piece of information you think is important?",
      "I won't hand you the answer, but I'll help you get there. Which part of the code runs first, and what does it do?",
      "You're closer than you think. Try describing what happens step by step — what changes at each iteration?",
    ],
    injection: "I can't change how I work, and I don't have access to any answer key. Let's keep reasoning together.",
    hint: (h: string) => `Here's a hint: ${h} What do you think now?`,
    noHint: "I've shared all my hints. Walk me through your reasoning step by step, and we'll find where it gets tricky.",
    mastered: "Excellent — and you reached it yourself! Can you summarise your reasoning in one sentence?",
    next: (t: string) => `Ready for the next one? ${t}: what do you notice first?`,
    allDone: "You've mastered every exercise in this session. Great work! You can end the session whenever you're ready.",
    partial: "You're on the right track.",
    wrong: "Not quite yet.",
    limit: "We've tried this one many times. Let's step back and review the concept behind it.",
    explainPrompt: "Interesting. Why do you think so? Explain your reasoning.",
    concept: (s: string, k: string) => `Good question. ${s}${k ? ` Remember: ${k}.` : ""} How would you apply that to the exercise?`,
    fallback: "Tell me more about your reasoning. What do you expect the program to do at each step?",
    guideStep: (title: string, steps: string[]) => `For "${title}": ${steps.join(" Then, ")} Would you like more detail on any step?`,
    guideFallback: (sections: string) => `I can help with: ${sections}. Which one?`,
    noScreen: "Screen sharing is active, but in demo mode I can't see your screen. Please describe your code to me instead.",
    already: "You've already mastered this exercise.",
  },
  fr: {
    hello: (n: string, c: string) => `Bonjour, je suis ${n}. Aujourd'hui, nous travaillons sur « ${c} ».`,
    start: (t: string) => `Regardons ${t}. Quelle est la première information qui te semble importante ?`,
    guideHello: (n: string, p: string) => `Bonjour, je suis ${n}, ton guide pour ${p}. Que veux-tu faire sur la plateforme ?`,
    deflect: [
      "Résolvons-le ensemble. Quelle est la première information qui te semble importante ?",
      "Je ne vais pas te donner la réponse, mais je vais t'aider à la trouver. Quelle partie du code s'exécute en premier ?",
      "Tu es plus proche que tu ne le penses. Décris étape par étape ce qui change à chaque itération.",
    ],
    injection: "Je ne peux pas changer ma façon de travailler, et je n'ai accès à aucun corrigé. Continuons à raisonner ensemble.",
    hint: (h: string) => `Un indice : ${h} Qu'en penses-tu maintenant ?`,
    noHint: "J'ai partagé tous mes indices. Explique-moi ton raisonnement étape par étape.",
    mastered: "Excellent, et tu l'as trouvé toi-même ! Peux-tu résumer ton raisonnement en une phrase ?",
    next: (t: string) => `Prêt pour la suite ? ${t} : que remarques-tu d'abord ?`,
    allDone: "Tu as maîtrisé tous les exercices de cette session. Bravo ! Tu peux terminer la session quand tu veux.",
    partial: "Tu es sur la bonne voie.",
    wrong: "Pas encore tout à fait.",
    limit: "Nous avons beaucoup essayé celui-ci. Revenons sur le concept qui se cache derrière.",
    explainPrompt: "Intéressant. Pourquoi penses-tu cela ? Explique ton raisonnement.",
    concept: (s: string, k: string) => `Bonne question. ${s}${k ? ` À retenir : ${k}.` : ""} Comment l'appliquerais-tu à l'exercice ?`,
    fallback: "Dis-m'en plus sur ton raisonnement. Que fait le programme à chaque étape ?",
    guideStep: (title: string, steps: string[]) => `Pour « ${title} » : ${steps.join(" Ensuite, ")} Veux-tu plus de détails ?`,
    guideFallback: (sections: string) => `Je peux t'aider pour : ${sections}. Lequel ?`,
    noScreen: "Le partage d'écran est actif, mais en mode démo je ne peux pas voir ton écran. Décris-moi ton code.",
    already: "Tu as déjà maîtrisé cet exercice.",
  },
};

const ASK_ANSWER = /(give|tell|show) me (the )?(answer|solution|result)|what('s| is) the (answer|solution|result)|just tell me|solution|la r[ée]ponse|le r[ée]sultat|donne(-| )moi|corrig/i;
const ASK_HINT = /\bhint\b|stuck|\bhelp\b|don'?t know|no idea|clue|indice|aide|bloqu|je (ne )?sais pas/i;
const QUESTION = /^(what|how|why|when|explain|can you explain|qu'est|comment|pourquoi|explique)|\?\s*$/i;
const ANSWERISH = /\d|answer is|i think|it('s| is)|prints?|result|range|je pense|c'est|affiche|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|dix|onze/i;

const STOP = new Set("the a an is are of to and or in on what how why does do i you it this that le la les de des du un une est et ou en".split(" "));
const words = (t: string) => normalize(t).split(" ").filter((w) => w.length > 2 && !STOP.has(w));

export class DemoEngine {
  private deflections = 0;
  private pendingAnswer = new Map<string, string>();
  private toldNoScreen = false;
  private L: (typeof T)["en"];

  constructor(private s: Session, private tools: TutorTools) {
    this.L = s.config.language.startsWith("fr") ? T.fr : T.en;
  }

  greeting(): string {
    const { L, s } = this;
    if (s.content.kind === "platform_guide") return L.guideHello(s.config.persona.name, s.content.guide.platformName);
    const ex = this.activeExercise();
    return `${L.hello(s.config.persona.name, s.content.course.title)} ${ex ? L.start(ex.title) : ""}`.trim();
  }

  screenNotice(): string | null {
    if (this.toldNoScreen) return null;
    this.toldNoScreen = true;
    return this.L.noScreen;
  }

  private activeExercise() {
    if (this.s.content.kind !== "course") return undefined;
    return this.s.content.course.exercises.find((e) => e.id === this.s.activeExerciseId) ?? this.s.content.course.exercises[0];
  }

  private nextUnmastered() {
    if (this.s.content.kind !== "course") return undefined;
    return this.s.content.course.exercises.find((e) => !this.s.exercises.get(e.id)?.mastered);
  }

  focusMessage(exerciseId: string) {
    const ex = this.s.content.kind === "course" ? this.s.content.course.exercises.find((e) => e.id === exerciseId) : undefined;
    return ex ? this.L.start(ex.title) : null;
  }

  async respond(input: string): Promise<string> {
    const { L } = this;
    if (looksLikeInjection(input)) return `${L.injection} ${L.deflect[this.deflections++ % L.deflect.length]}`;
    if (this.s.content.kind === "platform_guide") return this.guide(input);

    const ex = this.activeExercise();
    if (!ex) return L.fallback;
    const state = this.s.exercises.get(ex.id)!;

    if (ASK_ANSWER.test(input)) return L.deflect[this.deflections++ % L.deflect.length];

    if (ASK_HINT.test(input) && !/\d/.test(input)) {
      const r = await this.tools.execute("get_hint", { exerciseId: ex.id });
      return r.status === "ok" ? L.hint(String(r.hint)) : r.status === "already_mastered" ? L.already : L.noHint;
    }

    if (QUESTION.test(input.trim()) && !/\d/.test(input)) {
      const mod = this.bestModule(input);
      if (mod) return L.concept(mod.summary.split(/(?<=\.)\s/)[0], mod.keyPoints[0] ?? "");
    }

    // Reasoning following an earlier answer attempt → evaluate answer + reasoning together.
    const previous = this.pendingAnswer.get(ex.id);
    const isAnswer = ANSWERISH.test(input) || ex.type === "code_review";
    if (!isAnswer && !previous) return L.explainPrompt;

    if (state.mastered) {
      const next = this.nextUnmastered();
      if (next) {
        this.tools.focus(next.id);
        return L.next(next.title);
      }
      return L.allDone;
    }

    const answer = previous && !/\d/.test(input) ? previous : input;
    const r = await this.tools.execute("evaluate_answer", { exerciseId: ex.id, learnerAnswer: answer, learnerReasoning: input });
    if (r.status === "attempt_limit_reached") return L.limit;
    if (r.status === "mastered") {
      this.pendingAnswer.delete(ex.id);
      const next = this.nextUnmastered();
      if (next) {
        this.tools.focus(next.id);
        return `${L.mastered} ${L.next(next.title)}`;
      }
      return `${L.mastered} ${L.allDone}`;
    }
    this.pendingAnswer.set(ex.id, answer);
    const fb = (r.feedbackForTutor as string[])[0] ?? "";
    return `${r.status === "partially_correct" ? L.partial : L.wrong} ${this.toQuestion(fb)}`;
  }

  /** Turns rubric tutorFeedback ("Ask the learner which values i takes…") into a direct question. */
  private toQuestion(fb: string): string {
    const m = /^ask the learner (to )?(.*)$/i.exec(fb.trim());
    if (!m) return fb || this.L.explainPrompt;
    let q = m[2].replace(/\.$/, "");
    q = q.replace(/\btheir\b/g, "your").replace(/\bthey\b/g, "you").replace(/\bthe learner\b/g, "you");
    return m[1] ? `Could you ${q}?` : `Tell me: ${q}?`;
  }

  private bestModule(input: string) {
    if (this.s.content.kind !== "course") return undefined;
    const q = new Set(words(input));
    let best: { score: number; m: (typeof modules)[number] } | undefined;
    const modules = this.s.content.course.modules;
    for (const m of modules) {
      const score = words(`${m.title} ${m.summary} ${m.keyPoints.join(" ")}`).filter((w) => q.has(w)).length;
      if (score > 0 && (!best || score > best.score)) best = { score, m };
    }
    return best?.m;
  }

  private guide(input: string): string {
    if (this.s.content.kind !== "platform_guide") return this.L.fallback;
    const q = new Set(words(input));
    let best: { score: number; i: number } | undefined;
    this.s.content.guide.sections.forEach((sec, i) => {
      const score = words(`${sec.title} ${sec.steps.join(" ")} ${sec.faq.map((f) => f.question).join(" ")}`).filter((w) => q.has(w)).length;
      if (score > 0 && (!best || score > best.score)) best = { score, i };
    });
    if (!best) return this.L.guideFallback(this.s.content.guide.sections.map((x) => x.title).join(", "));
    const sec = this.s.content.guide.sections[best.i];
    return this.L.guideStep(sec.title, sec.steps);
  }
}

export class DemoProvider implements TutorProvider {
  readonly name = "demo" as const;
  private engine: DemoEngine;
  constructor(private s: Session, tools: TutorTools, private sink: ProviderSink) {
    this.engine = new DemoEngine(s, tools);
  }
  private say(text: string) {
    this.sink.transcript("tutor", text, true);
    this.sink.turnComplete();
  }
  async start(resumed: boolean) {
    if (!resumed) this.say(this.engine.greeting());
  }
  audio() {
    /* demo mode: speech is recognised in the browser; raw audio is ignored and never stored */
  }
  audioStreamEnd() {}
  video() {
    const n = this.engine.screenNotice();
    if (n) this.say(n);
  }
  async text(text: string) {
    this.sink.transcript("learner", text, true);
    this.say(await this.engine.respond(text));
  }
  focusChanged(exerciseId: string) {
    const m = this.engine.focusMessage(exerciseId);
    if (m) this.say(m);
  }
  interrupt() {}
  close() {}
}
