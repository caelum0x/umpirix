import type { SystemOneBifrostTelemetry } from "./types";

/**
 * Bifrost AI gateway integration (https://github.com/maximhq/bifrost, Maxim
 * AI's open-source LLM gateway — the Geek Room hackathon's "Bifrost" track).
 *
 * The gateway is run locally per its documented quickstart (`npx -y
 * @maximhq/bifrost`, listening on :8080 by default; this repo overrides the
 * port with `BIFROST_PORT`/`BIFROST_BASE_URL` to avoid clashing with other
 * local dev servers) and exposes a universal OpenAI-compatible endpoint,
 * `POST /v1/chat/completions`, that accepts `{"model":"<provider>/<model>",
 * ...}` for ANY configured provider — the provider slugs Bifrost documents
 * (anthropic, groq, ollama, openai, xai, …) are identical to the
 * `LlmProvider` ids this app already uses in `llm.server.ts`, so no
 * translation table is needed.
 *
 * `BENCH_LLM_GATEWAY=bifrost` is the config/env switch: when set,
 * `llm.server.ts` routes every provider call through `bifrostChatUrl()`
 * instead of hitting the provider directly (or through railyard). This
 * module owns the Bifrost-specific pieces: the URL/model helpers, the
 * optional `fallbacks` target used for the Bifrost-powered robustness run,
 * and `telemetryFromResponse`, which reads Bifrost's OWN per-call telemetry
 * back out of the SAME response it just returned — real measured
 * latency/provider/model/fallback data Bifrost itself attached to
 * `extra_fields`, verified empirically against a real local gateway run
 * (not guessed from docs):
 *
 *   {"extra_fields":{"routing_info":{"provider":"anthropic","model":
 *   "claude-opus-5","is_fallback":true,"primary_provider":"anthropic",
 *   "primary_model":"claude-totally-fake-model-xyz","requested_provider":
 *   "anthropic","requested_model":"claude-totally-fake-model-xyz"},
 *   "provider":"anthropic","resolved_model_used":"claude-opus-5",
 *   "latency":613,"upstream_latency":929}}
 *
 * (`GET /api/logs`, Bifrost's separate historical-log endpoint, needs a
 * dashboard admin account provisioned via `BIFROST_SETUP_TOKEN` — out of
 * scope for this local/CI integration, so this module deliberately does not
 * depend on it; every number here comes from the inference response
 * itself, which needs no additional auth.)
 */

/** Whether LLM calls should route through the Bifrost gateway instead of
 * hitting providers directly (or through railyard, which bifrost mode takes
 * priority over — see `callStructured` in llm.server.ts). */
export function bifrostGatewayEnabled(): boolean {
  return (process.env.BENCH_LLM_GATEWAY ?? "").trim().toLowerCase() === "bifrost";
}

/** Base URL of the locally-run Bifrost gateway. Defaults to the documented
 * quickstart port (`npx -y @maximhq/bifrost` listens on :8080 by default);
 * override with `BIFROST_BASE_URL` when running it on another port. */
export function bifrostBaseUrl(): string {
  const raw = process.env.BIFROST_BASE_URL?.trim().replace(/\/+$/, "");
  return raw || "http://localhost:8080";
}

/** Bifrost's universal OpenAI-compatible chat endpoint. */
export function bifrostChatUrl(): string {
  return `${bifrostBaseUrl()}/v1/chat/completions`;
}

/** Bifrost's wire format for "which model": `<provider>/<model>`. Bifrost's
 * own provider slugs (confirmed against its docs and a real local run)
 * match this app's `LlmProvider` ids verbatim for every provider we
 * support, so this is a literal join, not a lookup table. */
export function bifrostModelId(provider: string, model: string): string {
  return `${provider}/${model}`;
}

/**
 * Optional `provider/model` fallback target for the Bifrost-powered
 * robustness run (`BIFROST_FALLBACK_MODEL`, e.g.
 * `"anthropic/claude-opus-5"`). When set, it is passed as Bifrost's own
 * `fallbacks` array on every request — Bifrost's real server-side failover
 * deciding whether to use it (verified live: a deliberately-invalid primary
 * model made Bifrost itself retry the fallback model and return a real
 * answer, with `routing_info.is_fallback: true` on the response), not a
 * client-side retry this app writes itself.
 */
export function bifrostFallbackModel(): string | null {
  const raw = process.env.BIFROST_FALLBACK_MODEL?.trim();
  return raw || null;
}

/** The subset of Bifrost's real `extra_fields` response shape this app
 * reads (verified against a live local Bifrost v2.5.1 response; every field
 * is optional/defensive since the gateway may omit any of them). */
type BifrostExtraFields = {
  provider?: string;
  resolved_model_used?: string;
  original_model_requested?: string;
  latency?: number;
  upstream_latency?: number;
  routing_info?: {
    provider?: string;
    model?: string;
    is_fallback?: boolean;
    primary_provider?: string;
    primary_model?: string;
    requested_provider?: string;
    requested_model?: string;
  };
};

export type BifrostChatCompletion = {
  id?: string;
  model?: string;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  extra_fields?: BifrostExtraFields;
};

/**
 * Build `SystemOneBifrostTelemetry` straight from the gateway's OWN response
 * to the call that just happened — no second network round-trip, no
 * fabricated numbers: every field is either read from `extra_fields` or left
 * `null`/`false` when Bifrost did not report it (e.g. an older Bifrost build
 * without `extra_fields`, or the request hit an error path that skipped it).
 */
export function telemetryFromResponse(
  json: BifrostChatCompletion,
  requested: { provider: string; model: string },
): SystemOneBifrostTelemetry {
  const extra = json.extra_fields;
  const routing = extra?.routing_info;
  if (!extra) {
    return {
      gateway: "bifrost",
      requestId: typeof json.id === "string" ? json.id : null,
      provider: requested.provider,
      model: requested.model,
      source: "unavailable",
      latencyMs: null,
      tokensIn: null,
      tokensOut: null,
      costUsd: null,
      status: null,
      fallbackUsed: false,
    };
  }
  return {
    gateway: "bifrost",
    requestId: typeof json.id === "string" ? json.id : null,
    provider: extra.provider ?? routing?.provider ?? requested.provider,
    model: extra.resolved_model_used ?? routing?.model ?? json.model ?? requested.model,
    source: "response_body",
    // `latency` is Bifrost's own total request latency (gateway overhead +
    // upstream); prefer it over `upstream_latency` (the provider-only leg).
    latencyMs: typeof extra.latency === "number" ? extra.latency : null,
    tokensIn: typeof json.usage?.prompt_tokens === "number" ? json.usage.prompt_tokens : null,
    tokensOut: typeof json.usage?.completion_tokens === "number" ? json.usage.completion_tokens : null,
    // Bifrost's inference response does not include a per-call cost figure
    // without a dashboard-auth'd `/api/logs` lookup (see module doc) — left
    // `null` rather than estimated from tokens, consistent with this app's
    // "never fabricate a provider-reported number" rule elsewhere
    // (benchmark-scoring.ts's `extractCostUsd`).
    costUsd: null,
    status: "ok",
    fallbackUsed: routing?.is_fallback === true,
  };
}
