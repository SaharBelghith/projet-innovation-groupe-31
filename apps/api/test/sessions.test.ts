import { describe, expect, it } from "vitest";
import { CreateSessionRequestSchema } from "@tutor/shared";
import { auth, examples, launchTokenOf, sessionBody, testApp } from "./helpers.ts";

const SECRET_STRINGS = (() => {
  const c = examples.courseContent().course;
  const out: string[] = [];
  for (const e of c.exercises) {
    out.push(e.hidden.solution.explanation, ...e.hints, ...e.hidden.rubric.criteria.map((r: any) => r.tutorFeedback));
  }
  return out;
})();

describe("schemas", () => {
  it("accepts the example payloads", () => {
    expect(CreateSessionRequestSchema.safeParse(sessionBody("course")).success).toBe(true);
    expect(CreateSessionRequestSchema.safeParse(sessionBody("guide")).success).toBe(true);
  });
  it("rejects non-pseudonymous learner ids, mode/kind mismatch and missing activity IRIs", () => {
    const b = sessionBody();
    expect(CreateSessionRequestSchema.safeParse({ ...b, learnerId: "jane.doe@school.fr" }).success).toBe(false);
    expect(CreateSessionRequestSchema.safeParse({ ...b, content: examples.guideContent() }).success).toBe(false);
    const cfg = examples.courseConfig();
    delete cfg.activities.exerciseActivityIds["ex2-fix-range"];
    expect(CreateSessionRequestSchema.safeParse({ ...b, config: cfg }).success).toBe(false);
    expect(CreateSessionRequestSchema.safeParse({ ...b, extra: 1 }).success).toBe(false);
  });
});

describe("POST /api/v1/sessions", () => {
  it("requires valid host authentication", async () => {
    const { app } = await testApp();
    for (const headers of [{}, { authorization: "Bearer wrong_key_wrong_key_wrong_key" }, { authorization: "Basic abc" }]) {
      const r = await app.inject({ method: "POST", url: "/api/v1/sessions", headers, payload: sessionBody() });
      expect(r.statusCode).toBe(401);
    }
  });

  it("validates payloads and callback origin", async () => {
    const { app } = await testApp();
    const bad = await app.inject({ method: "POST", url: "/api/v1/sessions", headers: auth, payload: { learnerId: "x" } });
    expect(bad.statusCode).toBe(422);
    const body = sessionBody();
    body.config.callback.url = "http://evil.example.com/hook";
    const r = await app.inject({ method: "POST", url: "/api/v1/sessions", headers: auth, payload: body });
    expect(r.statusCode).toBe(422);
    expect(r.json().error.code).toBe("callback_not_allowed");
  });

  it("returns only a temporary launch URL (no private data)", async () => {
    const { app } = await testApp();
    const r = await app.inject({ method: "POST", url: "/api/v1/sessions", headers: auth, payload: sessionBody() });
    expect(r.statusCode).toBe(201);
    const j = r.json();
    expect(Object.keys(j).sort()).toEqual(["expiresAt", "launchExpiresAt", "launchUrl", "sessionId"]);
    expect(j.launchUrl).toMatch(/^http:\/\/localhost:5174\/#launch=[A-Za-z0-9_-]{43}$/);
    for (const s of SECRET_STRINGS) expect(r.body).not.toContain(s);
  });
});

describe("launch link", () => {
  it("is single-use and returns a learner-safe view without solutions, rubrics or hints", async () => {
    const { app } = await testApp();
    const created = (await app.inject({ method: "POST", url: "/api/v1/sessions", headers: auth, payload: sessionBody() })).json();
    const token = launchTokenOf(created.launchUrl);
    const first = await app.inject({ method: "POST", url: "/api/v1/launch", payload: { launchToken: token } });
    expect(first.statusCode).toBe(200);
    const body = first.body;
    expect(body).not.toMatch(/hidden|rubric|solution|callback|webhook|apiKey/i);
    for (const s of SECRET_STRINGS) expect(body).not.toContain(s);
    expect(first.json().session.course.exercises).toHaveLength(3);
    const second = await app.inject({ method: "POST", url: "/api/v1/launch", payload: { launchToken: token } });
    expect(second.statusCode).toBe(404);
  });

  it("expires automatically", async () => {
    let now = Date.now();
    const { app } = await testApp({ now: () => now });
    const created = (await app.inject({ method: "POST", url: "/api/v1/sessions", headers: auth, payload: sessionBody() })).json();
    now += 121_000; // launchTtlSeconds = 120
    const r = await app.inject({ method: "POST", url: "/api/v1/launch", payload: { launchToken: launchTokenOf(created.launchUrl) } });
    expect(r.statusCode).toBe(410);
  });

  it("access token is bound to its session and dies with it", async () => {
    let now = Date.now();
    const { app, service } = await testApp({ now: () => now });
    const created = (await app.inject({ method: "POST", url: "/api/v1/sessions", headers: auth, payload: sessionBody() })).json();
    const { accessToken } = (await app.inject({ method: "POST", url: "/api/v1/launch", payload: { launchToken: launchTokenOf(created.launchUrl) } })).json();
    const ok = await app.inject({ method: "GET", url: "/api/v1/session", headers: { authorization: `Bearer ${accessToken}` } });
    expect(ok.json().session.sessionId).toBe(created.sessionId);
    now += 31 * 60_000; // maxDurationMinutes = 30
    expect((await app.inject({ method: "GET", url: "/api/v1/session", headers: { authorization: `Bearer ${accessToken}` } })).statusCode).toBe(401);
    service.sweep();
    expect(service.store.size).toBe(0); // content & solutions purged
  });
});
