// Creates a local .env with freshly generated demo secrets (never committed).
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const target = path.join(root, ".env");
if (existsSync(target) && !process.argv.includes("--force")) {
  console.log(".env already exists — keeping it (use `npm run setup -- --force` to regenerate).");
  process.exit(0);
}

const apiKey = `tk_demo_${randomBytes(24).toString("base64url")}`;
const webhookSecret = randomBytes(32).toString("base64url");
const pseudonymSecret = randomBytes(32).toString("base64url");
const hosts = [
  {
    id: "demo-lms",
    apiKeySha256: createHash("sha256").update(apiKey).digest("hex"),
    webhookSecret,
    allowedCallbackOrigins: ["http://localhost:3000", "http://lms-server:3000"],
    allowedEmbedOrigins: ["http://localhost:5173", "http://localhost:8080"],
    homePage: "http://localhost:5173",
  },
];

let tpl = readFileSync(path.join(root, ".env.example"), "utf8");
const set = (k, v) => {
  tpl = tpl.replace(new RegExp(`^${k}=.*$`, "m"), `${k}=${v}`);
};
set("TUTOR_HOSTS", `'${JSON.stringify(hosts)}'`);
set("LMS_TUTOR_API_KEY", apiKey);
set("LMS_WEBHOOK_SECRET", webhookSecret);
set("LMS_PSEUDONYM_SECRET", pseudonymSecret);
writeFileSync(target, tpl, { mode: 0o600 });
console.log("Created .env with generated demo secrets. Add GEMINI_API_KEY to enable real-time Gemini voice.");
