import { GOLD, type GoldReport } from "./gold.ts";
import { buildReliability, type CalPrediction, type CalibrationReport } from "./calibration.ts";
import type { Answer, SystemOneRequest, SystemOneResponse } from "./types.ts";

/**
 * Pure scoring logic for "Benchmark Submissions" (Geek Room hackathon
 * capability): everything here is deterministic, has no database or network
 * dependency, and is therefore directly unit-testable — the DB-backed wrapper
 * (benchmark-submissions.server.ts) imports from this module instead of
 * re-implementing any of it, mirroring the existing pure-engine /
 * `*.server.ts`-wrapper split used by calibration.ts + calibration-fit.ts and
 * audit-report.ts + audit-report.server.ts elsewhere in this file.
 *
 * A third party points their own typed-decision model at the SAME 93-case
 * gold calibration suite every OpenJev model is scored on
 * (src/lib/jev/gold.ts) and gets back the SAME accuracy/ECE/adaptive-ECE/
 * MCE/Brier/NLL numbers, computed by the SAME engine (`buildReliability` in
 * calibration.ts, `evalGoldWith` in gold.ts) the internal leaderboard harness
 * (scripts/leaderboard.mjs, src/lib/jev/leaderboard.ts) already uses — no
 * second, divergent scoring implementation. This mirrors
 * otsone/laya_mlx/eval_external.py's two engines (HttpEngine /
 * AnswersFileEngine), ported to TypeScript so the capability lives in the
 * real platform instead of a local CLI script.
 */

export type SubmissionSourceKind = "endpoint" | "answers";

export type QuestionTypeBreakdown = {
  qtype: "choice" | "noul" | "score";
  case_count: number;
  accuracy: number;
  avg_confidence: number;
  ece: number;
  adaptive_ece: number;
  mce: number;
  brier: number;
  nll: number;
};

export type SubmissionResult = {
  case_count: number;
  accuracy: number;
  strict_pass_rate: number;
  avg_confidence: number;
  ece: number;
  adaptive_ece: number;
  mce: number;
  brier: number;
  nll: number;
  by_type: QuestionTypeBreakdown[];
};

export class BenchmarkSubmissionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BenchmarkSubmissionError";
  }
}

function isAnswer(value: unknown): value is Answer {
  if (!value || typeof value !== "object") return false;
  const t = (value as { type?: unknown }).type;
  return t === "choice" || t === "noul" || t === "score";
}

/**
 * Normalize an uploaded answers payload into a gold-case-id -> (question-id ->
 * Answer) map, matching either shape a submitter is likely to produce (a flat
 * `{"<case id>": {<answers>}}` map, or `[{id, answers}, ...]`). Throws
 * `BenchmarkSubmissionError` listing any missing gold case id, same behavior
 * as `load_answers_payload` in otsone/laya_mlx/eval_external.py.
 */
export function parseAnswersPayload(raw: unknown): Record<string, Record<string, Answer>> {
  let byId: Record<string, unknown>;
  if (Array.isArray(raw)) {
    byId = {};
    raw.forEach((row, i) => {
      if (!row || typeof row !== "object" || !("id" in row) || !("answers" in row)) {
        throw new BenchmarkSubmissionError(
          `answers[${i}] must be an object with "id" and "answers" keys`,
        );
      }
      const { id, answers } = row as { id: unknown; answers: unknown };
      if (typeof id !== "string") {
        throw new BenchmarkSubmissionError(`answers[${i}].id must be a string`);
      }
      byId[id] = answers;
    });
  } else if (raw && typeof raw === "object") {
    byId = raw as Record<string, unknown>;
  } else {
    throw new BenchmarkSubmissionError(
      'answers must be a JSON object ({"<case id>": {<answers>}}) or an array of {id, answers} records',
    );
  }

  const missing = GOLD.filter((g) => !(g.id in byId)).map((g) => g.id);
  if (missing.length > 0) {
    throw new BenchmarkSubmissionError(
      `answers is missing ${missing.length} gold case id(s): ${missing.slice(0, 10).join(", ")}` +
        (missing.length > 10 ? ", ..." : ""),
    );
  }

  const perCaseAnswers: Record<string, Record<string, Answer>> = {};
  for (const g of GOLD) {
    const perCase = byId[g.id] as Record<string, unknown> | undefined;
    if (!perCase || typeof perCase !== "object") {
      throw new BenchmarkSubmissionError(`answers["${g.id}"] must be an object`);
    }
    for (const [qid, a] of Object.entries(perCase)) {
      if (!isAnswer(a)) {
        throw new BenchmarkSubmissionError(
          `answers["${g.id}"]["${qid}"] must have a "type" of "choice", "noul", or "score"`,
        );
      }
    }
    perCaseAnswers[g.id] = perCase as Record<string, Answer>;
  }
  return perCaseAnswers;
}

export type Runner = (req: SystemOneRequest) => Promise<SystemOneResponse | null>;

/**
 * Build a Runner that replays precomputed per-case answers, walking `GOLD` in
 * its own fixed order — the exact order `evalGoldWith` (gold.ts) iterates in,
 * so this never needs the case id `evalGoldWith`'s runner signature doesn't
 * pass it. Mirrors `AnswersFileEngine` in otsone/laya_mlx/eval_external.py.
 */
export function answersRunner(perCaseAnswers: Record<string, Record<string, Answer>>): Runner {
  let i = 0;
  return async (): Promise<SystemOneResponse | null> => {
    const g = GOLD[i];
    i += 1;
    if (!g) return null;
    const answers = perCaseAnswers[g.id];
    if (!answers) return null;
    return {
      model: "external-answers",
      answers,
      usage: { input_tokens: 0, output_tokens: 0 },
      latency_ms: 0,
    };
  };
}

/** `{usage: {input_tokens, output_tokens}}` when a submitter's endpoint
 * reports it on the response body; otherwise `null` (never fabricated). */
function extractUsage(json: Record<string, unknown>): { input_tokens: number; output_tokens: number } | null {
  const u = json.usage;
  if (!u || typeof u !== "object") return null;
  const input = (u as Record<string, unknown>).input_tokens;
  const output = (u as Record<string, unknown>).output_tokens;
  if (typeof input !== "number" || typeof output !== "number") return null;
  return { input_tokens: input, output_tokens: output };
}

/** `{cost_usd}` when a submitter's endpoint reports it; otherwise `null`. */
function extractCostUsd(json: Record<string, unknown>): number | null {
  const c = json.cost_usd;
  return typeof c === "number" && Number.isFinite(c) ? c : null;
}

/**
 * Build a Runner that POSTs `{state, questions}` to `url` and expects back
 * `{answers}` — the same contract `HttpEngine` in
 * otsone/laya_mlx/eval_external.py expects from a third-party endpoint. The
 * caller is responsible for validating `url` through the SSRF guard
 * (outbound-guard.server.ts) before calling this — this function makes no
 * safety decision about the URL itself, only shapes the HTTP call.
 *
 * `onOutcome`, when given, is called exactly once per invocation (success or
 * failure) with the real latency, error classification, and any
 * tokens/`cost_usd` the endpoint's own response body reported — the real
 * execution-trace signal `instrumentRunner` (above) attaches to each gold
 * case. Optional and side-effect-only: omitting it reproduces the exact
 * prior behavior byte-for-byte.
 */
export function endpointRunner(
  url: string,
  timeoutMs: number,
  onOutcome?: (outcome: EndpointCallOutcome) => void,
): Runner {
  return async (req: SystemOneRequest): Promise<SystemOneResponse | null> => {
    const start = performance.now();
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ state: req.state, questions: req.questions }),
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
      const latencyMs = performance.now() - start;
      if (!res.ok) {
        onOutcome?.({ latencyMs, errorKind: "server_error", tokensIn: null, tokensOut: null, costUsd: null });
        return null;
      }
      const json: unknown = await res.json().catch(() => null);
      if (!json || typeof json !== "object" || !("answers" in json)) {
        onOutcome?.({ latencyMs, errorKind: "malformed", tokensIn: null, tokensOut: null, costUsd: null });
        return null;
      }
      const answers = (json as { answers: unknown }).answers;
      if (!answers || typeof answers !== "object") {
        onOutcome?.({ latencyMs, errorKind: "malformed", tokensIn: null, tokensOut: null, costUsd: null });
        return null;
      }
      const usage = extractUsage(json as Record<string, unknown>);
      const costUsd = extractCostUsd(json as Record<string, unknown>);
      onOutcome?.({
        latencyMs,
        errorKind: null,
        tokensIn: usage?.input_tokens ?? null,
        tokensOut: usage?.output_tokens ?? null,
        costUsd,
      });
      return {
        model: "external-endpoint",
        answers: answers as Record<string, Answer>,
        usage: { input_tokens: usage?.input_tokens ?? 0, output_tokens: usage?.output_tokens ?? 0 },
        latency_ms: latencyMs,
      };
    } catch (err) {
      const latencyMs = performance.now() - start;
      const isTimeout = err instanceof Error && err.name === "TimeoutError";
      onOutcome?.({
        latencyMs,
        errorKind: isTimeout ? "timeout" : "network",
        tokensIn: null,
        tokensOut: null,
        costUsd: null,
      });
      return null;
    }
  };
}

// ─── Execution tracing + fault injection ────────────────────────────────────
//
// The Geek Room hackathon theme ("Build a Benchmarking Platform for AI
// Agents, Not Just Models") also asks for execution-step / tool-call / token
// / cost / time tracing, plus fault injection. Everything below is additive
// to the accuracy/calibration scoring above it: it instruments a `Runner`
// (whichever kind `createSubmission` built — endpoint or answers) without
// changing what it returns to `evalGoldWith`/`gradeCase`, so the existing
// scoring path and its tests are untouched.

/** What went wrong on one outbound call, when the caller can tell. `null`
 * means the call succeeded. */
export type FaultKind = "timeout" | "server_error" | "malformed";

/** Reported by `endpointRunner`'s optional `onOutcome` hook immediately after
 * each real HTTP round trip, so the tracing wrapper gets the REAL
 * classification of a genuine failure (not just injected ones) and any
 * tokens/cost the submitter's endpoint chose to report. */
export type EndpointCallOutcome = {
  latencyMs: number;
  errorKind: FaultKind | "network" | null;
  tokensIn: number | null;
  tokensOut: number | null;
  costUsd: number | null;
};

/** One gold case's execution trace. `steps`/`outboundCalls` are both 1 for
 * today's single-round-trip runners; kept as separate counters (rather than
 * one) so a future multi-step agent runner can report more than one outbound
 * call per step without a shape change. */
export type CaseTrace = {
  caseId: string;
  steps: number;
  outboundCalls: number;
  latencyMs: number;
  tokensIn: number | null;
  tokensOut: number | null;
  costUsd: number | null;
  error: boolean;
  errorKind: FaultKind | "network" | null;
  faultInjected: boolean;
};

/** Per-submission rollup of every `CaseTrace`, the shape persisted and
 * rendered on the leaderboard / submit-model trace view. */
export type SubmissionTrace = {
  caseCount: number;
  totalSteps: number;
  totalOutboundCalls: number;
  latencyP50Ms: number;
  latencyP95Ms: number;
  totalTokensIn: number | null;
  totalTokensOut: number | null;
  totalCostUsd: number | null;
  errorCount: number;
  timeoutCount: number;
  cases: CaseTrace[];
};

/** Deterministic fault-injection config: the SAME seed + rates always fault
 * the exact same gold cases the exact same way, so a robustness number is
 * reproducible, not a one-off roll. */
export type FaultInjectionConfig = {
  seed: number;
  timeoutRate: number;
  serverErrorRate: number;
  malformedRate: number;
};

export const DEFAULT_FAULT_INJECTION: FaultInjectionConfig = {
  seed: 1,
  timeoutRate: 0.1,
  serverErrorRate: 0.1,
  malformedRate: 0.1,
};

function clampRate(v: number | undefined): number {
  if (!Number.isFinite(v)) return 0;
  return Math.min(1, Math.max(0, v as number));
}

/** Validate + clamp a caller-supplied fault-injection config (from the API
 * request body), filling in `DEFAULT_FAULT_INJECTION`'s rates/seed for any
 * field the caller omitted. Returns `null` when `raw` itself is undefined
 * (fault injection not requested). */
export function normalizeFaultInjectionConfig(
  raw: Partial<FaultInjectionConfig> | undefined,
): FaultInjectionConfig | null {
  if (!raw) return null;
  return {
    seed: Number.isFinite(raw.seed) ? Math.trunc(raw.seed as number) : DEFAULT_FAULT_INJECTION.seed,
    timeoutRate: clampRate(raw.timeoutRate ?? DEFAULT_FAULT_INJECTION.timeoutRate),
    serverErrorRate: clampRate(raw.serverErrorRate ?? DEFAULT_FAULT_INJECTION.serverErrorRate),
    malformedRate: clampRate(raw.malformedRate ?? DEFAULT_FAULT_INJECTION.malformedRate),
  };
}

/** Deterministic 32-bit PRNG (mulberry32) — a seed fully determines every
 * fault decision this config makes, with no `Math.random()` anywhere in the
 * path. Returns a `() => number` in `[0, 1)`, same contract as `Math.random`. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Which fault (if any) one PRNG draw selects. The three rate buckets are
 * disjoint and checked in a fixed order so overlapping rates never
 * double-count the same draw (e.g. timeoutRate=0.1, serverErrorRate=0.1 ->
 * draws [0, 0.1) are a timeout, [0.1, 0.2) are a server error, never both). */
function pickFault(draw: number, cfg: FaultInjectionConfig): FaultKind | null {
  if (draw < cfg.timeoutRate) return "timeout";
  if (draw < cfg.timeoutRate + cfg.serverErrorRate) return "server_error";
  if (draw < cfg.timeoutRate + cfg.serverErrorRate + cfg.malformedRate) return "malformed";
  return null;
}

/** Same percentile formula `scoreRunner` uses in leaderboard.ts, duplicated
 * (not imported) because that function is file-local there — kept identical
 * on purpose so a p50/p95 number means the same thing on both pages. */
function percentile(sortedMs: readonly number[], p: number): number {
  if (sortedMs.length === 0) return 0;
  const idx = Math.min(sortedMs.length - 1, Math.max(0, Math.ceil((p / 100) * sortedMs.length) - 1));
  return sortedMs[idx]!;
}

function round4(x: number): number {
  return Math.round(x * 1e4) / 1e4;
}

function round6(x: number): number {
  return Math.round(x * 1e6) / 1e6;
}

/** Aggregate per-case traces into the submission-level summary. */
export function buildSubmissionTrace(cases: readonly CaseTrace[]): SubmissionTrace {
  const latencies = cases.map((c) => c.latencyMs).sort((a, b) => a - b);
  const tokensIn = cases.map((c) => c.tokensIn).filter((v): v is number => v != null);
  const tokensOut = cases.map((c) => c.tokensOut).filter((v): v is number => v != null);
  const costs = cases.map((c) => c.costUsd).filter((v): v is number => v != null);
  return {
    caseCount: cases.length,
    totalSteps: cases.reduce((s, c) => s + c.steps, 0),
    totalOutboundCalls: cases.reduce((s, c) => s + c.outboundCalls, 0),
    latencyP50Ms: round4(percentile(latencies, 50)),
    latencyP95Ms: round4(percentile(latencies, 95)),
    totalTokensIn: tokensIn.length ? tokensIn.reduce((a, b) => a + b, 0) : null,
    totalTokensOut: tokensOut.length ? tokensOut.reduce((a, b) => a + b, 0) : null,
    totalCostUsd: costs.length ? round6(costs.reduce((a, b) => a + b, 0)) : null,
    errorCount: cases.filter((c) => c.error).length,
    timeoutCount: cases.filter((c) => c.errorKind === "timeout").length,
    cases: cases.slice(),
  };
}

/**
 * Wrap a `Runner` with execution tracing and, when `faultInjection` is given,
 * deterministic fault injection. Calls happen in `GOLD`'s fixed iteration
 * order — the same order `evalGoldWith` drives any `Runner` in (and the same
 * assumption `answersRunner` above already relies on for its own internal
 * case counter) — so the Nth call this wrapper sees is always `GOLD[N]`,
 * letting it attribute a trace to the right case id without the `Runner`
 * signature itself carrying one.
 *
 * `getOutcome`, when given, is read immediately after the wrapped `runner`
 * settles and should return the REAL classification of that call
 * (`endpointRunner`'s optional `onOutcome` hook) — this gives genuine
 * endpoint failures the same errorKind granularity as injected ones, instead
 * of collapsing every non-fault miss into one generic bucket.
 *
 * Fault injection never makes an extra real network call: a `timeout`/
 * `server_error` fault short-circuits before `runner` is invoked at all
 * (consistent with the two failure modes meaning "the real call never came
 * back"); a `malformed` fault invokes `runner` for real, then empties the
 * returned `answers` so grading sees the same shape a genuinely broken
 * endpoint would produce (an unusable response, not a crash).
 */
export function instrumentRunner(
  runner: Runner,
  opts: {
    /** 1 for `endpointRunner` (one HTTP round trip per gold case), 0 for
     * `answersRunner` (a local replay makes no outbound call at all — so its
     * trace never fabricates token/cost numbers no provider reported). */
    outboundCallsPerCase: 0 | 1;
    getOutcome?: () => EndpointCallOutcome | null;
    faultInjection?: FaultInjectionConfig | null;
  },
): { runner: Runner; getTrace: () => SubmissionTrace } {
  const cases: CaseTrace[] = [];
  const draw = opts.faultInjection ? mulberry32(opts.faultInjection.seed) : null;
  let i = 0;

  const wrapped: Runner = async (req) => {
    const g = GOLD[i];
    i += 1;
    const caseId = g?.id ?? `case_${i}`;
    const start = performance.now();
    const hasOutbound = opts.outboundCallsPerCase > 0;

    if (draw && opts.faultInjection) {
      const fault = pickFault(draw(), opts.faultInjection);
      if (fault === "timeout" || fault === "server_error") {
        cases.push({
          caseId,
          steps: 1,
          outboundCalls: opts.outboundCallsPerCase,
          latencyMs: round4(Math.max(0, performance.now() - start)),
          tokensIn: null,
          tokensOut: null,
          costUsd: null,
          error: true,
          errorKind: fault,
          faultInjected: true,
        });
        return null;
      }
      if (fault === "malformed") {
        const response = await runner(req);
        const latencyMs = round4(Math.max(0, performance.now() - start));
        const outcome = opts.getOutcome?.() ?? null;
        cases.push({
          caseId,
          steps: 1,
          outboundCalls: opts.outboundCallsPerCase,
          latencyMs,
          tokensIn: hasOutbound ? response?.usage.input_tokens ?? outcome?.tokensIn ?? null : null,
          tokensOut: hasOutbound ? response?.usage.output_tokens ?? outcome?.tokensOut ?? null : null,
          costUsd: hasOutbound ? outcome?.costUsd ?? null : null,
          error: true,
          errorKind: "malformed",
          faultInjected: true,
        });
        // Empty (not null) answers: the call "succeeded" in the sense that a
        // response came back, but its payload is unusable — the same
        // distinction a real endpoint returning `{}` or a garbled body
        // would produce.
        return response ? { ...response, answers: {} } : null;
      }
    }

    const response = await runner(req);
    const latencyMs = round4(Math.max(0, performance.now() - start));
    const outcome = opts.getOutcome?.() ?? null;
    cases.push({
      caseId,
      steps: 1,
      outboundCalls: opts.outboundCallsPerCase,
      latencyMs,
      tokensIn: hasOutbound ? response?.usage.input_tokens ?? outcome?.tokensIn ?? null : null,
      tokensOut: hasOutbound ? response?.usage.output_tokens ?? outcome?.tokensOut ?? null : null,
      costUsd: hasOutbound ? outcome?.costUsd ?? null : null,
      error: !response,
      errorKind: response ? null : outcome?.errorKind ?? "network",
      faultInjected: false,
    });
    return response;
  };

  return { runner: wrapped, getTrace: () => buildSubmissionTrace(cases) };
}

/** Robustness: the SAME model's faulted-run accuracy vs its own clean-run
 * accuracy. 1.0 = faults had no measurable effect; 0 = the model's score
 * collapsed entirely under faults. `cleanAccuracy` of 0 reports robustness 0
 * rather than dividing by zero (a model that scored 0% clean has no
 * meaningful "relative" robustness to report). */
export type RobustnessReport = {
  config: FaultInjectionConfig;
  cleanAccuracy: number;
  faultedAccuracy: number;
  robustness: number;
  faultedTrace: SubmissionTrace;
};

export function buildRobustnessReport(
  config: FaultInjectionConfig,
  cleanAccuracy: number,
  faultedAccuracy: number,
  faultedTrace: SubmissionTrace,
): RobustnessReport {
  const robustness = cleanAccuracy > 0 ? Math.min(1, faultedAccuracy / cleanAccuracy) : 0;
  return { config, cleanAccuracy, faultedAccuracy, robustness: round4(robustness), faultedTrace };
}

export const MIN_TIMEOUT_MS = 1_000;
export const DEFAULT_TIMEOUT_MS = 15_000;
export const MAX_TIMEOUT_MS = 60_000;

/** Clamp a caller-supplied timeout (ms) to a sane range, defaulting when unset. */
export function clampTimeout(ms: number | undefined): number {
  if (!Number.isFinite(ms) || !ms) return DEFAULT_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.round(ms as number)));
}

/** Per-question-type reliability, reusing the same `buildReliability` engine
 * every other backend's calibration numbers come from (no separate math). */
export function byTypeBreakdown(predictions: readonly CalPrediction[]): QuestionTypeBreakdown[] {
  const types: Array<"choice" | "noul" | "score"> = ["choice", "noul", "score"];
  const out: QuestionTypeBreakdown[] = [];
  for (const qtype of types) {
    const subset = predictions.filter((p) => p.qtype === qtype);
    if (subset.length === 0) continue;
    const rep: CalibrationReport = buildReliability(subset);
    out.push({
      qtype,
      case_count: subset.length,
      accuracy: rep.overallAccuracy,
      avg_confidence: rep.avgConfidence,
      ece: rep.ece,
      adaptive_ece: rep.adaptiveEce,
      mce: rep.mce,
      brier: rep.brier,
      nll: rep.nll,
    });
  }
  return out;
}

/** Turn a full `GoldReport` (from `evalGoldWith`) into the persisted/returned
 * submission result shape: the overall numbers plus the per-type breakdown. */
export function toSubmissionResult(report: GoldReport): SubmissionResult {
  const strictTotal = report.passed + report.failed;
  return {
    case_count: report.caseCount,
    accuracy: report.calibration.overallAccuracy,
    strict_pass_rate: strictTotal ? report.passed / strictTotal : 0,
    avg_confidence: report.calibration.avgConfidence,
    ece: report.calibration.ece,
    adaptive_ece: report.calibration.adaptiveEce,
    mce: report.calibration.mce,
    brier: report.calibration.brier,
    nll: report.calibration.nll,
    by_type: byTypeBreakdown(report.predictions),
  };
}
