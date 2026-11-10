import { getSql } from "@/lib/db";
import { assertSafeOutboundUrl, isValidOutboundUrl } from "./outbound-guard.server.ts";
import { evalGoldWith, GOLD, type GoldReport } from "./gold.ts";
import {
  answersRunner,
  BenchmarkSubmissionError,
  buildRobustnessReport,
  clampTimeout,
  endpointRunner,
  instrumentRunner,
  normalizeFaultInjectionConfig,
  parseAnswersPayload,
  toSubmissionResult,
  type EndpointCallOutcome,
  type FaultInjectionConfig,
  type QuestionTypeBreakdown,
  type RobustnessReport,
  type Runner,
  type SubmissionResult,
  type SubmissionSourceKind,
  type SubmissionTrace,
} from "./benchmark-scoring.ts";
import type { Answer } from "./types.ts";

export {
  BenchmarkSubmissionError,
  type FaultInjectionConfig,
  type RobustnessReport,
  type SubmissionSourceKind,
  type SubmissionResult,
  type SubmissionTrace,
};

/**
 * DB-backed, user-scoped wrapper around the pure scoring logic in
 * benchmark-scoring.ts. See that file's header for the full design note on
 * why this capability reuses the real gold suite + calibration engine
 * instead of a second implementation.
 *
 * Runs synchronously inside the request (same pattern as `createEvalRun` in
 * evals.server.ts): there is no background job queue in this app, so the
 * whole gold suite (93 cases) is scored before the API responds. For an
 * "endpoint" submission that is up to 93 sequential HTTP round trips to the
 * submitter's server — seconds, not hours, but a known, documented
 * limitation (see otsone/hackathons/geekroom-2026/HACKATHON-SUBMISSION.md)
 * rather than a hidden one.
 *
 * Every run is wrapped with `instrumentRunner` (benchmark-scoring.ts) to
 * capture an execution trace — steps, outbound/tool-call count, wall-clock
 * latency p50/p95, tokens + cost when the submitter's endpoint reports them,
 * and error/timeout counts — alongside the accuracy/calibration result.
 * When the caller opts into `faultInjection`, the WHOLE suite is additionally
 * re-run a second time through a deterministic fault-injecting wrapper
 * (injected timeouts/5xx/malformed responses at configurable rates, seeded
 * for reproducibility) and the two runs' accuracy are compared into a
 * `robustness` score — the "Not Just Models" half of the hackathon theme.
 */

export type BenchmarkSubmission = {
  id: string;
  user_id: string;
  model_label: string;
  source_kind: SubmissionSourceKind;
  endpoint_url: string | null;
  status: "pending" | "running" | "completed" | "failed";
  error_message: string | null;
  case_count: number;
  submitted_at: number; // epoch millis
  completed_at: number | null; // epoch millis
  result?: SubmissionResult | null;
  /** Execution trace of the clean run. Null until the submission completes
   * (or when it fails before any case was traced). */
  trace?: SubmissionTrace | null;
  /** The fault-injection config actually used, when the caller requested it;
   * otherwise null (no second, faulted run was made). */
  faultInjection?: FaultInjectionConfig | null;
  /** Faulted-vs-clean accuracy comparison, present only alongside
   * `faultInjection`. */
  robustness?: RobustnessReport | null;
};

/** Request body accepted by POST /api/v1/benchmark-submissions. */
export type CreateSubmissionInput = {
  userId: string;
  modelLabel: string;
  sourceKind: SubmissionSourceKind;
  endpointUrl?: string;
  /** `{"<gold case id>": {<answers>}, ...}` or `[{id, answers}, ...]`. */
  answers?: unknown;
  /** Extra HTTP timeout for each endpoint call, in ms (default 15000, max 60000). */
  timeoutMs?: number;
  /** Opt-in stress test: re-run the whole suite a second time with
   * deterministically injected timeouts/5xx/malformed responses and report
   * robustness (faulted accuracy vs. the clean run's). Omit, or set
   * `enabled: false`, to skip it (default — this doubles outbound calls for
   * "endpoint" submissions, so it is never on by default). */
  faultInjection?: { enabled: boolean } & Partial<FaultInjectionConfig>;
};

function suffix(): string {
  return Math.random().toString(36).slice(2, 10);
}

/**
 * Create a submission, validate its source, run the full gold suite through
 * it (via the shared engine), and persist both the submission row and its
 * overall + per-question-type results. Returns the completed (or failed)
 * submission — there is no separate "poll for status" step because the run
 * happens inline.
 */
export async function createSubmission(
  input: CreateSubmissionInput,
): Promise<BenchmarkSubmission> {
  const modelLabel = input.modelLabel.trim();
  if (!modelLabel) throw new BenchmarkSubmissionError("modelLabel is required");
  if (modelLabel.length > 120) {
    throw new BenchmarkSubmissionError("modelLabel must be 120 characters or fewer");
  }

  let endpointUrl: string | null = null;
  let answersJson: Record<string, Record<string, Answer>> | null = null;
  const timeoutMs = clampTimeout(input.timeoutMs);
  // 1 HTTP round trip per gold case for "endpoint", 0 for a local "answers"
  // replay — threaded into instrumentRunner so it never reports fabricated
  // tokens/cost for a submission that made no real outbound call.
  const outboundCallsPerCase: 0 | 1 = input.sourceKind === "endpoint" ? 1 : 0;

  /** Build a fresh traced runner for this submission's source. Called once
   * for the clean run and, when fault injection is requested, a second time
   * for the faulted run — a fresh `endpointRunner` per pass so each pass's
   * `onOutcome` callback only ever reflects that pass's own calls. */
  function buildTracedRunner(faultInjection: FaultInjectionConfig | null): {
    runner: Runner;
    getTrace: () => SubmissionTrace;
  } {
    let outcome: EndpointCallOutcome | null = null;
    let runner: Runner;
    if (input.sourceKind === "endpoint") {
      runner = endpointRunner(endpointUrl as string, timeoutMs, (o) => {
        outcome = o;
      });
    } else {
      runner = answersRunner(answersJson as Record<string, Record<string, Answer>>);
    }
    return instrumentRunner(runner, {
      outboundCallsPerCase,
      getOutcome: input.sourceKind === "endpoint" ? () => outcome : undefined,
      faultInjection,
    });
  }

  if (input.sourceKind === "endpoint") {
    const url = input.endpointUrl?.trim();
    if (!url || !isValidOutboundUrl(url)) {
      throw new BenchmarkSubmissionError(
        "endpointUrl must be a public http(s) URL (not localhost/private/link-local)",
      );
    }
    await assertSafeOutboundUrl(url);
    endpointUrl = url;
  } else if (input.sourceKind === "answers") {
    answersJson = parseAnswersPayload(input.answers);
  } else {
    throw new BenchmarkSubmissionError('sourceKind must be "endpoint" or "answers"');
  }

  const faultInjectionRequested = input.faultInjection?.enabled
    ? normalizeFaultInjectionConfig(input.faultInjection)
    : null;

  const clean = buildTracedRunner(null);

  const sql = await getSql();
  const id = `bmk_${Date.now().toString(36)}${suffix()}`;
  await sql.query(
    `insert into benchmark_submissions
       (id, user_id, model_label, source_kind, endpoint_url, answers_json, status, case_count)
     values ($1, $2, $3, $4, $5, $6::jsonb, 'running', $7)`,
    [
      id,
      input.userId,
      modelLabel,
      input.sourceKind,
      endpointUrl,
      answersJson ? JSON.stringify(answersJson) : null,
      GOLD.length,
    ],
  );

  let report: GoldReport;
  try {
    report = await evalGoldWith(clean.runner);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Evaluation failed";
    // Best-effort: persist whatever partial execution trace the clean run
    // produced before it threw, so a mid-run failure is still inspectable
    // (e.g. which cases got a response before the unexpected exception).
    const partialTrace = clean.getTrace();
    await sql.query(
      `update benchmark_submissions
         set status = 'failed', error_message = $2, completed_at = now(),
             execution_trace = $3::jsonb
       where id = $1`,
      [id, message, JSON.stringify({ clean: partialTrace, robustness: null })],
    );
    return (await getSubmission(input.userId, id)) as BenchmarkSubmission;
  }

  const result = toSubmissionResult(report);
  const cleanTrace = clean.getTrace();

  // Opt-in stress test: re-run the whole suite a second time through a
  // deterministic fault-injecting wrapper and compare its accuracy to the
  // clean run's. A fresh runner/trace (not a reused one) so this pass's
  // outbound calls and errors are counted on their own, not mixed with the
  // clean run's.
  let robustness: RobustnessReport | null = null;
  if (faultInjectionRequested) {
    const faulted = buildTracedRunner(faultInjectionRequested);
    try {
      const faultedReport = await evalGoldWith(faulted.runner);
      const faultedResult = toSubmissionResult(faultedReport);
      robustness = buildRobustnessReport(
        faultInjectionRequested,
        result.accuracy,
        faultedResult.accuracy,
        faulted.getTrace(),
      );
    } catch {
      // The faulted pass itself threw (faults are injected inline, not by
      // crashing the harness, so this should be rare) — skip robustness
      // rather than fail a submission whose clean run already succeeded.
      robustness = null;
    }
  }
  await sql.query(
    `insert into benchmark_results
       (id, submission_id, qtype, case_count, accuracy, strict_pass_rate,
        avg_confidence, ece, adaptive_ece, mce, brier, nll)
     values ($1, $2, 'overall', $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      `${id}_overall`,
      id,
      result.case_count,
      result.accuracy,
      result.strict_pass_rate,
      result.avg_confidence,
      result.ece,
      result.adaptive_ece,
      result.mce,
      result.brier,
      result.nll,
    ],
  );
  for (const t of result.by_type) {
    await sql.query(
      `insert into benchmark_results
         (id, submission_id, qtype, case_count, accuracy, strict_pass_rate,
          avg_confidence, ece, adaptive_ece, mce, brier, nll)
       values ($1, $2, $3, $4, $5, null, $6, $7, $8, $9, $10, $11)`,
      [
        `${id}_${t.qtype}`,
        id,
        t.qtype,
        t.case_count,
        t.accuracy,
        t.avg_confidence,
        t.ece,
        t.adaptive_ece,
        t.mce,
        t.brier,
        t.nll,
      ],
    );
  }
  await sql.query(
    `update benchmark_submissions
       set status = 'completed', completed_at = now(),
           execution_trace = $2::jsonb, fault_injection = $3::jsonb
     where id = $1`,
    [
      id,
      JSON.stringify({ clean: cleanTrace, robustness }),
      faultInjectionRequested ? JSON.stringify(faultInjectionRequested) : null,
    ],
  );

  return (await getSubmission(input.userId, id)) as BenchmarkSubmission;
}

type SubmissionRow = {
  id: string;
  user_id: string;
  model_label: string;
  source_kind: SubmissionSourceKind;
  endpoint_url: string | null;
  status: BenchmarkSubmission["status"];
  error_message: string | null;
  case_count: number;
  submitted_at: number;
  completed_at: number | null;
  /** Raw jsonb columns — `{clean, robustness}` and the fault-injection
   * config, both null until the submission reaches a terminal state. Parsed
   * out into `trace`/`robustness`/`faultInjection` by `attachResult` rather
   * than returned to callers in this raw shape. */
  execution_trace: { clean: SubmissionTrace; robustness: RobustnessReport | null } | null;
  fault_injection: FaultInjectionConfig | null;
};

const SUBMISSION_COLS = `
  id, user_id, model_label, source_kind, endpoint_url, status, error_message, case_count,
  (extract(epoch from submitted_at) * 1000)::bigint as submitted_at,
  (extract(epoch from completed_at) * 1000)::bigint as completed_at,
  execution_trace, fault_injection`;

async function attachResult(row: SubmissionRow): Promise<BenchmarkSubmission> {
  const { execution_trace, fault_injection, ...base } = row;
  const trace = execution_trace?.clean ?? null;
  const robustness = execution_trace?.robustness ?? null;
  const faultInjection = fault_injection ?? null;
  if (row.status !== "completed") {
    return { ...base, result: null, trace, robustness, faultInjection };
  }
  const sql = await getSql();
  const results = await sql.query<{
    qtype: string;
    case_count: number;
    accuracy: number | null;
    strict_pass_rate: number | null;
    avg_confidence: number | null;
    ece: number | null;
    adaptive_ece: number | null;
    mce: number | null;
    brier: number | null;
    nll: number | null;
  }>(
    `select qtype, case_count, accuracy, strict_pass_rate, avg_confidence,
            ece, adaptive_ece, mce, brier, nll
     from benchmark_results where submission_id = $1`,
    [row.id],
  );
  const overall = results.find((r) => r.qtype === "overall");
  const byType: QuestionTypeBreakdown[] = results
    .filter((r) => r.qtype !== "overall")
    .map((r) => ({
      qtype: r.qtype as QuestionTypeBreakdown["qtype"],
      case_count: r.case_count,
      accuracy: r.accuracy ?? 0,
      avg_confidence: r.avg_confidence ?? 0,
      ece: r.ece ?? 0,
      adaptive_ece: r.adaptive_ece ?? 0,
      mce: r.mce ?? 0,
      brier: r.brier ?? 0,
      nll: r.nll ?? 0,
    }));
  if (!overall) return { ...base, result: null, trace, robustness, faultInjection };
  return {
    ...base,
    trace,
    robustness,
    faultInjection,
    result: {
      case_count: overall.case_count,
      accuracy: overall.accuracy ?? 0,
      strict_pass_rate: overall.strict_pass_rate ?? 0,
      avg_confidence: overall.avg_confidence ?? 0,
      ece: overall.ece ?? 0,
      adaptive_ece: overall.adaptive_ece ?? 0,
      mce: overall.mce ?? 0,
      brier: overall.brier ?? 0,
      nll: overall.nll ?? 0,
      by_type: byType,
    },
  };
}

/** One submission (scoped to the user), with its result when completed. */
export async function getSubmission(
  userId: string,
  id: string,
): Promise<BenchmarkSubmission | null> {
  const sql = await getSql();
  const rows = await sql.query<SubmissionRow>(
    `select ${SUBMISSION_COLS} from benchmark_submissions where id = $1 and user_id = $2`,
    [id, userId],
  );
  if (rows.length === 0) return null;
  return attachResult(rows[0]);
}

/** A user's submissions, newest first. */
export async function listSubmissions(userId: string, limit = 50): Promise<BenchmarkSubmission[]> {
  const sql = await getSql();
  const rows = await sql.query<SubmissionRow>(
    `select ${SUBMISSION_COLS} from benchmark_submissions
     where user_id = $1
     order by submitted_at desc
     limit $2`,
    [userId, Math.min(Math.max(limit, 1), 200)],
  );
  return Promise.all(rows.map(attachResult));
}

/**
 * Every completed submission across all users, for the public leaderboard —
 * only the fields the leaderboard table needs (no endpoint URLs, no raw
 * answers payloads, no user id). Newest first, capped at `limit`.
 */
export async function listPublicLeaderboardSubmissions(
  limit = 100,
): Promise<
  Array<{
    id: string;
    model_label: string;
    submitted_at: number;
    result: SubmissionResult;
    trace: SubmissionTrace | null;
    robustness: RobustnessReport | null;
  }>
> {
  const sql = await getSql();
  const rows = await sql.query<{
    id: string;
    model_label: string;
    submitted_at: number;
    execution_trace: { clean: SubmissionTrace; robustness: RobustnessReport | null } | null;
    r_case_count: number;
    r_accuracy: number | null;
    r_strict_pass_rate: number | null;
    r_avg_confidence: number | null;
    r_ece: number | null;
    r_adaptive_ece: number | null;
    r_mce: number | null;
    r_brier: number | null;
    r_nll: number | null;
  }>(
    `select s.id, s.model_label,
            (extract(epoch from s.submitted_at) * 1000)::bigint as submitted_at,
            s.execution_trace,
            r.case_count as r_case_count, r.accuracy as r_accuracy,
            r.strict_pass_rate as r_strict_pass_rate, r.avg_confidence as r_avg_confidence,
            r.ece as r_ece, r.adaptive_ece as r_adaptive_ece, r.mce as r_mce,
            r.brier as r_brier, r.nll as r_nll
     from benchmark_submissions s
     join benchmark_results r on r.submission_id = s.id and r.qtype = 'overall'
     where s.status = 'completed'
     order by s.submitted_at desc
     limit $1`,
    [Math.min(Math.max(limit, 1), 500)],
  );
  return rows.map((r) => ({
    id: r.id,
    model_label: r.model_label,
    submitted_at: r.submitted_at,
    trace: r.execution_trace?.clean ?? null,
    robustness: r.execution_trace?.robustness ?? null,
    result: {
      case_count: r.r_case_count,
      accuracy: r.r_accuracy ?? 0,
      strict_pass_rate: r.r_strict_pass_rate ?? 0,
      avg_confidence: r.r_avg_confidence ?? 0,
      ece: r.r_ece ?? 0,
      adaptive_ece: r.r_adaptive_ece ?? 0,
      mce: r.r_mce ?? 0,
      brier: r.r_brier ?? 0,
      nll: r.r_nll ?? 0,
      by_type: [],
    },
  }));
}
