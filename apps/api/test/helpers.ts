import { readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "../src/env.ts";
import { buildApp, type BuildOptions } from "../src/app.ts";
import { sha256Hex } from "../src/security.ts";

const ex = (f: string) => JSON.parse(readFileSync(path.resolve(import.meta.dirname, "../../../packages/shared/examples", f), "utf8"));
export const examples = {
  courseConfig: () => ex("config.course.json"),
  courseContent: () => ex("content.course.json"),
  guideConfig: () => ex("config.guide.json"),
  guideContent: () => ex("content.guide.json"),
};

export const HOST_KEY = "tk_test_" + "k".repeat(32);
export const WEBHOOK_SECRET = "w".repeat(40);

export function testEnv(extra: Record<string, string> = {}) {
  return parseEnv({
    TUTOR_PUBLIC_URL: "http://localhost:5174",
    TUTOR_PROVIDER: "demo",
    LOG_LEVEL: "silent",
    XAPI_OUTBOX_FILE: "",
    PROGRESSION_DB_FILE: "",
    TUTOR_HOSTS: JSON.stringify([
      {
        id: "demo-lms",
        apiKeySha256: sha256Hex(HOST_KEY),
        webhookSecret: WEBHOOK_SECRET,
        allowedCallbackOrigins: ["http://localhost:3000"],
        allowedEmbedOrigins: ["http://localhost:5173"],
        homePage: "http://localhost:5173",
      },
    ]),
    ...extra,
  });
}

/** App with a fake host callback capturing delivered xAPI statements. */
export async function testApp(opts: Partial<BuildOptions> & { failFirst?: number } = {}) {
  const received: { body: any; headers: Record<string, string> }[] = [];
  let calls = 0;
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    calls++;
    if (calls <= (opts.failFirst ?? 0)) return new Response("down", { status: 503 });
    received.push({ body: JSON.parse(String(init.body)), headers: init.headers as Record<string, string> });
    return new Response("[]", { status: 200 });
  }) as unknown as typeof fetch;
  const built = await buildApp({
    env: testEnv(),
    logger: false,
    dispatcher: { fetchImpl, backoffMs: [5, 5, 5] },
    ...opts,
  });
  return { ...built, received };
}

export function sessionBody(mode: "course" | "guide" = "course") {
  return mode === "course"
    ? { learnerId: "lrn_8f3a9c2b1d", config: examples.courseConfig(), content: examples.courseContent() }
    : { learnerId: "lrn_8f3a9c2b1d", config: examples.guideConfig(), content: examples.guideContent() };
}

export const auth = { authorization: `Bearer ${HOST_KEY}` };
export const launchTokenOf = (launchUrl: string) => new URL(launchUrl).hash.replace("#launch=", "");
