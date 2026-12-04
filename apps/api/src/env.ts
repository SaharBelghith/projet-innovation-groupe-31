import path from "node:path";
import { z } from "zod";

const HostSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{2,40}$/),
  /** SHA-256 (hex) of the host API key. The raw key is never stored by the tutor service. */
  apiKeySha256: z.string().regex(/^[0-9a-f]{64}$/),
  /** Shared secret used to HMAC-sign xAPI callbacks. */
  webhookSecret: z.string().min(32),
  /** Origins allowed for config.callback.url (SSRF protection). */
  allowedCallbackOrigins: z.array(z.url()).min(1),
  /** Origins allowed to embed the tutor iframe (CSP frame-ancestors). */
  allowedEmbedOrigins: z.array(z.url()).min(1),
  /** xAPI actor.account.homePage for this host. */
  homePage: z.url(),
});
export type HostConfig = z.infer<typeof HostSchema>;

const EnvSchema = z.object({
  API_PORT: z.coerce.number().int().default(4000),
  TUTOR_PUBLIC_URL: z.url().default("http://localhost:5174"),
  TUTOR_PROVIDER: z.enum(["auto", "gemini", "demo"]).default("auto"),
  GEMINI_API_KEY: z.string().optional(),
  /**
   * developer = Gemini Developer API (AI Studio API key, free tier available).
   * vertex    = Vertex AI / Gemini Enterprise Agent Platform (Google Cloud project, ADC/OAuth, billed).
   * Google Live Avatar is only offered on "vertex" (verified 2026-11-23: the Developer API rejects avatar_config).
   */
  GEMINI_BACKEND: z.enum(["developer", "vertex"]).default("developer"),
  GOOGLE_CLOUD_PROJECT: z.string().optional(),
  GOOGLE_CLOUD_LOCATION: z.string().default("us-central1"),
  GEMINI_LIVE_MODEL: z.string().default("gemini-3.8-live"),
  GEMINI_VOICE: z.string().optional(),
  /** Opt-in: Google Live Avatar (Vertex AI backend + Gemini Enterprise access required). */
  GEMINI_LIVE_AVATAR: z.enum(["true", "false"]).default("false"),
  GEMINI_LIVE_AVATAR_NAME: z.string().optional(),
  TUTOR_HOSTS: z.string().min(2),
  LOG_LEVEL: z.string().default("info"),
  /**
   * Reverse proxies whose X-Forwarded-For header is trusted for the client IP (rate limits are per IP).
   * false (default) = API exposed directly | comma-separated proxy IPs/CIDRs (or proxy-addr presets
   * loopback, linklocal, uniquelocal). "true" and hop counts are refused: "true" lets any client spoof
   * X-Forwarded-For, and Fastify 5 deliberately ignores hop counts (it cannot verify the immediate peer).
   */
  TRUST_PROXY: z
    .string()
    .default("false")
    .refine((v) => v.trim().toLowerCase() !== "true", "TRUST_PROXY=true is unsafe: list the proxy IPs/CIDRs instead")
    .refine((v) => !/^[1-9]\d*$/.test(v.trim()), "TRUST_PROXY hop counts are ignored by Fastify: list the proxy IPs/CIDRs instead"),
  /** Optional semantic grader for open-ended criteria: off | gemini (uses GEMINI_API_KEY). */
  LLM_GRADER: z.enum(["off", "gemini"]).default("off"),
  /** Measured fastest accurate option on 2026-11-22 (≈1 s with minimal thinking). gemini-2.5-* is unavailable to new keys. */
  GEMINI_GRADER_MODEL: z.string().default("gemini-3.1-flash-lite"),
  /**
   * Declares that the Gemini key belongs to a Cloud project WITH billing (Gemini API "Paid Services", processed under
   * Google's Data Processing Addendum) or that GEMINI_BACKEND=vertex. On the free tier Google may use prompts/audio
   * to improve its products and human reviewers may read them — not acceptable for real learners' personal data.
   */
  GEMINI_PAID_TIER: z.enum(["true", "false"]).default("false"),
  /** Max time the grader may add to an assessment turn before falling back to deterministic scoring. */
  GRADER_TIMEOUT_MS: z.coerce.number().int().min(500).max(15_000).default(4000),
  /** Durable xAPI outbox file. Empty string = in-memory only. */
  XAPI_OUTBOX_FILE: z.string().default(path.resolve(import.meta.dirname, "../.data/xapi-outbox.json")),
  /** Progression (XP / streaks / challenges) SQLite file. Empty string = in-memory only. */
  PROGRESSION_DB_FILE: z.string().default(path.resolve(import.meta.dirname, "../.data/progression.db")),
});

export interface AppEnv {
  port: number;
  tutorPublicUrl: string;
  tutorOrigin: string;
  provider: "gemini" | "demo";
  gemini?: {
    backend: "developer" | "vertex";
    apiKey?: string;
    project?: string;
    location: string;
    model: string;
    voice?: string;
    liveAvatar: boolean;
    liveAvatarName?: string;
  };
  hosts: HostConfig[];
  logLevel: string;
  /** Fastify trustProxy value derived from TRUST_PROXY. */
  trustProxy: false | string;
  xapiOutboxFile: string;
  progressionDbFile: string;
  grader?: { apiKey: string; model: string; timeoutMs: number };
  /** True when Google processes learner content under paid / Vertex data terms (DPA, no product-improvement use). */
  geminiDataProtected: boolean;
}

export function loadDotEnv() {
  try {
    process.loadEnvFile(path.resolve(import.meta.dirname, "../../../.env"));
  } catch {
    /* .env is optional (env vars may come from the platform) */
  }
}

export function parseEnv(src: Record<string, string | undefined>): AppEnv {
  const e = EnvSchema.parse(src);
  let hostsRaw: unknown;
  try {
    hostsRaw = JSON.parse(e.TUTOR_HOSTS);
  } catch {
    throw new Error("TUTOR_HOSTS must be a JSON array (run `npm run setup`)");
  }
  const hosts = z.array(HostSchema).min(1).parse(hostsRaw);
  const hasKey = !!e.GEMINI_API_KEY && e.GEMINI_API_KEY.trim().length > 0;
  const vertex = e.GEMINI_BACKEND === "vertex";
  if (vertex && !e.GOOGLE_CLOUD_PROJECT) throw new Error("GEMINI_BACKEND=vertex requires GOOGLE_CLOUD_PROJECT (and gcloud application-default credentials)");
  const hasCreds = vertex || hasKey;
  if (e.LLM_GRADER === "gemini" && !hasKey) throw new Error("LLM_GRADER=gemini requires GEMINI_API_KEY");
  if (e.TUTOR_PROVIDER === "gemini" && !hasCreds) throw new Error("TUTOR_PROVIDER=gemini requires GEMINI_API_KEY (or GEMINI_BACKEND=vertex)");
  const provider = e.TUTOR_PROVIDER === "demo" ? "demo" : hasCreds ? "gemini" : "demo";
  return {
    port: e.API_PORT,
    tutorPublicUrl: e.TUTOR_PUBLIC_URL.replace(/\/$/, ""),
    tutorOrigin: new URL(e.TUTOR_PUBLIC_URL).origin,
    provider,
    gemini:
      provider === "gemini"
        ? {
            backend: e.GEMINI_BACKEND,
            apiKey: vertex ? undefined : e.GEMINI_API_KEY!.trim(),
            project: e.GOOGLE_CLOUD_PROJECT,
            location: e.GOOGLE_CLOUD_LOCATION,
            model: e.GEMINI_LIVE_MODEL,
            voice: e.GEMINI_VOICE,
            liveAvatar: e.GEMINI_LIVE_AVATAR === "true",
            liveAvatarName: e.GEMINI_LIVE_AVATAR_NAME,
          }
        : undefined,
    hosts,
    logLevel: e.LOG_LEVEL,
    trustProxy: parseTrustProxy(e.TRUST_PROXY),
    xapiOutboxFile: e.XAPI_OUTBOX_FILE,
    progressionDbFile: e.PROGRESSION_DB_FILE,
    geminiDataProtected: vertex || e.GEMINI_PAID_TIER === "true",
    grader: e.LLM_GRADER === "gemini" ? { apiKey: e.GEMINI_API_KEY!.trim(), model: e.GEMINI_GRADER_MODEL, timeoutMs: e.GRADER_TIMEOUT_MS } : undefined,
  };
}

function parseTrustProxy(raw: string): false | string {
  const v = raw.trim();
  if (v === "" || v.toLowerCase() === "false" || v === "0") return false;
  return v
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean)
    .join(",");
}
