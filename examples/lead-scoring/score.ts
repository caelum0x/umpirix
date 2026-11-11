// Lead scoring with OpenJev typed decisions.
//
// Each inbound lead (company + message) gets three typed judgments in one request:
// buying stage (score), company segment (choice) and whether it is a real inquiry or
// a vendor pitch (choice). The points formula below is ordinary code, so sales can re-weight it
// without re-running inference, and uncertain leads are flagged for a human look.
//
//   npm run dev                      # in the repo root (or: docker compose up -> port 3000)
//   OPENJEV_BASE_URL=http://localhost:8080 node --experimental-strip-types examples/lead-scoring/score.ts
//
// Zero dependencies: Node 22.6+ (built-in fetch and type stripping).

import { readFileSync } from "node:fs";

const BASE_URL = (process.env.OPENJEV_BASE_URL ?? "http://localhost:8080").replace(/\/$/, "");
const MODEL = process.env.OPENJEV_MODEL ?? "system-one";
const KEY = process.env.OPENJEV_API_KEY;

type Lead = { id: string; company: string; message: string; expected: "hot" | "warm" | "cold" | "junk" };
type ChoiceAnswer = { type: "choice"; choice: string; confidence: number; ood: number };
type ScoreAnswer = { type: "score"; score: number; confidence: number; ood: number };

const STAGES = ["just curious", "researching", "evaluating vendors", "ready to buy"];
const QUESTIONS = {
  stage: {
    type: "score",
    instructions: "How close is this lead to buying?",
    criteria: STAGES,
  },
  segment: {
    type: "choice",
    instructions: "What kind of organisation is this lead from?",
    criteria: {
      enterprise: "large company, hundreds or thousands of employees, procurement",
      smb: "small or mid-sized business, startup, SaaS team",
      individual: "hobbyist, indie developer, student, personal email",
    },
  },
  kind: {
    type: "choice",
    instructions: "What is this inbound message?",
    criteria: {
      inquiry: "a potential customer asking about our product, pricing, demo, evaluation or use",
      vendor_pitch: "someone advertising their own services to us: SEO, outsourcing, developers for hire, marketing",
    },
  },
} as const;

// Scoring policy: plain code, easy to re-weight.
const SEGMENT_POINTS: Record<string, number> = { enterprise: 30, smb: 20, individual: 0 };
const PITCH_MIN_CONFIDENCE = 0.7; // only a confident "vendor_pitch" marks a lead as junk
const REVIEW_BELOW = 0.7; // uncertain segment or kind -> a person takes a look
function grade(points: number): "hot" | "warm" | "cold" {
  if (points >= 70) return "hot";
  if (points >= 45) return "warm";
  return "cold";
}

async function judge(lead: Lead) {
  const state = `Company: ${lead.company}\nMessage: ${lead.message}`;
  const res = await fetch(`${BASE_URL}/v1/systemone`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(KEY ? { authorization: `Bearer ${KEY}` } : {}) },
    body: JSON.stringify({ model: MODEL, state, questions: QUESTIONS }),
  });
  if (!res.ok) throw new Error(`OpenJev ${res.status}: ${await res.text()}`);
  return (await res.json()) as {
    engine?: { kind: string };
    answers: { stage: ScoreAnswer; segment: ChoiceAnswer; kind: ChoiceAnswer };
  };
}

const leads: Lead[] = readFileSync(new URL("./leads.jsonl", import.meta.url), "utf8")
  .split("\n")
  .filter((line) => line.trim())
  .map((line) => JSON.parse(line));

let agree = 0;
let engine = "unknown";
const ranked: { lead: Lead; points: number; label: string; review: boolean }[] = [];
for (const lead of leads) {
  const { engine: e, answers } = await judge(lead);
  engine = e?.kind ?? engine;
  const { stage, segment, kind } = answers;
  // stage.score is the expected position on the 0..3 scale, so it is already a smooth value.
  const stagePoints = (stage.score / (STAGES.length - 1)) * 70;
  const points = Math.round(stagePoints + (SEGMENT_POINTS[segment.choice] ?? 0));
  const isPitch = kind.choice === "vendor_pitch" && kind.confidence >= PITCH_MIN_CONFIDENCE;
  const label = isPitch ? "junk" : grade(points);
  const review = segment.confidence < REVIEW_BELOW || kind.confidence < REVIEW_BELOW || stage.ood >= 0.6;
  if (label === lead.expected) agree++;
  ranked.push({ lead, points: label === "junk" ? -1 : points, label, review });
}
ranked.sort((a, b) => b.points - a.points);
for (const r of ranked) {
  console.log(
    `${r.lead.id}  ${r.label.padEnd(5)} ${String(Math.max(r.points, 0)).padStart(3)} pts  ${r.lead.company}` +
      (r.review ? "  [check by hand]" : "") +
      (r.label === r.lead.expected ? "" : `   (labelled ${r.lead.expected})`),
  );
}
console.log(`\nengine=${engine}  agrees with the hand labels on ${agree}/${leads.length} sample leads`);
