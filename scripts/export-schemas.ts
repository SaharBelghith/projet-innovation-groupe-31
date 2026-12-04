// Generates JSON Schema (draft 2020-12) files from the Zod source of truth.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { CreateSessionRequestSchema, TutorConfigSchema, TutorContentSchema, XapiStatementSchema } from "@tutor/shared";

const out = path.resolve(import.meta.dirname, "../docs/schemas");
mkdirSync(out, { recursive: true });
const write = (name: string, schema: z.ZodType, title: string) => {
  const json = { $id: `https://mobiletic.example/schemas/${name}`, title, ...z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) };
  writeFileSync(path.join(out, name), JSON.stringify(json, null, 2) + "\n");
  console.log("wrote", name);
};
write("tutor-config.schema.json", TutorConfigSchema, "AI Tutor — Configuration JSON");
write("tutor-content.schema.json", TutorContentSchema, "AI Tutor — Content JSON");
write("create-session-request.schema.json", CreateSessionRequestSchema, "POST /api/v1/sessions request body");
write("xapi-statement.schema.json", XapiStatementSchema, "xAPI 1.0.3 statement (tutor subset)");
