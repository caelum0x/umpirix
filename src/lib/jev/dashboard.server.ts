import { getSql } from "@/lib/db";
import { listActivity, type ActivityRow } from "./activity.server";
import { listUsage, type UsageEvent } from "./usage.server";

/**
 * DB-backed, user-scoped dashboard aggregation (Foundation-1). One call powers
 * the console home: today's totals, a 14-day sparkline, top models, and the
 * most recent activity + usage.
 */

export type DashboardToday = {
  calls: number;
  input_tokens: number;
  output_tokens: number;
  tokens: number;
  p50_latency_ms: number;
  p95_latency_ms: number;
};

export type SparklinePoint = { day: string; calls: number; tokens: number };

/**
 * Local-first routing (AIK-9): of the decisions this account made in the last 14 days, how many
 * were answered with ZERO hosted escalation — the otsone local tier plus the deterministic engine
 * answered everything — and how the latency compares with decisions that had to escalate.
 *
 * Source of truth: `activity_log.meta_json`, written by `attributeUsage` in run.ts. `escalated`
 * is the explicit list of questions the cascade sent to a hosted model; a decision with an empty
 * or absent list was answered locally. `$ saved` is only shown when a per-call price is
 * configured (`OTSONE_HOSTED_USD_PER_CALL`), because inventing a price would turn a measured
 * number into a marketing number.
 */
export type RoutingSummary = {
  decisions: number;
  local_only: number;
  escalated: number;
  /** local_only / decisions, 0 when there were no decisions. */
  local_share: number;
  avg_latency_local_ms: number | null;
  avg_latency_escalated_ms: number | null;
  /** Avoided hosted calls = local_only. */
  hosted_calls_avoided: number;
  /** Estimated dollars avoided, only when OTSONE_HOSTED_USD_PER_CALL is set. */
  usd_per_call: number | null;
  usd_avoided_14d: number | null;
};
export type TopModel = { model: string; calls: number; tokens: number };

export type DashboardSummary = {
  today: DashboardToday;
  sparkline: SparklinePoint[];
  top_models: TopModel[];
  routing: RoutingSummary;
  recent_activity: ActivityRow[];
  recent_usage: UsageEvent[];
};

/** Everything the console home renders for `userId`, in one round of queries. */
export async function dashboardSummary(opts: {
  userId: string;
}): Promise<DashboardSummary> {
  const sql = await getSql();
  const userId = opts.userId;

  const todayRows = await sql.query<{
    calls: number;
    input_tokens: number;
    output_tokens: number;
    p50: number;
    p95: number;
  }>(
    `select count(*)::int as calls,
            coalesce(sum(input_tokens), 0)::bigint as input_tokens,
            coalesce(sum(output_tokens), 0)::bigint as output_tokens,
            coalesce(round(percentile_cont(0.5) within group (order by latency_ms)), 0)::int as p50,
            coalesce(round(percentile_cont(0.95) within group (order by latency_ms)), 0)::int as p95
     from usage_events
     where user_id = $1 and ts::date = now()::date`,
    [userId],
  );
  const t = todayRows[0];

  const routingRows = await sql.query<{
    decisions: number;
    local_only: number;
    avg_local: number | null;
    avg_escalated: number | null;
  }>(
    `select count(*)::int as decisions,
            count(*) filter (
              where coalesce(jsonb_array_length(meta_json->'escalated'), 0) = 0
            )::int as local_only,
            round(avg((meta_json->>'latency_ms')::numeric) filter (
              where coalesce(jsonb_array_length(meta_json->'escalated'), 0) = 0
            ))::int as avg_local,
            round(avg((meta_json->>'latency_ms')::numeric) filter (
              where coalesce(jsonb_array_length(meta_json->'escalated'), 0) > 0
            ))::int as avg_escalated
     from activity_log
     where user_id = $1 and kind = 'decision' and ts >= now() - interval '14 days'`,
    [userId],
  );
  const rr = routingRows[0] ?? { decisions: 0, local_only: 0, avg_local: null, avg_escalated: null };
  const priceRaw = typeof process !== "undefined" ? process.env.OTSONE_HOSTED_USD_PER_CALL : undefined;
  const price = priceRaw && Number.isFinite(Number(priceRaw)) ? Number(priceRaw) : null;
  const routing: RoutingSummary = {
    decisions: rr.decisions,
    local_only: rr.local_only,
    escalated: rr.decisions - rr.local_only,
    local_share: rr.decisions > 0 ? rr.local_only / rr.decisions : 0,
    avg_latency_local_ms: rr.avg_local,
    avg_latency_escalated_ms: rr.avg_escalated,
    hosted_calls_avoided: rr.local_only,
    usd_per_call: price,
    usd_avoided_14d: price === null ? null : Math.round(rr.local_only * price * 100) / 100,
  };

  const sparkline = await sql.query<SparklinePoint>(
    `with days as (
       select generate_series(
         (now() - interval '13 days')::date, now()::date, interval '1 day'
       )::date as day
     )
     select to_char(days.day, 'YYYY-MM-DD') as day,
            count(u.id)::int as calls,
            coalesce(sum(u.input_tokens + u.output_tokens), 0)::bigint as tokens
     from days
     left join usage_events u
       on u.user_id = $1 and u.ts::date = days.day
     group by days.day
     order by days.day`,
    [userId],
  );

  const top_models = await sql.query<TopModel>(
    `select model, count(*)::int as calls,
            coalesce(sum(input_tokens + output_tokens), 0)::bigint as tokens
     from usage_events
     where user_id = $1 and ts > now() - interval '7 days'
     group by model
     order by tokens desc
     limit 5`,
    [userId],
  );

  const [recent_activity, recent_usage] = await Promise.all([
    listActivity({ userId, limit: 8 }),
    listUsage({ userId, limit: 8 }),
  ]);

  return {
    today: {
      calls: t.calls,
      input_tokens: t.input_tokens,
      output_tokens: t.output_tokens,
      tokens: t.input_tokens + t.output_tokens,
      p50_latency_ms: t.p50,
      p95_latency_ms: t.p95,
    },
    sparkline,
    top_models,
    routing,
    recent_activity,
    recent_usage,
  };
}
