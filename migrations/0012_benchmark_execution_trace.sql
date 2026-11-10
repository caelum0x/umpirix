-- Execution-trace + fault-injection half of "Benchmark Submissions" (Geek
-- Room hackathon theme: "Build a Benchmarking Platform for AI Agents, Not
-- Just Models" asks for execution-step/tool-call/token/cost/time tracing
-- plus fault injection, in addition to the accuracy/calibration scoring
-- 0011_external_benchmarks.sql already shipped).
--
-- Both columns are additive and nullable: existing rows (scored before this
-- shipped) keep both null and render with no trace/robustness columns, the
-- same "Not yet measured" pattern the leaderboard already uses elsewhere —
-- no backfill needed, no existing query breaks.
--
-- execution_trace: {"clean": SubmissionTrace, "robustness": RobustnessReport | null}
--   (src/lib/jev/benchmark-scoring.ts) — the clean run's per-case trace
--   (steps, outbound calls, latency p50/p95, tokens, cost, errors) plus, when
--   fault injection was requested, the faulted run's own trace and the
--   faulted-vs-clean accuracy comparison.
-- fault_injection: the FaultInjectionConfig actually used (seed + rates),
--   when the caller opted in; null otherwise. Duplicated out of
--   execution_trace.robustness.config so the leaderboard query can select it
--   without parsing the larger trace blob.

alter table benchmark_submissions
  add column if not exists execution_trace jsonb,
  add column if not exists fault_injection jsonb;
