import { describe, expect, it } from "vitest";
import { testApp, testEnv } from "./helpers.ts";

async function launchStatuses(trustProxy: string, count: number, forwardedFor: (i: number) => string) {
  const { app } = await testApp({ env: testEnv({ TRUST_PROXY: trustProxy }) });
  const statuses: number[] = [];
  for (let i = 0; i < count; i++) {
    const r = await app.inject({
      method: "POST",
      url: "/api/v1/launch",
      remoteAddress: "10.0.0.2", // the reverse proxy
      headers: { "x-forwarded-for": forwardedFor(i) },
      payload: { launchToken: "not-a-real-token" },
    });
    statuses.push(r.statusCode);
  }
  await app.close();
  return statuses;
}

describe("TRUST_PROXY", () => {
  it("defaults to false and refuses the unsafe value true", () => {
    expect(testEnv().trustProxy).toBe(false);
    expect(testEnv({ TRUST_PROXY: "uniquelocal" }).trustProxy).toBe("uniquelocal");
    expect(testEnv({ TRUST_PROXY: "10.0.0.0/8, 127.0.0.1" }).trustProxy).toBe("10.0.0.0/8,127.0.0.1");
    expect(() => testEnv({ TRUST_PROXY: "true" })).toThrow();
    expect(() => testEnv({ TRUST_PROXY: "1" })).toThrow(); // hop counts are ignored by Fastify 5
  });

  it("without it, every learner behind a proxy shares one launch rate limit", async () => {
    const statuses = await launchStatuses("false", 31, (i) => `203.0.113.${i + 1}`);
    expect(statuses.at(-1)).toBe(429);
  });

  it("with the proxy trusted, each learner gets their own launch rate limit", async () => {
    const statuses = await launchStatuses("10.0.0.0/8", 31, (i) => `203.0.113.${i + 1}`);
    expect(statuses).not.toContain(429);
  });

  it("a client cannot spoof X-Forwarded-For to escape its own limit", async () => {
    // The proxy appends the real client IP last; only that entry is trusted.
    const statuses = await launchStatuses("10.0.0.0/8", 31, (i) => `198.51.100.${i + 1}, 203.0.113.7`);
    expect(statuses.at(-1)).toBe(429);
  });
});
