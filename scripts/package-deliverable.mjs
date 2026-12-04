#!/usr/bin/env node
// Builds the ZIP handed to Mobiletic: `npm run package`.
// - Leaves out secrets and machine-local files (.env, .claude/settings.local.json, learner data, node_modules, builds).
// - Refuses to write the archive if any included file contains a secret value from .env, a Google API key,
//   or a path from the developer's machine.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { crc32, deflateRawSync } from "node:zlib";

const root = path.resolve(import.meta.dirname, "..");
const outDir = path.join(root, "deliverable");
const stamp = new Date().toISOString().slice(0, 10);
const outFile = path.join(outDir, `mobiletic-ai-tutor-${stamp}.zip`);

/** Directories never shipped, wherever they appear. */
const EXCLUDED_DIRS = new Set(["node_modules", "dist", ".data", ".git", "deliverable", "coverage", ".vscode", "graphify-out"]);
/** Files never shipped (paths relative to the project root, forward slashes). */
const EXCLUDED_FILES = new Set([".claude/settings.local.json"]);
const isExcludedFile = (rel) => {
  const base = path.posix.basename(rel);
  if (EXCLUDED_FILES.has(rel)) return true;
  if (base === ".env" || (base.startsWith(".env.") && base !== ".env.example")) return true;
  if (base.endsWith(".log") || base.endsWith(".zip")) return true;
  // LaTeX build by-products (the .tex sources and the final PDF are kept).
  if (/\.(aux|toc|out|fls|fdb_latexmk|synctex\.gz|lof|lot|bbl|blg)$/.test(base)) return true;
  return false;
};

function walk(dir, rel = "") {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (!EXCLUDED_DIRS.has(entry.name)) files.push(...walk(path.join(dir, entry.name), r));
    } else if (entry.isFile() && !isExcludedFile(r)) files.push(r);
  }
  return files;
}

// ── Secret / hygiene scan ───────────────────────────────────────────────────
function secretValuesFromDotEnv() {
  const file = path.join(root, ".env");
  if (!existsSync(file)) return [];
  const values = [];
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    const [, name, raw] = m;
    const value = raw.replace(/^["']|["']$/g, "");
    if (/KEY|SECRET|TOKEN|PASSWORD/.test(name) && value.length >= 12) values.push({ name, value });
    if (name === "TUTOR_HOSTS") {
      for (const s of value.match(/"webhookSecret"\s*:\s*"([^"]+)"/g) ?? []) {
        values.push({ name: "TUTOR_HOSTS.webhookSecret", value: s.replace(/.*:\s*"|"$/g, "") });
      }
    }
  }
  return values;
}

const PATTERNS = [
  { label: "Google API key", re: /AIza[0-9A-Za-z_-]{35}/ },
  { label: "private key", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { label: "path from the developer machine", re: /[A-Za-z]:[\\/]+(Users|PROGRA~1|Program Files)[\\/]/i },
  { label: "KMSpico reference", re: /kmspico/i },
];
const TEXT_EXT = /\.(ts|tsx|js|mjs|cjs|json|ya?ml|md|tex|txt|html|css|env|example|toml|sh|ps1|Caddyfile|Dockerfile)$|^[^.]+$/i;

function scan(files) {
  const secrets = secretValuesFromDotEnv();
  const problems = [];
  for (const rel of files) {
    if (!TEXT_EXT.test(path.posix.basename(rel))) continue;
    if (rel === "scripts/package-deliverable.mjs") continue; // contains the patterns themselves
    const text = readFileSync(path.join(root, rel), "utf8");
    for (const s of secrets) if (text.includes(s.value)) problems.push(`${rel}: contains the value of ${s.name} from .env`);
    for (const p of PATTERNS) if (p.re.test(text)) problems.push(`${rel}: ${p.label}`);
  }
  return problems;
}

// ── Minimal ZIP writer (deflate, UTF-8 names) ──────────────────────────────
function dosDateTime(d) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

function buildZip(files) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const rel of files) {
    const abs = path.join(root, rel);
    const data = readFileSync(abs);
    const compressed = deflateRawSync(data, { level: 9 });
    const useDeflate = compressed.length < data.length;
    const body = useDeflate ? compressed : data;
    const name = Buffer.from(`mobiletic-ai-tutor/${rel}`, "utf8");
    const { time, date } = dosDateTime(statSync(abs).mtime);
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(useDeflate ? 8 : 0, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    chunks.push(local, name, body);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(useDeflate ? 8 : 0, 10);
    cd.writeUInt16LE(time, 12);
    cd.writeUInt16LE(date, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(body.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, name);
    offset += local.length + name.length + body.length;
  }
  const cdBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cdBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, cdBuf, end]);
}

// ── Main ────────────────────────────────────────────────────────────────────
const files = walk(root).sort();
const problems = scan(files);
if (problems.length) {
  console.error("Archive NOT created. Fix these files first:\n" + problems.map((p) => `  - ${p}`).join("\n"));
  process.exit(1);
}
if (!files.includes(".env.example")) {
  console.error("Archive NOT created: .env.example is missing.");
  process.exit(1);
}
mkdirSync(outDir, { recursive: true });
const zip = buildZip(files);
writeFileSync(outFile, zip);
const sha = createHash("sha256").update(zip).digest("hex");
console.log(`Created ${path.relative(root, outFile)}: ${files.length} files, ${(zip.length / 1024 / 1024).toFixed(1)} MB`);
console.log(`SHA-256 ${sha}`);
console.log("Excluded: .env, .claude/settings.local.json, node_modules, dist, .data (learner data), logs.");
