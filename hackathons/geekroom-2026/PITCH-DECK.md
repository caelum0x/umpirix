---
marp: true
theme: default
paginate: true
title: OpenJev — Benchmark Submissions
description: Geek Room Global AI Hackathon — Benchmarking Platform for AI Agents
---

# OpenJev — Benchmark Submissions
### A real benchmarking platform for AI agents, not just models
Geek Room Global AI Hackathon · Track: "Build a Benchmarking Platform for AI Agents, Not Just Models"

Read time: under 2 minutes as Markdown. Export to slides with Marp (command
below) for a projector/PDF/PPTX version. 11 slides (title + 10 numbered
sections below), separated by `---`.

**Export this deck to real slides, one command, no setup beyond Node:**

```bash
npx @marp-team/marp-cli@latest hackathons/geekroom-2026/PITCH-DECK.md \
  --pptx -o hackathons/geekroom-2026/PITCH-DECK.pptx
# or: --pdf -o PITCH-DECK.pdf   /   --html -o PITCH-DECK.html
```

---

## 1. The problem

Teams building AI agents and typed-decision models (routers, classifiers,
confidence-scored judges) almost always ship an **accuracy-only** eval: "we
got 85% right." That number hides the question that actually matters for an
agent you'd trust with real decisions — **how miscalibrated is its
confidence?** An agent that says "92% sure" and is wrong 1 in 3 times is
dangerous in a way raw accuracy never shows.

Calibration metrics that would catch this — ECE, adaptive ECE, MCE, Brier
score, NLL — exist in ML research but almost never show up in a reusable,
submit-your-model-and-get-scored **platform**. Every team that wants this
either skips it, or reinvents a one-off calibration script from scratch.
There is no honest, reusable, calibration-grade benchmarking harness a third
party can point their own model at and get back the same rigorous report an
internal team would get.

---

## 2. What OpenJev's Benchmark Submissions feature actually does

OpenJev already runs this evaluation internally, on its own models, on a
public `/leaderboard`. **Benchmark Submissions** opens that same harness to
anyone:

1. Go to `/submit-model`, give your model a label.
2. Point it at a live HTTP endpoint (OpenJev POSTs `{state, questions}`,
   your endpoint answers), **or** paste a precomputed answers JSON if you'd
   rather not stand up a live endpoint.
3. OpenJev runs the full 93-case gold suite through it and returns, in the
   same request: **accuracy, strict pass rate, ECE, adaptive ECE, MCE,
   Brier score, NLL** — overall and broken down per question type
   (choice / noul / score).
4. The submission appears live as a "Community submitted" row on the public
   `/leaderboard`, in the exact same table, same columns, as OpenJev's own
   models — not a separate, lesser page.

This is a first-class part of the real platform — a database-backed
subsystem with auth, quota, and a public feed — not a CLI script or a
demo page bolted on for the hackathon.

---

## 3. Real technical architecture

- **Migration**: `migrations/0011_external_benchmarks.sql` — two tables,
  `benchmark_submissions` (submitter, model label, source: endpoint or
  answers upload, status) and `benchmark_results` (one row overall, one row
  per question type: accuracy, strict pass, ECE, adaptive ECE, MCE, Brier,
  NLL).
- **One scoring engine, not two**: `src/lib/jev/benchmark-scoring.ts` builds
  an HTTP-endpoint runner or a precomputed-answers runner, then feeds both
  into the *exact same* `evalGoldWith` (`src/lib/jev/gold.ts`) and
  `buildReliability` (`src/lib/jev/calibration.ts`) that score OpenJev's own
  internal models. A third-party submission and `system-one`'s own
  leaderboard entry are graded by identical code — no divergent "benchmark
  mode" math that could quietly drift from the real thing.
- **Auth + quota, not an open hole**: `src/lib/jev/benchmark-submissions.server.ts`
  wraps the scoring engine with the platform's real
  `resolveConsoleUser` auth and real `checkQuota` rate-limit/quota system —
  the same tables (`key_quotas`, `usage_events`) every other `/api/v1/*`
  route uses. A submission costs quota like any other decision volume.
- **SSRF-guarded outbound calls**: `src/lib/jev/outbound-guard.server.ts`,
  a shared guard (extracted from the pre-existing outbound-webhooks
  protection, so there's one implementation instead of two that could
  drift) — rejects loopback / RFC1918-private / link-local / cloud-metadata
  / CGNAT targets, by both a literal-IP check and a real DNS-resolution
  check, before any submitted endpoint URL is ever called.
- **Real UI, in the real product**: `src/routes/leaderboard.tsx` renders
  completed submissions as extra rows in the same gold-suite table; the new
  `src/routes/submit-model.tsx` is the real submission form, linked from the
  leaderboard header.
- **Real API**: `src/routes/api/v1/benchmark-submissions.ts`
  (auth + quota enforced, `GET`/`POST`) and
  `.../benchmark-submissions.leaderboard.ts` (public, unauthenticated feed
  for the page).

---

## 4. Real proof it works

This was run end to end against a real local server, not described from
source and not simulated:

A 93-case answers payload — built from OpenJev's own `system-one` engine's
real answers — was submitted through the actual `/submit-model` browser UI
(filled the label field, pasted the JSON, clicked "Submit and score," in a
real headless-browser session). It returned:

```
ACCURACY 85.6%   STRICT PASS 100.0%   ECE 0.096   ADAPTIVE ECE 0.081
MCE 0.806        BRIER 0.127          NLL 0.828   CASES 93

choice  n=48  accuracy=87.5%  ece=0.136  brier=0.132  nll=1.292
noul    n=32  accuracy=78.1%  ece=0.124  brier=0.159  nll=0.484
score   n=17  accuracy=94.1%  ece=0.025  brier=0.049  nll=0.162
```

These numbers are **byte-identical** to `evalGold("system-one")`'s own
internal report — proof the external-submission path is scored by the real
engine, not a second, possibly-looser one built just to look good for a
demo. The submission then showed up live as a "Community submitted" row on
`/leaderboard`, confirmed with a post-hydration screenshot (not just the
server-rendered shell).

The SSRF guard was exercised for real too: submitting a loopback URL
(`http://127.0.0.1:.../leaderboard`) and the cloud-metadata address
(`http://169.254.169.254/latest/meta-data`) both returned real 400
rejections before any outbound request was attempted.

```
npm run typecheck   # clean
npm test             # 138 passed, 1 pre-existing skip, 0 failed
npm run gold          # 61 passed, 0 failed (unchanged by this work)
```

---

## 5. Honest scope and limitations

- **Self-host only.** There is no hosted `openjev.com` a judge can submit a
  model to right now — clone the repo and run `npm run dev` (or Docker) to
  try it. This deck does not claim a public SaaS instance exists.
- **The gold set is OpenJev's own.** 93 customer-support/agent-style
  choice/score/noul cases, including out-of-scope probes. This is a real,
  working calibration-grade harness for typed-decision models — not an
  independently-curated, cross-domain benchmark suite covering every
  possible agent task. A team benchmarking a very different kind of agent
  would still need their own gold cases in this JSON shape.
- **Synchronous, not queued.** Submissions run inline in the request (no
  background job queue exists in this app yet) — an endpoint submission is
  up to 93 sequential HTTP calls to the submitter's server, so a slow
  endpoint makes a submission slow, not a crash, but a real limitation.
- **No real third-party competitor numbers are claimed.** The numbers above
  are real and reproducible, but they are `system-one` replaying its own
  answers through the external path — shown to prove the pipeline is
  correct and honest, not to claim a competitive result against another
  team's model.
- **SSRF guard is submission-time, not continuous.** It validates the URL
  before calling it; it does not defend against an endpoint that is
  compromised *after* that check (shared, known limitation of the
  outbound-webhooks protection this guard was extracted from).

---

## 6. Explanation of how AI is used in the solution

Two distinct, honest roles — neither is "call an LLM and hope":

1. **The thing being benchmarked is AI.** Every submission scores a
   *typed-decision model* — the kind of judgment an AI agent makes between
   tool calls (classify, route, gate, score-with-confidence). OpenJev's own
   leaderboard models (`system-one`, lexical baselines) are exactly this
   shape, and so is anything a third party submits.
2. **The benchmarking math itself is calibration science, not an LLM
   judge.** Accuracy/strict-pass/ECE/adaptive-ECE/MCE/Brier/NLL are computed
   deterministically from the submitted model's own stated confidence vs.
   the gold answer (`src/lib/jev/calibration.ts`) — there is no
   LLM-as-judge step that could itself be miscalibrated or inconsistent
   between runs. That determinism is a deliberate design choice: a
   benchmarking platform that scores AI with more AI (an LLM judge) inherits
   the judge's own unreliability; this one doesn't.
3. **Where OpenJev's wider platform does call an LLM** (outside the
   benchmarking feature itself): the typed-decision engine can be backed by
   a hosted LLM provider (`src/lib/jev/llm.server.ts`, forced tool-call
   answers from Anthropic/OpenAI-compatible APIs) as one of several
   interchangeable engines behind the same typed contract — a submitter can
   benchmark an LLM-backed agent exactly the same way as a pure classifier,
   because the harness only cares about the `{choice/noul/score,
   confidence}` shape coming back, not what produced it.

---

## 7. Why this matters, and what's next

Model benchmarking has converged on "did it get the right answer." Agent
benchmarking needs a second axis: **can you trust the confidence it
reported?** Benchmark Submissions makes that axis a one-form, no-setup
check for anyone, reusing a production calibration engine instead of asking
every team to write their own ECE/Brier/NLL math from scratch.

Roadmap if this keeps going past the hackathon (honest, not promised —
none of this is built yet):
- A hosted, public OpenJev instance so a judge (or anyone) can submit
  without cloning the repo.
- A background job queue so endpoint submissions don't block on 93
  sequential round trips.
- Pluggable gold sets, so a team can benchmark a different kind of agent on
  this same calibration-grade engine, not just OpenJev's own case set.
- Execution-trace metrics (steps, tool calls, tokens, cost, wall-clock time
  per run) and fault-injection scenarios (failing tools, an unavailable
  model, misleading instructions) layered on top of the existing
  accuracy/calibration score — the harness already gates real tool calls
  with typed decisions (`src/lib/jev/loop.ts`, `src/lib/jev/compact.ts`) in
  the wider platform; recording those as first-class benchmark columns is
  the next real increment, not yet built.

**Repo:** `github.com/caelum0x/openjev` · **Try it live (self-hosted):**
`/leaderboard` and `/submit-model` after `npm run dev` · **Full writeup:**
`hackathons/geekroom-2026/HACKATHON-SUBMISSION.md`

---

## 8. Judging-criteria map

| Criterion | Where it's covered |
|---|---|
| Innovation | Slide 1–2: calibration (not just accuracy) as a public, submit-and-score platform feature — not a research notebook |
| Technical execution | Slide 3, 4: real migration + one shared scoring engine + auth/quota + SSRF guard, verified end-to-end, not described |
| Problem & potential impact | Slide 1, 7: miscalibrated-confidence risk in deployed agents; roadmap to execution-trace + fault-injection scoring |
| Use of AI | Slide 6: what's benchmarked (typed-decision/agent models), how scoring stays deterministic, how LLM-backed agents plug in |
| User experience | Slide 2, 4: one form (`/submit-model`), same table as the native leaderboard, no separate "community" tier |
| Scalability & potential | Slide 7: pluggable gold sets, hosted instance, job queue, execution-trace/fault-injection extensions |

---

## 9. Team

Built and maintained by the OpenJev project (`github.com/caelum0x`) as the
open-source decision substrate behind a small products portfolio — this
hackathon entry is a real feature of a real, already-running platform, not a
team assembled for the event or a repo created for the submission. The
Benchmark Submissions subsystem itself (migration 0011, `benchmark-scoring.ts`,
`benchmark-submissions.server.ts`, `outbound-guard.server.ts`,
`submit-model.tsx`) was built in commit `c70f3d0` on 2026-11-07, inside the
hackathon's official Nov 1–15 build window; the surrounding OpenJev platform
is the pre-existing infrastructure Rule 1 explicitly allows reusing.

---

## 10. Links

**Repo:** `github.com/caelum0x/openjev` · **Try it live (self-hosted):**
`/leaderboard` and `/submit-model` after `npm run dev` · **Full writeup:**
`hackathons/geekroom-2026/HACKATHON-SUBMISSION.md` · **Demo video:**
`hackathons/geekroom-2026/demo.mp4`
