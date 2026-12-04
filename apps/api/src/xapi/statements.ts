import {
  ACTIVITY_TYPES,
  VERBS,
  XAPI_EXTENSIONS,
  XAPI_VERSION,
  XapiStatementSchema,
  type VerbKey,
  type XapiStatement,
} from "@tutor/shared";
import { deterministicUuid } from "../security.ts";
import type { Session } from "../sessions/store.ts";

export interface StatementInput {
  verb: VerbKey;
  /** Exercise id, or undefined for the course / guide activity. */
  exerciseId?: string;
  result?: XapiStatement["result"];
  /** Dedupe key component, unique per logical event inside the session. */
  eventKey: string;
  extensions?: Record<string, unknown>;
  timestamp?: Date;
}

function lang(s: Session) {
  return s.config.language;
}

function activityName(s: Session, exerciseId?: string) {
  if (s.content.kind === "course") {
    if (exerciseId) return s.content.course.exercises.find((e) => e.id === exerciseId)?.title ?? exerciseId;
    return s.content.course.title;
  }
  return s.content.guide.title;
}

/** Builds and validates (xAPI 1.0.3) a statement server-side. Throws if invalid. */
export function buildStatement(s: Session, input: StatementInput): XapiStatement {
  const courseId = s.config.activities.courseActivityId;
  const objectId = input.exerciseId ? s.config.activities.exerciseActivityIds[input.exerciseId] : courseId;
  if (!objectId) throw new Error(`No activity IRI for exercise ${input.exerciseId}`);
  const statement: XapiStatement = {
    id: deterministicUuid(`${s.host.id}|${s.id}|${input.eventKey}`),
    actor: { objectType: "Agent", account: { homePage: s.host.homePage, name: s.learnerId } },
    verb: { id: VERBS[input.verb].id, display: { ...VERBS[input.verb].display } },
    object: {
      objectType: "Activity",
      id: objectId,
      definition: {
        name: { [lang(s)]: activityName(s, input.exerciseId) },
        type: input.exerciseId ? ACTIVITY_TYPES.interaction : ACTIVITY_TYPES.course,
      },
    },
    ...(input.result ? { result: input.result } : {}),
    context: {
      registration: s.id,
      platform: "Mobiletic AI Video Tutor",
      language: lang(s),
      ...(input.exerciseId ? { contextActivities: { parent: [{ objectType: "Activity" as const, id: courseId }] } } : {}),
      extensions: { [XAPI_EXTENSIONS.sessionId]: s.id, [XAPI_EXTENSIONS.mode]: s.config.mode, ...(input.extensions ?? {}) },
    },
    timestamp: (input.timestamp ?? new Date()).toISOString(),
    version: XAPI_VERSION,
  };
  return XapiStatementSchema.parse(statement);
}

/** ISO-8601 duration from milliseconds (e.g. PT4M12S). */
export function isoDuration(ms: number) {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  return `PT${h ? `${h}H` : ""}${m ? `${m}M` : ""}${sec}S`;
}
