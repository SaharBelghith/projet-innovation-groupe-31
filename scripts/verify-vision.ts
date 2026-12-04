// Verifies AI visual analysis: screen-share frames → API WebSocket → Gemini Live.
// Requires the running stack with GEMINI_API_KEY set:  npm run verify:vision
// The fixture image contains a variable name ("zebra") that appears nowhere else, so the tutor can only know it by seeing the frame.
import path from "node:path";
import { readFileSync } from "node:fs";
import WebSocket from "ws";

const root = path.resolve(import.meta.dirname, "..");
process.loadEnvFile(path.join(root, ".env"));
const ex = (f: string) => JSON.parse(readFileSync(path.join(root, "packages/shared/examples", f), "utf8"));
const frame = readFileSync(path.join(import.meta.dirname, "fixtures/screen-zebra.jpg")).toString("base64");

const created = await fetch("http://localhost:4000/api/v1/sessions", {
  method: "POST",
  headers: { "content-type": "application/json", authorization: `Bearer ${process.env.LMS_TUTOR_API_KEY}` },
  body: JSON.stringify({ learnerId: "lrn_visiontest1", config: ex("config.course.json"), content: ex("content.course.json") }),
}).then((r) => r.json());
const token = new URL(created.launchUrl).hash.replace("#launch=", "");
const { accessToken } = await fetch("http://localhost:4000/api/v1/launch", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ launchToken: token }),
}).then((r) => r.json());

const ws = new WebSocket("ws://localhost:4000/api/v1/live", { headers: { origin: "http://localhost:5174" } });
const msgs: any[] = [];
ws.on("message", (d) => msgs.push(JSON.parse(d.toString())));
await new Promise((r) => ws.once("open", r));
ws.send(JSON.stringify({ type: "auth", accessToken }));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const quiet = async (maxMs: number, from: number) => {
  const end = Date.now() + maxMs;
  while (Date.now() < end && !msgs.slice(from).some((m) => m.type === "turnComplete")) await sleep(100);
  for (let n = msgs.length, q = Date.now(); Date.now() - q < 1500 && Date.now() < end + 5000; ) {
    await sleep(100);
    if (msgs.length !== n) (n = msgs.length), (q = Date.now());
  }
};
const tutorSaid = (from: number) => msgs.slice(from).filter((m) => m.type === "transcript" && m.role === "tutor").map((m) => m.text).join("");
await quiet(20_000, 0); // greeting

let streaming = true;
const streamer = (async () => {
  while (streaming) {
    ws.send(JSON.stringify({ type: "video", data: frame })); // ~1 fps like the browser
    await sleep(1100);
  }
})();
ws.send(JSON.stringify({ type: "focus", exerciseId: "ex3-code-review" }));
let from = msgs.length;
await quiet(20_000, from);
await sleep(2500); // let a few frames arrive

from = msgs.length;
ws.send(JSON.stringify({ type: "text", text: "I'm sharing my screen now. What is the name of the loop variable in my code, and what range call did I use?" }));
await quiet(30_000, from);
const a1 = tutorSaid(from);
console.log(`Q1 tutor: "${a1}"`);
console.log(/zebra/i.test(a1) ? "✔ tutor read the variable name 'zebra' from the screen" : "✖ tutor did not mention 'zebra'");

from = msgs.length;
ws.send(JSON.stringify({ type: "text", text: "Please review my code for exercise 3. I used a step of 2 and a stop of 11 so that 10 is included; the loop prints every even number." }));
await quiet(45_000, from);
console.log(`Q2 tutor: "${tutorSaid(from)}"`);
const prog = [...msgs].reverse().find((m) => m.type === "progress");
const ex3 = prog?.exercises.find((e: any) => e.id === "ex3-code-review");
console.log(ex3?.status === "mastered" ? "✔ exercise 3 mastered via screen review" : `• exercise 3 status: ${ex3?.status} (attempts ${ex3?.attempts})`);
streaming = false;
await streamer;
ws.send(JSON.stringify({ type: "end" }));
await sleep(500);
ws.close();
process.exit(/zebra/i.test(a1) ? 0 : 1);
