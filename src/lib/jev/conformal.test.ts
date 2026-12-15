import assert from "node:assert/strict";
import { test } from "node:test";
import {
  calibrationScores,
  conditionalAlpha,
  conformalQuantile,
  conformalSet,
  conformalSetForGroup,
  crcRiskBound,
  evaluateGate,
  fitConformalByGroup,
  fitCrcThreshold,
  gateAccepts,
  hasGroupQuantile,
} from "./conformal.ts";
import type { CalSample } from "./calibration-fit.ts";

/** Deterministic PRNG (mulberry32), same convention as calibration.test.ts. */
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("conformalQuantile uses the finite-sample ceil((n+1)(1-alpha)) rank", () => {
  // n=9, alpha=0.1 -> ceil(10*0.9)=9 -> the largest score (coverage is exact here)
  const scores = [0.01, 0.02, 0.03, 0.04, 0.05, 0.06, 0.07, 0.08, 0.09];
  assert.equal(conformalQuantile(scores, 0.1), 0.09);
  // n=9, alpha=0.05 -> ceil(10*0.95)=10 > n -> q=1 (full set, no guarantee possible at this n)
  assert.equal(conformalQuantile(scores, 0.05), 1);
  // n=19, alpha=0.05 -> ceil(20*0.95)=19 -> sorted[18] (index 18 of 0..18)
  const s19 = Array.from({ length: 19 }, (_, i) => (i + 1) / 100);
  assert.equal(conformalQuantile(s19, 0.05), 0.19);
});

test("conformalQuantile does not mutate input and rejects alpha outside (0,1)", () => {
  const scores = [0.3, 0.1, 0.2];
  conformalQuantile(scores, 0.2);
  assert.deepEqual(scores, [0.3, 0.1, 0.2]);
  assert.throws(() => conformalQuantile(scores, 0), RangeError);
  assert.throws(() => conformalQuantile(scores, 1), RangeError);
  assert.equal(conformalQuantile([], 0.1), null);
});

test("conformalSet keeps labels with p >= 1 - q and never returns an empty set below nominal", () => {
  const { set, q } = conformalSet([0.5, 0.3, 0.2], 0.7, 0.1);
  assert.equal(q, 0.7);
  assert.deepEqual(set, [0, 1]); // 1 - p <= 0.7  <=>  p >= 0.3
  // null quantile (empty calibration) -> full set, the only safe answer
  assert.deepEqual(conformalSet([0.9, 0.1], null, 0.05).set, [0, 1]);
});

test("split conformal covers at >= nominal - 2pp over 300 splits (synthetic 4-class data)", () => {
  const rand = rng(7);
  const nCal = 200;
  const nEval = 2000;
  const alpha = 0.1;
  let covered = 0;
  let total = 0;
  for (let rep = 0; rep < 300; rep++) {
    // True label uniform; noisy probabilities: the true class's p ~ U(0.2, 1),
    // the rest split the remainder — miscalibrated on purpose.
    const cal: { probs: number[]; y: number }[] = [];
    const evalSet: { probs: number[]; y: number }[] = [];
    const draw = () => {
      const y = Math.floor(rand() * 4);
      const raw = [rand(), rand(), rand(), rand()];
      raw[y] = 0.2 + 0.8 * rand();
      const sum = raw.reduce((a, b) => a + b, 0);
      return { probs: raw.map((v) => v / sum), y };
    };
    for (let i = 0; i < nCal; i++) cal.push(draw());
    for (let i = 0; i < nEval; i++) evalSet.push(draw());
    const q = conformalQuantile(calibrationScores(cal), alpha)!;
    for (const e of evalSet) {
      const { set } = conformalSet(e.probs, q, alpha);
      total += 1;
      if (set.includes(e.y)) covered += 1;
    }
  }
  const coverage = covered / total;
  // The guarantee: coverage >= 1 - alpha. The test fails below nominal - 2pp.
  assert.ok(
    coverage >= 1 - alpha - 0.02,
    `conformal coverage ${coverage.toFixed(4)} below nominal ${(1 - alpha).toFixed(2)} - 2pp`,
  );
});

test("CRC refuses to certify with too few calibration samples", () => {
  const samples: CalSample[] = Array.from({ length: 9 }, () => ({ confidence: 0.9, correct: true }));
  // 1/(n+1) = 0.1 > 0.05: no threshold can honestly promise alpha=0.05
  assert.equal(fitCrcThreshold(samples, 0.05), null);
  assert.equal(fitCrcThreshold([], 0.1), null);
  // At alpha=0.1, 1/(n+1) = 0.1 is already certifiable; with all samples
  // correct, the lowest candidate 0.9 has bound 0.1 <= alpha and is chosen.
  const fit = fitCrcThreshold(samples, 0.1)!;
  assert.equal(fit.lambda, 0.9);
  assert.equal(fit.acceptance, 1);
  assert.ok(Math.abs(fit.bound - 0.1) < 1e-6);
});

test("CRC picks the lowest acceptance threshold whose bound is <= alpha", () => {
  // n=10: 0.1 and 0.2 wrong, 0.3..1.0 right (8/10 correct).
  const samples: CalSample[] = [
    { confidence: 0.1, correct: false },
    { confidence: 0.2, correct: false },
    ...Array.from({ length: 8 }, (_, i) => ({ confidence: 0.3 + i * 0.1, correct: true })),
  ];
  // alpha below 1/(n+1) = 0.0909: cannot certify anything -> null
  assert.equal(fitCrcThreshold(samples, 0.09), null);
  // At lambda=0.2: riskHat=0.1, bound = 10/11*0.1 + 1/11 = 0.1818 > 0.15 -> reject
  // At lambda=0.3: riskHat=0, bound = 1/11 = 0.0909 <= 0.15 -> chosen (lowest passing)
  const fit = fitCrcThreshold(samples, 0.15)!;
  assert.equal(fit.lambda, 0.3);
  assert.equal(fit.acceptance, 0.8);
  assert.equal(fit.riskHat, 0);
  assert.ok(Math.abs(fit.bound - 1 / 11) < 1e-5);
});

test("CRC's per-request risk stays at or below alpha on synthetic held-out splits", () => {
  const rand = rng(11);
  const alpha = 0.1;
  let sumRisk = 0;
  let violations = 0;
  const reps = 400;
  for (let rep = 0; rep < reps; rep++) {
    // Model: confidence uniform, calibrated correctness P(correct | c) = c.
    const sample = (): CalSample => {
      const c = rand();
      return { confidence: c, correct: rand() < c };
    };
    const cal: CalSample[] = Array.from({ length: 300 }, sample);
    const ev: CalSample[] = Array.from({ length: 4000 }, sample);
    const fit = fitCrcThreshold(cal, alpha)!;
    assert.ok(fit !== null);
    const e = evaluateGate(ev, fit.lambda);
    sumRisk += e.answeredWrongRate;
    if (e.answeredWrongRate > alpha) violations += 1;
  }
  const meanRisk = sumRisk / reps;
  // The expectation guarantee: mean answered-wrong rate <= alpha.
  assert.ok(meanRisk <= alpha + 0.005, `mean CRC risk ${meanRisk.toFixed(4)} exceeds alpha ${alpha}`);
  // The CRC bound is tight: with risk exactly at alpha, about half of finite
  // test sets land above alpha by sampling noise. A broken rule would sit far
  // above alpha on average (caught by the mean check); guard the share loosely.
  assert.ok(violations / reps < 0.75, `${violations}/${reps} splits exceeded alpha`);
});

test("gateAccepts is confidence >= lambda and evaluateGate reports both numbers separately", () => {
  assert.equal(gateAccepts(0.9, 0.9), true);
  assert.equal(gateAccepts(0.89, 0.9), false);
  const ev: CalSample[] = [
    { confidence: 0.95, correct: true },
    { confidence: 0.92, correct: false },
    { confidence: 0.5, correct: false },
    { confidence: 0.4, correct: true },
  ];
  const e = evaluateGate(ev, 0.9);
  assert.equal(e.acceptance, 0.5);
  assert.equal(e.answeredWrongRate, 0.25); // 1 of 4 requests accepted and wrong
  assert.equal(e.conditionalError, 0.5); // 1 of 2 accepted wrong (descriptive only)
});

test("crcRiskBound and conditionalAlpha arithmetic", () => {
  assert.equal(crcRiskBound(9, 1), 1); // n/(n+1)*1 + 1/(n+1) = 1
  assert.equal(crcRiskBound(4, 0), 0.2);
  assert.ok(Math.abs(conditionalAlpha(0.05, 0.8) - 0.04) < 1e-12);
  assert.throws(() => conditionalAlpha(0.5, 2), RangeError);
});

test("Mondrian per-group calibration repairs a group the pooled quantile under-covers", () => {
  const rand = rng(23);
  // Two groups: "easy" where p(true) ~ U(0.6,1), "hard" where p(true) ~ U(0.2,0.6).
  // A pooled quantile is dominated by the easy group's low scores, so the hard group
  // misses nominal coverage; the per-group quantile restores it.
  const alpha = 0.1;
  const draw = (group: string) => {
    const raw = [rand(), rand(), rand(), rand()];
    const y = Math.floor(rand() * 4);
    const lo = group === "easy" ? 0.6 : 0.2;
    raw[y] = lo + (1 - lo) * rand();
    const sum = raw.reduce((a, b) => a + b, 0);
    return { probs: raw.map((v) => v / sum), y, group };
  };
  const cal = [
    ...Array.from({ length: 200 }, () => draw("easy")),
    ...Array.from({ length: 200 }, () => draw("hard")),
  ];
  const fit = fitConformalByGroup(cal, alpha);
  assert.deepEqual(Object.keys(fit.byGroup).sort(), ["easy", "hard"]);
  assert.equal(fit.nByGroup.easy, 200);
  assert.equal(fit.nByGroup.hard, 200);
  assert.ok(hasGroupQuantile(fit, "hard"));
  assert.equal(hasGroupQuantile(fit, "unseen"), false);
  let easyCov = 0, hardCov = 0, nE = 0, nH = 0;
  for (let i = 0; i < 4000; i++) {
    const e = draw("easy");
    const sE = conformalSetForGroup(e.probs, "easy", fit);
    nE += 1;
    if (sE.set.includes(e.y)) easyCov += 1;
    const h = draw("hard");
    const sH = conformalSetForGroup(h.probs, "hard", fit);
    nH += 1;
    if (sH.set.includes(h.y)) hardCov += 1;
  }
  assert.ok(easyCov / nE >= 1 - alpha - 0.02, `easy group coverage ${easyCov / nE}`);
  assert.ok(hardCov / nH >= 1 - alpha - 0.02, `hard group coverage ${hardCov / nH}`);
  // What the pooled quantile alone would have done to the hard group (the §9 finding):
  let hardPooled = 0;
  for (let i = 0; i < 4000; i++) {
    const h = draw("hard");
    const s = conformalSet(h.probs, fit.pooled, alpha);
    if (s.set.includes(h.y)) hardPooled += 1;
  }
  assert.ok(
    hardPooled / 4000 < 1 - alpha - 0.02,
    `expected the pooled quantile to under-cover the hard group, got ${hardPooled / 4000}`,
  );
  // An unseen group falls back to pooled, never to an empty or crashing path.
  const u = draw("unseen");
  const sU = conformalSetForGroup(u.probs, "unseen", fit);
  assert.ok(sU.set.length >= 1);
});
