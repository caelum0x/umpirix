/**
 * Build a REAL, genuinely different example submission for the Benchmark
 * Submissions leaderboard: "uniform-baseline-v1".
 *
 * Why this exists: the one submission the hackathon write-up had verified
 * end-to-end (see HACKATHON-SUBMISSION.md / plans/geekroom-hackathon.md,
 * 2026-11-07) replayed `system-one`'s OWN answers through the external
 * submission path — proof the plumbing reproduces `evalGold()` exactly, but
 * not proof a genuinely different third-party model can use the platform.
 *
 * `uniform-baseline-v1` is content-blind: it never reads `state`, never
 * imports the scoring engine (`engine.ts`), and never looks at the gold
 * suite's expected answers (`expect`) — it would be dishonest to "tune" a
 * baseline to the test set it's being scored on. For every question it
 * answers with the structurally "least informative" response and reports
 * confidence that honestly matches having zero real signal:
 *   - choice: the alphabetically-first criteria key, uniform probabilities
 *     (1/N each), confidence 1/N (exactly what an uninformed guess over N
 *     options should claim).
 *   - noul: 0.5 (maximal uncertainty on the true/false axis).
 *   - score: the midpoint band index, uniform probabilities over bands.
 *
 * This is the standard ML "uninformed / majority-class-shaped" baseline
 * pattern — a real, honest, independently-computed answer source, not a
 * disguised copy of `system-one`. Expect LOW accuracy (it has no real
 * signal) but a calibration profile that should look reasonable (confidence
 * tracks the real uninformed-guess accuracy rate), which is exactly the
 * kind of contrast a benchmarking platform for agents should be able to show
 * side-by-side with a competent model.
 *
 * Usage:
 *   node --experimental-strip-types hackathons/geekroom-2026/generate-baseline-submission.ts
 * Writes hackathons/geekroom-2026/uniform-baseline-v1-answers.json, the exact
 * map-shaped payload /submit-model's "answers" textarea accepts
 * ({"<case id>": {"<question id>": Answer}}).
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { GOLD } from "../../src/lib/jev/gold.ts";
import type { Answer, EntryType, Question } from "../../src/lib/jev/types.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));

function uniformAnswer(q: Question): Answer {
  if (q.type === "choice") {
    const keys = Object.keys(q.criteria).sort();
    const n = keys.length || 1;
    const p = 1 / n;
    const probabilities: Record<string, number> = {};
    for (const k of keys) probabilities[k] = p;
    return {
      type: "choice",
      choice: keys[0] ?? "",
      probabilities,
      confidence: p,
    };
  }
  if (q.type === "score") {
    const n = q.criteria.length || 1;
    const legend: Record<string, EntryType> = {};
    const probabilities: Record<string, number> = {};
    const p = 1 / n;
    q.criteria.forEach((c, i) => {
      legend[String(i)] = c;
      probabilities[String(i)] = p;
    });
    return {
      type: "score",
      score: (n - 1) / 2,
      legend,
      probabilities,
      confidence: p,
    };
  }
  // noul: maximal uncertainty, no claimed signal either way.
  return { type: "noul", noul: 0.5 };
}

const payload: Record<string, Record<string, Answer>> = {};
for (const g of GOLD) {
  const perCase: Record<string, Answer> = {};
  for (const [qid, q] of Object.entries(g.questions)) {
    perCase[qid] = uniformAnswer(q);
  }
  payload[g.id] = perCase;
}

const outPath = join(__dirname, "uniform-baseline-v1-answers.json");
writeFileSync(outPath, JSON.stringify(payload, null, 2) + "\n");
console.log(`Wrote ${Object.keys(payload).length} cases to ${outPath}`);
