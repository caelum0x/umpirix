/**
 * Build the "system-one-replay" answers payload: exactly what a third party
 * would get if they ran `system-one` themselves offline and uploaded the
 * result (same construction as the end-to-end test in
 * benchmark-scoring.test.ts and the real gstack browser verification logged
 * in plans/geekroom-hackathon.md, 2026-11-07). Saved here so the demo video
 * and judges have a real, reusable fixture instead of a value only ever
 * built ad hoc inside a test/session.
 *
 * Usage:
 *   node --experimental-strip-types hackathons/geekroom-2026/generate-system-one-replay.ts
 * Writes hackathons/geekroom-2026/system-one-replay-answers.json.
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runLocal } from "../../src/lib/jev/engine.ts";
import { GOLD } from "../../src/lib/jev/gold.ts";
import type { Answer } from "../../src/lib/jev/types.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));

const payload: Record<string, Record<string, Answer>> = {};
for (const g of GOLD) {
  payload[g.id] = runLocal(
    { model: "system-one", state: g.state, questions: g.questions },
    "system-one",
  ).answers;
}

const outPath = join(__dirname, "system-one-replay-answers.json");
writeFileSync(outPath, JSON.stringify(payload, null, 2) + "\n");
console.log(`Wrote ${Object.keys(payload).length} cases to ${outPath}`);
