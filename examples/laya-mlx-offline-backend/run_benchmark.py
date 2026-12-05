#!/usr/bin/env python3
"""Benchmark: real hosted System One API vs. the local laya-mlx backend,
on 20 real decision prompts reused from this portfolio's own past calls
(see prompts_real.py for exact provenance).

For each of the 20 prompts, calls BOTH backends with the identical
state/questions body, and records:
  - latency (wall-clock, ms) for each backend
  - whether the two backends AGREE on the decision (per question, then
    an overall per-prompt agreement = all questions agree)

Usage:
    python examples/laya-mlx-offline-backend/run_benchmark.py
    python examples/laya-mlx-offline-backend/run_benchmark.py --backend hosted
    python examples/laya-mlx-offline-backend/run_benchmark.py --backend laya-mlx
    python examples/laya-mlx-offline-backend/run_benchmark.py --out RESULTS.md

``--backend`` selects ONE backend to run standalone (useful for checking a
single backend is healthy); with no flag, both run and are compared.
"""

from __future__ import annotations

import argparse
import statistics
import sys
import time
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))

from backend import BACKENDS, BackendResult, get_backend  # noqa: E402
from prompts_real import real_prompts  # noqa: E402


def _noul_decision(answer: dict) -> bool:
    return float(answer.get("noul", 0.0)) >= 0.5


def _score_decision(answer: dict) -> int:
    score = answer.get("score")
    if score is None:
        probs = answer.get("probabilities", {})
        if probs:
            score = max(probs, key=lambda k: probs[k])
    return round(float(score))


def _choice_decision(answer: dict) -> str:
    return answer.get("choice")


def _decision_for(qtype: str, answer: dict) -> Any:
    if qtype == "noul":
        return _noul_decision(answer)
    if qtype == "score":
        return _score_decision(answer)
    if qtype == "choice":
        return _choice_decision(answer)
    raise ValueError(f"unknown question type {qtype!r}")


def agreement(questions: dict, hosted_answers: dict, laya_answers: dict) -> tuple[bool, dict[str, bool]]:
    per_question: dict[str, bool] = {}
    for qname, qspec in questions.items():
        h = hosted_answers.get(qname)
        l = laya_answers.get(qname)
        if h is None or l is None:
            per_question[qname] = False
            continue
        qtype = qspec["type"]
        per_question[qname] = _decision_for(qtype, h) == _decision_for(qtype, l)
    return all(per_question.values()), per_question


def run(backends_to_run: list[str]) -> list[dict]:
    instances = {}
    for name in backends_to_run:
        print(f"[init] loading backend {name!r} ...", file=sys.stderr)
        instances[name] = get_backend(name)

    rows = []
    for prompt in real_prompts():
        row: dict[str, Any] = {"id": prompt["id"]}
        results: dict[str, BackendResult] = {}
        for name, backend in instances.items():
            r = backend.call(prompt["model"], prompt["state"], prompt["questions"])
            results[name] = r
            row[f"{name}_latency_ms"] = round(r.latency_ms, 2)
            row[f"{name}_ok"] = r.ok
            row[f"{name}_error"] = r.error
            print(
                f"[{prompt['id']}] {name}: {'ok' if r.ok else 'FAIL'} "
                f"{r.latency_ms:.1f} ms" + (f" ({r.error})" if r.error else ""),
                file=sys.stderr,
            )
        if "hosted" in results and "laya-mlx" in results and results["hosted"].ok and results["laya-mlx"].ok:
            overall, per_q = agreement(prompt["questions"], results["hosted"].answers, results["laya-mlx"].answers)
            row["agree_overall"] = overall
            row["agree_per_question"] = per_q
        rows.append(row)
    return rows


def render_markdown(rows: list[dict], backends_ran: list[str]) -> str:
    lines = []
    lines.append("# laya-mlx vs. hosted System One API -- real-prompt benchmark")
    lines.append("")
    lines.append(
        "20 real decision prompts, reused from this portfolio's own past API calls "
        "(see `prompts_real.py` for exact provenance -- 19 internal "
        "prompts, 1 portfolio-decision-outcome prompt). Each prompt is a single request with "
        "the same `state`/`questions` body sent to both backends."
    )
    lines.append("")
    if "hosted" in backends_ran and "laya-mlx" in backends_ran:
        hosted_lat = [r["hosted_latency_ms"] for r in rows if r.get("hosted_ok")]
        laya_lat = [r["laya-mlx_latency_ms"] for r in rows if r.get("laya-mlx_ok")]
        agreements = [r["agree_overall"] for r in rows if "agree_overall" in r]
        lines.append("## Summary")
        lines.append("")
        lines.append(f"- Prompts: {len(rows)}")
        if hosted_lat:
            lines.append(
                f"- Hosted API latency: median {statistics.median(hosted_lat):.1f} ms, "
                f"mean {statistics.mean(hosted_lat):.1f} ms, "
                f"min {min(hosted_lat):.1f} ms, max {max(hosted_lat):.1f} ms "
                f"({len(hosted_lat)}/{len(rows)} succeeded)"
            )
        if laya_lat:
            lines.append(
                f"- laya-mlx latency: median {statistics.median(laya_lat):.1f} ms, "
                f"mean {statistics.mean(laya_lat):.1f} ms, "
                f"min {min(laya_lat):.1f} ms, max {max(laya_lat):.1f} ms "
                f"({len(laya_lat)}/{len(rows)} succeeded)"
            )
        if hosted_lat and laya_lat:
            speedup = statistics.median(hosted_lat) / statistics.median(laya_lat)
            lines.append(f"- Median speedup of laya-mlx over hosted: {speedup:.1f}x")
        if agreements:
            rate = sum(agreements) / len(agreements) * 100
            lines.append(
                f"- Decision agreement rate (all questions in a prompt matching): "
                f"{sum(agreements)}/{len(agreements)} ({rate:.1f}%)"
            )
        lines.append("")
    lines.append("## Per-prompt results")
    lines.append("")
    header = ["prompt"]
    if "hosted" in backends_ran:
        header += ["hosted ms", "hosted ok"]
    if "laya-mlx" in backends_ran:
        header += ["laya-mlx ms", "laya-mlx ok"]
    if "hosted" in backends_ran and "laya-mlx" in backends_ran:
        header += ["agree"]
    lines.append("| " + " | ".join(header) + " |")
    lines.append("|" + "---|" * len(header))
    for r in rows:
        cells = [r["id"]]
        if "hosted" in backends_ran:
            cells += [f"{r.get('hosted_latency_ms', 'n/a')}", "yes" if r.get("hosted_ok") else "no"]
        if "laya-mlx" in backends_ran:
            cells += [f"{r.get('laya-mlx_latency_ms', 'n/a')}", "yes" if r.get("laya-mlx_ok") else "no"]
        if "hosted" in backends_ran and "laya-mlx" in backends_ran:
            cells += ["yes" if r.get("agree_overall") else ("no" if "agree_overall" in r else "n/a")]
        lines.append("| " + " | ".join(cells) + " |")
    lines.append("")
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--backend", choices=BACKENDS, default=None, help="run only this backend")
    parser.add_argument("--out", default=None, help="write the markdown report to this path")
    args = parser.parse_args()

    backends_to_run = [args.backend] if args.backend else list(BACKENDS)
    started = time.time()
    rows = run(backends_to_run)
    report = render_markdown(rows, backends_to_run)
    print(report)
    if args.out:
        Path(args.out).write_text(report)
        print(f"\n[done] wrote {args.out} ({time.time() - started:.1f}s total)", file=sys.stderr)


if __name__ == "__main__":
    main()
