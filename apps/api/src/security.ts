import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { HostConfig } from "./env.ts";

/** 256-bit cryptographically random, URL-safe token. */
export const randomToken = () => randomBytes(32).toString("base64url");
export const sha256Hex = (v: string) => createHash("sha256").update(v).digest("hex");

function safeEqualHex(a: string, b: string) {
  const ba = Buffer.from(a, "hex");
  const bb = Buffer.from(b, "hex");
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/** Authenticates a host LMS backend from `Authorization: Bearer <apiKey>`. */
export function authenticateHost(authorization: string | undefined, hosts: HostConfig[]): HostConfig | null {
  const m = /^Bearer\s+([A-Za-z0-9_\-.~+/=]{20,200})$/.exec(authorization ?? "");
  if (!m) return null;
  const hash = sha256Hex(m[1]);
  let found: HostConfig | null = null;
  for (const h of hosts) if (safeEqualHex(hash, h.apiKeySha256)) found = h; // no early exit
  return found;
}

/** Signature header for server-to-server callbacks: `t=<unix>,v1=<hex hmac(secret, t + "." + body)>`. */
export function signBody(secret: string, body: string, now = Date.now()) {
  const t = Math.floor(now / 1000);
  const v1 = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
  return `t=${t},v1=${v1}`;
}

export function verifySignature(secret: string, body: string, header: string | undefined, toleranceSec = 300, now = Date.now()) {
  const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header ?? "");
  if (!m) return false;
  const t = Number(m[1]);
  if (Math.abs(now / 1000 - t) > toleranceSec) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
  return safeEqualHex(expected, m[2]);
}

/** Deterministic RFC 9562 UUIDv8 derived from a key → retries/duplicates share the same statement id. */
export function deterministicUuid(key: string) {
  const h = createHash("sha256").update(key).digest();
  h[6] = (h[6] & 0x0f) | 0x80; // version 8
  h[8] = (h[8] & 0x3f) | 0x80; // RFC variant
  const hex = h.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Tiny fixed-window rate limiter (in-memory, per key). */
export class RateLimiter {
  private hits = new Map<string, { n: number; reset: number }>();
  constructor(private limit: number, private windowMs: number) {}
  allow(key: string, now = Date.now()) {
    const e = this.hits.get(key);
    if (!e || e.reset <= now) {
      this.hits.set(key, { n: 1, reset: now + this.windowMs });
      if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (v.reset <= now) this.hits.delete(k);
      return true;
    }
    return ++e.n <= this.limit;
  }
}
