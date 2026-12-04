import { z } from "zod";

/**
 * Configuration JSON + Content JSON schemas (single source of truth).
 * JSON Schema files in /docs/schemas are generated from these with `npm run schemas`.
 */

const iri = z
  .string()
  .max(512)
  .regex(/^https?:\/\/[^\s]+$/, "must be an absolute http(s) IRI");
const ident = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/, "invalid identifier");
const text = (max: number) => z.string().trim().min(1).max(max);

/** Pseudonymous opaque learner id. No '@', no spaces → e-mails / real names are rejected. */
export const LearnerIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{8,128}$/, "learnerId must be an opaque pseudonymous identifier (8-128 chars of [A-Za-z0-9_-])");

// ───────────────────────────── Configuration JSON ─────────────────────────────

export const PersonaSchema = z
  .object({
    name: text(60),
    role: text(120).default("AI tutor"),
    tone: z.enum(["friendly", "formal", "encouraging"]).default("friendly"),
    description: z.string().max(600).optional(),
  })
  .strict();

export const InteractionSchema = z
  .object({
    voice: z.boolean().default(true),
    text: z.boolean().default(true),
    screenShare: z.boolean().default(true),
    /** Learner webcam frames (≈1 fps, never stored) sent to the AI. Off unless the host enables it. */
    camera: z.boolean().default(false),
    socraticStrictness: z.enum(["strict", "balanced"]).default("strict"),
    maxHintsPerExercise: z.number().int().min(0).max(10).default(3),
    roleplay: z
      .object({
        enabled: z.boolean(),
        scenario: z.string().max(1000).optional(),
        tutorRole: text(120).optional(),
        learnerRole: text(120).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const AvatarSettingsSchema = z
  .object({
    enabled: z.boolean().default(true),
    /** "google_live_avatar" is only used when the server has Live Avatar enabled; otherwise the local renderer is used. */
    provider: z.enum(["auto", "google_live_avatar", "local"]).default("auto"),
    presetId: ident.default("mira"),
    accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#7C3AED"),
    /**
     * Optional professional portrait shown when no real-time video avatar is available.
     * Same-origin file served by the tutor app (CSP img-src 'self'), e.g. "/avatars/tutor.jpg".
     * Shown as a still photo — it is never animated (no simulated lip-sync on a real face).
     */
    portraitUrl: z
      .string()
      .regex(/^\/avatars\/[A-Za-z0-9_-]{1,64}\.(png|jpe?g|webp)$/, 'must be a file under the tutor app\'s /avatars/ folder, e.g. "/avatars/tutor.jpg"')
      .optional(),
  })
  .strict();

export const SessionSettingsSchema = z
  .object({
    maxDurationMinutes: z.number().int().min(5).max(120).default(30),
    launchTtlSeconds: z.number().int().min(30).max(600).default(120),
    masteryThreshold: z.number().min(0.5).max(1).default(0.8),
    maxAttemptsPerExercise: z.number().int().min(1).max(50).default(10),
  })
  .strict();

export const TutorConfigSchema = z
  .object({
    schemaVersion: z.literal("1.0"),
    mode: z.enum(["platform_guide", "course_tutor"]),
    language: z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/, "BCP-47 language tag, e.g. en-US"),
    persona: PersonaSchema,
    interaction: InteractionSchema.prefault({}),
    avatar: AvatarSettingsSchema.prefault({}),
    activities: z
      .object({
        /** Stable xAPI activity IRI for the course / guide. */
        courseActivityId: iri,
        /** exerciseId (from content JSON) → stable xAPI activity IRI. */
        exerciseActivityIds: z.record(ident, iri).default({}),
      })
      .strict(),
    callback: z.object({ url: iri }).strict(),
    session: SessionSettingsSchema.prefault({}),
  })
  .strict();

// ─────────────────────────────── Content JSON ────────────────────────────────

export const RubricMatchSchema = z.discriminatedUnion("kind", [
  /** The first or last number stated in the learner's answer equals `value` (hedged answers like "5 or 10" never match). */
  z.object({ kind: z.literal("number"), value: z.number() }).strict(),
  /** The numbers stated in the learner's answer contain `values` in order. */
  z.object({ kind: z.literal("numbers_in_order"), values: z.array(z.number()).min(1).max(10) }).strict(),
  /** At least `minMatches` keywords appear (accent/case-insensitive; trailing `*` = prefix). */
  z
    .object({
      kind: z.literal("keywords"),
      anyOf: z.array(text(80)).min(1).max(40),
      minMatches: z.number().int().min(1).default(1),
    })
    .strict(),
]);

export const RubricCriterionSchema = z
  .object({
    id: ident,
    description: text(300),
    points: z.number().int().min(1).max(100),
    match: RubricMatchSchema,
    /** Guidance the tutor may say when the criterion is NOT met. Must not contain the answer. */
    tutorFeedback: text(300),
  })
  .strict();

export const ExerciseSchema = z
  .object({
    id: ident,
    title: text(120),
    prompt: text(4000),
    type: z.enum(["short_answer", "code_review", "roleplay"]),
    /** Used by the progression system (hard exercises earn more XP; adaptive challenges). */
    difficulty: z.enum(["easy", "medium", "hard"]).default("medium"),
    /** Concept tags. Mastering a concept for the first time earns concept XP. Defaults to the exercise id. */
    concepts: z.array(ident).max(10).default([]),
    /** Progressive hints, released one at a time by the server. */
    hints: z.array(text(400)).max(10).default([]),
    /** PRIVATE — never leaves the backend, never sent to the AI model. */
    hidden: z
      .object({
        solution: z.object({ answer: text(500), explanation: z.string().max(2000).default("") }).strict(),
        rubric: z
          .object({
            criteria: z.array(RubricCriterionSchema).min(1).max(20),
            masteryThreshold: z.number().min(0.5).max(1).optional(),
          })
          .strict(),
      })
      .strict(),
  })
  .strict();

export const ModuleSchema = z
  .object({
    id: ident,
    title: text(120),
    summary: text(2000),
    keyPoints: z.array(text(300)).max(20).default([]),
  })
  .strict();

export const CourseContentSchema = z
  .object({
    schemaVersion: z.literal("1.0"),
    kind: z.literal("course"),
    course: z
      .object({
        title: text(160),
        description: text(2000),
        objectives: z.array(text(300)).min(1).max(20),
        modules: z.array(ModuleSchema).max(30).default([]),
        exercises: z.array(ExerciseSchema).max(30).default([]),
      })
      .strict(),
  })
  .strict();

export const PlatformGuideContentSchema = z
  .object({
    schemaVersion: z.literal("1.0"),
    kind: z.literal("platform_guide"),
    guide: z
      .object({
        platformName: text(80),
        title: text(160),
        description: text(2000),
        sections: z
          .array(
            z
              .object({
                id: ident,
                title: text(120),
                steps: z.array(text(400)).min(1).max(20),
                faq: z.array(z.object({ question: text(300), answer: text(1000) }).strict()).max(20).default([]),
              })
              .strict(),
          )
          .min(1)
          .max(30),
      })
      .strict(),
  })
  .strict();

export const TutorContentSchema = z.discriminatedUnion("kind", [CourseContentSchema, PlatformGuideContentSchema]);

// ─────────────────────────────── Session request ─────────────────────────────

/** IANA time zone (e.g. "Europe/Paris"), used for daily streaks and challenge periods. */
export const TimeZoneSchema = z
  .string()
  .max(64)
  .refine((tz) => {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, "must be a valid IANA time zone");

export const CreateSessionRequestSchema = z
  .object({
    learnerId: LearnerIdSchema,
    /** Learner's configured time zone (optional, defaults to the learner's last known zone, then UTC). */
    learnerTimezone: TimeZoneSchema.optional(),
    config: TutorConfigSchema,
    content: TutorContentSchema,
  })
  .strict()
  .superRefine((req, ctx) => {
    const expectedKind = req.config.mode === "course_tutor" ? "course" : "platform_guide";
    if (req.content.kind !== expectedKind) {
      ctx.addIssue({ code: "custom", path: ["content", "kind"], message: `mode "${req.config.mode}" requires content.kind "${expectedKind}"` });
    }
    if (req.content.kind === "course") {
      const seen = new Set<string>();
      req.content.course.exercises.forEach((ex, i) => {
        if (seen.has(ex.id)) ctx.addIssue({ code: "custom", path: ["content", "course", "exercises", i, "id"], message: "duplicate exercise id" });
        seen.add(ex.id);
        if (!req.config.activities.exerciseActivityIds[ex.id]) {
          ctx.addIssue({
            code: "custom",
            path: ["config", "activities", "exerciseActivityIds", ex.id],
            message: "every exercise needs a stable activity IRI",
          });
        }
      });
    }
  });

export type TutorConfig = z.infer<typeof TutorConfigSchema>;
export type TutorConfigInput = z.input<typeof TutorConfigSchema>;
export type TutorContent = z.infer<typeof TutorContentSchema>;
export type CourseContent = z.infer<typeof CourseContentSchema>;
export type PlatformGuideContent = z.infer<typeof PlatformGuideContentSchema>;
export type Exercise = z.infer<typeof ExerciseSchema>;
export type RubricMatch = z.infer<typeof RubricMatchSchema>;
export type CreateSessionRequest = z.infer<typeof CreateSessionRequestSchema>;
