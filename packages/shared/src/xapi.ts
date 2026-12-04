import { z } from "zod";

/** xAPI 1.0.3 statement subset used by the tutor (validated on both emitter and receiver). */
export const XAPI_VERSION = "1.0.3";

export const VERBS = {
  launched: { id: "http://adlnet.gov/expapi/verbs/launched", display: { "en-US": "launched" } },
  answered: { id: "http://adlnet.gov/expapi/verbs/answered", display: { "en-US": "answered" } },
  mastered: { id: "http://adlnet.gov/expapi/verbs/mastered", display: { "en-US": "mastered" } },
  completed: { id: "http://adlnet.gov/expapi/verbs/completed", display: { "en-US": "completed" } },
} as const;
export type VerbKey = keyof typeof VERBS;

export const ACTIVITY_TYPES = {
  course: "http://adlnet.gov/expapi/activities/course",
  interaction: "http://adlnet.gov/expapi/activities/cmi.interaction",
} as const;

export const XAPI_EXTENSIONS = {
  sessionId: "https://mobiletic.example/xapi/extensions/tutor-session-id",
  mode: "https://mobiletic.example/xapi/extensions/tutor-mode",
  attempt: "https://mobiletic.example/xapi/extensions/attempt",
  hintsUsed: "https://mobiletic.example/xapi/extensions/hints-used",
} as const;

const iri = z.string().regex(/^https?:\/\/[^\s]+$/);
const langMap = z.record(z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/), z.string());
// ISO 8601 duration (xAPI result.duration)
const isoDuration = z.string().regex(/^P(?!$)(\d+Y)?(\d+M)?(\d+W)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+(\.\d+)?S)?)?$/);

const activityRef = z.object({ objectType: z.literal("Activity"), id: iri }).strict();

export const XapiStatementSchema = z
  .object({
    id: z.uuid(),
    actor: z
      .object({
        objectType: z.literal("Agent"),
        account: z.object({ homePage: iri, name: z.string().min(1).max(128) }).strict(),
      })
      .strict(),
    verb: z.object({ id: z.enum(Object.values(VERBS).map((v) => v.id) as [string, ...string[]]), display: langMap }).strict(),
    object: z
      .object({
        objectType: z.literal("Activity"),
        id: iri,
        definition: z
          .object({ name: langMap.optional(), description: langMap.optional(), type: iri.optional() })
          .strict()
          .optional(),
      })
      .strict(),
    result: z
      .object({
        score: z
          .object({
            scaled: z.number().min(-1).max(1).optional(),
            raw: z.number().optional(),
            min: z.number().optional(),
            max: z.number().optional(),
          })
          .strict()
          .refine((s) => s.raw === undefined || ((s.min ?? -Infinity) <= s.raw && s.raw <= (s.max ?? Infinity)), "raw must be within [min,max]")
          .optional(),
        success: z.boolean().optional(),
        completion: z.boolean().optional(),
        duration: isoDuration.optional(),
      })
      .strict()
      .optional(),
    context: z
      .object({
        registration: z.uuid(),
        platform: z.string().max(100),
        language: z.string().optional(),
        contextActivities: z.object({ parent: z.array(activityRef).optional(), grouping: z.array(activityRef).optional() }).strict().optional(),
        extensions: z.record(iri, z.unknown()).optional(),
      })
      .strict(),
    timestamp: z.iso.datetime({ offset: true }),
    version: z.literal(XAPI_VERSION),
  })
  .strict();

export type XapiStatement = z.infer<typeof XapiStatementSchema>;

export function verbKeyOf(verbId: string): VerbKey | undefined {
  return (Object.keys(VERBS) as VerbKey[]).find((k) => VERBS[k].id === verbId);
}
