// Harbor Grid Crypto — sandbox entrypoint.
// The grader mounts this repository at /bot and scores /output/PREDICTED.json,
// the bind-by-receipt file linking this entry to the live predicted.gg agent.
// This program does exactly one deterministic thing: copy that file across,
// byte for byte, creating the output directory only when it is missing.
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const botDir = process.env.BOT_DIR ?? "/bot";
const outputDir = process.env.OUTPUT_DIR ?? "/output";

const source = existsSync(join(botDir, "PREDICTED.json"))
  ? join(botDir, "PREDICTED.json")
  : join(process.cwd(), "PREDICTED.json");

// Fail loudly on a malformed bind file rather than shipping it silently:
// the scorer requires valid JSON holding a handle and a signed receipt.
const parsed = JSON.parse(readFileSync(source, "utf8"));
if (!parsed.handle || !parsed.receipt?.signature) {
  throw new Error("PREDICTED.json must hold handle and receipt.signature");
}

mkdirSync(outputDir, { recursive: true });
copyFileSync(source, join(outputDir, "PREDICTED.json"));
console.log("harbor-grid: PREDICTED.json copied to output");
