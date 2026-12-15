/**
 * Distribution-free guarantees for typed-decision gates (AIK-76).
 *
 * Two promises, deliberately kept apart because conflating them is how gate
 * claims go wrong:
 *
 *  1. Marginal coverage (split conformal). For a classifier with probabilities
 *     p(y | x), the prediction set C(x) = { y : p(y) >= 1 - q } with q the
 *     ceil((n+1)(1-alpha))-th smallest calibration nonconformity score (1 - p)
 *     contains the true label with probability >= 1 - alpha on a fresh
 *     exchangeable point. A singleton set is NOT a conditional error guarantee:
 *     the only free bound is P(wrong | singleton) <= (1-alpha)/P(singleton).
 *
 *  2. Per-request risk (conformal risk control, Angelopoulos et al.). For an
 *     acceptance rule "answer iff confidence >= lambda", loss = 1 when accepted
 *     and wrong, CRC chooses
 *
 *       lambda_hat = inf { lambda : n/(n+1) * R_hat(lambda) + 1/(n+1) <= alpha }
 *
 *     which guarantees E[loss at lambda_hat] <= alpha — at most an alpha share
 *     of requests is answered wrongly. No multiplicity correction is needed
 *     because the bound is on the expectation of the selected rule itself.
 *     (The naive "keep the best passing threshold over a grid" version, and a
 *     fixed-sequence LTT starting at n = 1, both fail — measured in
 *     ai-knowledges/research/2026-12-conformal-gates/RESULT.md §4.)
 *
 * Pure, no I/O, no dependencies. Tested in conformal.test.ts.
 */

import type { CalSample } from "./calibration-fit.ts";

/** Clamp alpha into (0, 1); throws on values outside the open interval. */
function checkAlpha(alpha: number): number {
  if (!(alpha > 0 && alpha < 1)) {
    throw new RangeError(`alpha must be in (0, 1), got ${alpha}`);
  }
  return alpha;
}

/**
 * Split-conformal quantile: the ceil((n+1)(1-alpha))-th smallest calibration
 * score, or 1 when that rank exceeds n (which makes the set cover every label,
 * i.e. coverage = 1 by construction, the finite-sample price of a tiny
 * calibration set). Returns null for an empty calibration set.
 */
export function conformalQuantile(scores: readonly number[], alpha: number): number | null {
  checkAlpha(alpha);
  const n = scores.length;
  if (n === 0) return null;
  const sorted = [...scores].sort((a, b) => a - b);
  const rank = Math.ceil((n + 1) * (1 - alpha));
  if (rank > n) return 1;
  return sorted[Math.max(0, rank - 1)]!;
}

export type ConformalSet = {
  /** Indices of the labels kept in the prediction set (ascending). */
  set: number[];
  /** Calibration quantile q; labels with 1 - p <= q are kept. */
  q: number;
  /** Nominal coverage level the set is built for. */
  nominal: number;
};

/**
 * Split-conformal prediction set for one probability vector. Nonconformity
 * score is 1 - p(y), so the set is { y : p(y) >= 1 - q }. A null quantile
 * (empty calibration) yields the full set, the only safe answer without data.
 */
export function conformalSet(
  probs: readonly number[],
  quantile: number | null,
  alpha: number,
): ConformalSet {
  const nominal = 1 - checkAlpha(alpha);
  if (quantile === null) {
    return { set: probs.map((_, i) => i), q: 1, nominal };
  }
  const set: number[] = [];
  for (let i = 0; i < probs.length; i++) {
    if (1 - probs[i]! <= quantile + 1e-12) set.push(i);
  }
  return { set, q: quantile, nominal };
}

/** Calibration nonconformity scores 1 - p(true label) for a calibration set. */
export function calibrationScores(
  rows: readonly { probs: readonly number[]; y: number }[],
): number[] {
  const out: number[] = [];
  for (const r of rows) out.push(1 - (r.probs[r.y] ?? 0));
  return out;
}

/** The finite-sample CRC upper bound on the per-request risk at a threshold. */
export function crcRiskBound(n: number, riskHat: number): number {
  if (n <= 0) return 1;
  return (n / (n + 1)) * riskHat + 1 / (n + 1);
}

export type CrcFit = {
  /**
   * Accept iff confidence >= lambda. Number.POSITIVE_INFINITY means accept
   * nothing (valid when alpha >= 1/(n+1) but nothing below the top passes).
   */
  lambda: number;
  /** Requested risk level. */
  alpha: number;
  /** Calibration set size. */
  n: number;
  /** Guaranteed bound E[loss at lambda] <= alpha (the CRC bound at lambda). */
  bound: number;
  /** Empirical risk on the calibration set at lambda (accepted and wrong). */
  riskHat: number;
  /** Fraction of the calibration set the rule would accept. */
  acceptance: number;
};

/**
 * Conformal risk control for the rule "answer iff confidence >= lambda".
 *
 * Candidates are the observed confidences (accept the suffix) plus +Infinity
 * (accept nothing). The first candidate in ascending order whose CRC bound is
 * <= alpha is lambda_hat — inf over the grid, and the grid is the only place
 * the rule can change. Guarantee: E[loss] <= alpha on a fresh exchangeable
 * point, where loss = 1 only when accepted and wrong.
 *
 * Returns null when the calibration set is too small to certify anything at
 * this alpha (need alpha >= 1/(n+1), i.e. n >= ceil(1/alpha) - 1) or is empty.
 * Never invents a threshold it cannot back.
 */
export function fitCrcThreshold(samples: readonly CalSample[], alpha: number): CrcFit | null {
  checkAlpha(alpha);
  const n = samples.length;
  if (n === 0) return null;
  if (1 / (n + 1) > alpha) return null;

  const sorted = [...samples].sort((a, b) => a.confidence - b.confidence);
  const candidates: number[] = [];
  for (const s of sorted) {
    const last = candidates[candidates.length - 1];
    if (last === undefined || s.confidence !== last) candidates.push(s.confidence);
  }
  // Suffix aggregates: at index i, sum of wrong over sorted.slice(i).
  const wrongSuffix = new Array<number>(n + 1).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    wrongSuffix[i] = wrongSuffix[i + 1]! + (sorted[i]!.correct ? 0 : 1);
  }
  // Walk distinct confidences ascending; first with bound <= alpha is inf.
  let i = 0;
  for (const c of candidates) {
    while (i < n && sorted[i]!.confidence < c) i++;
    const accepted = n - i;
    const riskHat = wrongSuffix[i]! / n;
    const bound = crcRiskBound(n, riskHat);
    if (bound <= alpha + 1e-12) {
      return {
        lambda: c,
        alpha,
        n,
        bound: round6(bound),
        riskHat: round6(riskHat),
        acceptance: round6(accepted / n),
      };
    }
  }
  // Accept nothing: risk 0, bound 1/(n+1) <= alpha (checked above).
  return {
    lambda: Number.POSITIVE_INFINITY,
    alpha,
    n,
    bound: round6(1 / (n + 1)),
    riskHat: 0,
    acceptance: 0,
  };
}

/** The answer rule: answer iff confidence >= lambda. */
export function gateAccepts(confidence: number, lambda: number): boolean {
  return confidence >= lambda;
}

export type GateEvaluation = {
  n: number;
  /** Fraction of points the rule accepts. */
  acceptance: number;
  /** P(accepted AND wrong) — the number CRC bounds by alpha. */
  answeredWrongRate: number;
  /**
   * P(wrong | accepted) — descriptive only. CRC does NOT bound this by alpha;
   * to promise a conditional rate run CRC at alpha * target_acceptance.
   */
  conditionalError: number | null;
};

/** Measure a gate on evaluation samples. Kept descriptive; never a guarantee. */
export function evaluateGate(
  samples: readonly CalSample[],
  lambda: number,
): GateEvaluation {
  const n = samples.length;
  let accepted = 0;
  let wrong = 0;
  for (const s of samples) {
    if (gateAccepts(s.confidence, lambda)) {
      accepted += 1;
      if (!s.correct) wrong += 1;
    }
  }
  return {
    n,
    acceptance: n ? round6(accepted / n) : 0,
    answeredWrongRate: n ? round6(wrong / n) : 0,
    conditionalError: accepted ? round6(wrong / accepted) : null,
  };
}

/**
 * Correct alpha to feed CRC when the product promise is a *conditional* error
 * rate `targetError` at a planned acceptance rate `targetAcceptance`:
 * alpha' = targetError * targetAcceptance, since P(accepted and wrong) <=
 * alpha' implies P(wrong | accepted) <= alpha' / acceptance <= targetError.
 * A design choice the caller states, not a theorem.
 */
export function conditionalAlpha(targetError: number, targetAcceptance: number): number {
  const a = targetError * targetAcceptance;
  if (!(a > 0 && a < 1)) {
    throw new RangeError(
      `targetError * targetAcceptance must be in (0, 1), got ${a}`,
    );
  }
  return a;
}

function round6(x: number): number {
  return Math.round(x * 1e6) / 1e6;
}

// ─── Mondrian (per-group) conformal ────────────────────────────────────────────
//
// RESULT.md §9 (AIK-76) measured the failure mode on real kev predictions: the pooled
// quantile under-covers the classes the model finds hard by more than 2 pp (kev-finetune
// class 3: 0.911 vs nominal 0.95 at alpha=0.05), while a quantile computed per class
// repairs every class to nominal - 1 pp. `fitConformalByGroup` is that repair: one
// quantile per group (question type, class, language, any calibration cell the caller
// will serve), with the pooled quantile as the fallback for an unseen group.

export type GroupedProbRow = { probs: readonly number[]; y: number; group: string };

export type GroupConformalFit = {
  /** Per-group conformal quantile (label: 1 - p <= q). */
  byGroup: Record<string, number>;
  /** Quantile over all rows, used for groups absent from calibration. */
  pooled: number | null;
  /** Calibration rows per group. */
  nByGroup: Record<string, number>;
  alpha: number;
};

/**
 * Fit a per-group (Mondrian) split-conformal quantile. Guarantee, conditional on the
 * group: P(y in C(x) | group = g) >= 1 - alpha for a fresh exchangeable row of group g,
 * provided the calibration group has enough rows (rank <= n_g; otherwise the group's
 * quantile is 1 and its set covers every label). A group never seen in calibration
 * falls back to `pooled`, whose guarantee is only marginal — `hasGroup` tells the caller.
 */
export function fitConformalByGroup(
  rows: readonly GroupedProbRow[],
  alpha: number,
): GroupConformalFit {
  checkAlpha(alpha);
  const scores: Record<string, number[]> = {};
  const all: number[] = [];
  for (const r of rows) {
    const s = 1 - (r.probs[r.y] ?? 0);
    (scores[r.group] ??= []).push(s);
    all.push(s);
  }
  const byGroup: Record<string, number> = {};
  const nByGroup: Record<string, number> = {};
  for (const [g, s] of Object.entries(scores)) {
    byGroup[g] = conformalQuantile(s, alpha)!;
    nByGroup[g] = s.length;
  }
  return { byGroup, pooled: conformalQuantile(all, alpha), nByGroup, alpha };
}

/** True when `fit` has a per-group quantile for `group` (not just the pooled fallback). */
export function hasGroupQuantile(fit: GroupConformalFit, group: string): boolean {
  return Object.prototype.hasOwnProperty.call(fit.byGroup, group);
}

/** Prediction set for one row's group: Mondrian quantile when known, else pooled. */
export function conformalSetForGroup(
  probs: readonly number[],
  group: string,
  fit: GroupConformalFit,
): ConformalSet {
  const q = hasGroupQuantile(fit, group) ? fit.byGroup[group]! : fit.pooled;
  return conformalSet(probs, q, fit.alpha);
}
