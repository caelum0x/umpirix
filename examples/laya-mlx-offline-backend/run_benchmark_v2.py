#!/usr/bin/env python3
"""Benchmark v2: redoes RIT-7's 20-prompt comparison, fixing its known flaw.

The original ``run_benchmark.py`` (see ``BENCHMARK-2026-12-05.md``) called
laya-mlx in-process, once per prompt, never using ``predict_batch``/
``cache_prompts`` -- so its laya-mlx latency numbers measured 20 serial
cold calls, not the backend's real batched throughput. This script instead
talks to each local engine's own HTTP sidecar (``local_sidecar_backend.py``)
and uses the real ``/v1/systemone/batch`` route for the two backends that
have one (laya/otsone), sending all 20 prompts in ONE HTTP call, exactly
matching what ``decision-core``'s ``BatchableLocalSidecarBackend.callBatch``
does in production. ``local-kev`` has no batch route (confirmed by reading
``kev/serve.py``'s route table) and falls back to 20 serial calls, reported
as such, not disguised as a batch result.

The hosted backend is unchanged from v1: one HTTP call per prompt, because
that is genuinely how its wire contract works (one ``questions`` body per
call) -- there was never a "flaw" on that side to fix.

Health-checks each local sidecar's ``/v1/systemone`` route with a short
timeout before including it; a sidecar that is not running is reported as
"not run this pass (sidecar unreachable)" rather than making the script
fail or silently reusing stale numbers. The old v1 report
(``BENCHMARK-2026-12-05.md``) is kept in place, annotated superseded at its
top -- never deleted, per the owner's standing "never delete sources" rule.

Usage:
    python examples/laya-mlx-offline-backend/run_benchmark_v2.py
    python examples/laya-mlx-offline-backend/run_benchmark_v2.py --out BENCHMARK-V2-RESULTS.md
"""

from __future__ import annotations

import argparse
import json
import statistics
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))

from backend import BackendResult, HostedBackend  # noqa: E402
from local_sidecar_backend import (  # noqa: E402
    LocalSidecarBackend,
    make_local_kev,
    make_local_laya,
    make_local_otsone,
)
from prompts_real import real_prompts  # noqa: E402

BACKEND_NAMES_V2 = ("hosted-jev", "local-laya", "local-kev", "local-otsone")


def _sidecar_reachable(backend: LocalSidecarBackend, timeout_s: float = 1.5) -> bool:
    try:
        with urllib.request.urlopen(f"{backend.base_url}/health", timeout=timeout_s):
            return True
    except Exception:  # noqa: BLE001 -- any failure means "not reachable", not a hard error
        return False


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


def agreement(questions: dict, a: dict, b: dict) -> bool:
    for qname, qspec in questions.items():
        qa, qb = a.get(qname), b.get(qname)
        if qa is None or qb is None:
            return False
        if _decision_for(qspec["type"], qa) != _decision_for(qspec["type"], qb):
            return False
    return True


def run(active: dict[str, Any]) -> dict[str, list[BackendResult]]:
    prompts = list(real_prompts())
    results: dict[str, list[BackendResult]] = {}

    if "hosted-jev" in active:
        rows = []
        for p in prompts:
            r = active["hosted-jev"].call(p["model"], p["state"], p["questions"])
            rows.append(r)
            print(f"[{p['id']}] hosted-jev: {'ok' if r.ok else 'FAIL'} {r.latency_ms:.1f} ms", file=sys.stderr)
        results["hosted-jev"] = rows

    for name in ("local-laya", "local-otsone"):
        if name not in active:
            continue
        backend: LocalSidecarBackend = active[name]
        batch_requests = [{"state": p["state"], "questions": p["questions"]} for p in prompts]
        rows = backend.call_batch(batch_requests)
        for p, r in zip(prompts, rows):
            print(f"[{p['id']}] {name} (batched): {'ok' if r.ok else 'FAIL'} {r.latency_ms:.1f} ms/req", file=sys.stderr)
        results[name] = rows

    if "local-kev" in active:
        backend = active["local-kev"]
        rows = []
        for p in prompts:
            r = backend.call(p["state"], p["questions"])
            rows.append(r)
            print(f"[{p['id']}] local-kev (serial, no batch route): {'ok' if r.ok else 'FAIL'} {r.latency_ms:.1f} ms", file=sys.stderr)
        results["local-kev"] = rows

    return results


def render_markdown(results: dict[str, list[BackendResult]], skipped: list[str], prompts: list[dict]) -> str:
    lines = [
        "# Multi-backend decision gateway benchmark v2 -- batched, fair comparison",
        "",
        "Redo of RIT-7's 20-prompt comparison (`BENCHMARK-2026-12-05.md`), fixing its documented "
        "flaw: `local-laya` and `local-otsone` now answer all 20 prompts in ONE "
        "`POST /v1/systemone/batch` call to their own HTTP sidecar (not 20 in-process serial calls), "
        "exactly matching `decision-core`'s `BatchableLocalSidecarBackend.callBatch`. `local-kev` has "
        "no batch route in `kev/serve.py` and is reported as 20 serial calls, same as the hosted API "
        "(whose wire contract is one `questions` body per call either way).",
        "",
    ]
    if skipped:
        lines.append(f"**Skipped this run (sidecar unreachable):** {', '.join(skipped)}")
        lines.append("")
    lines.append("## Summary")
    lines.append("")
    for name, rows in results.items():
        ok_rows = [r for r in rows if r.ok]
        if not ok_rows:
            lines.append(f"- `{name}`: 0/{len(rows)} succeeded")
            continue
        lat = [r.latency_ms for r in ok_rows]
        lines.append(
            f"- `{name}`: {len(ok_rows)}/{len(rows)} succeeded, latency median {statistics.median(lat):.1f} ms, "
            f"mean {statistics.mean(lat):.1f} ms, min {min(lat):.1f} ms, max {max(lat):.1f} ms"
        )
    if "hosted-jev" in results and "local-laya" in results:
        agree_count = 0
        total = 0
        for p, h, l in zip(prompts, results["hosted-jev"], results["local-laya"]):
            if h.ok and l.ok and h.answers and l.answers:
                total += 1
                if agreement(p["questions"], h.answers, l.answers):
                    agree_count += 1
        if total:
            lines.append(f"- Agreement hosted-jev vs local-laya: {agree_count}/{total} ({agree_count / total * 100:.1f}%)")
    lines.append("")
    lines.append("## Per-prompt results")
    lines.append("")
    names = list(results.keys())
    header = ["prompt"] + [f"{n} ms" for n in names] + [f"{n} ok" for n in names]
    lines.append("| " + " | ".join(header) + " |")
    lines.append("|" + "---|" * len(header))
    for i, p in enumerate(prompts):
        cells = [p["id"]]
        for n in names:
            cells.append(f"{results[n][i].latency_ms:.1f}")
        for n in names:
            cells.append("yes" if results[n][i].ok else "no")
        lines.append("| " + " | ".join(cells) + " |")
    lines.append("")
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", default=None, help="write the markdown report to this path")
    parser.add_argument("--skip-hosted", action="store_true", help="skip the hosted-jev backend (saves API calls)")
    args = parser.parse_args()

    active: dict[str, Any] = {}
    skipped: list[str] = []

    if not args.skip_hosted:
        try:
            active["hosted-jev"] = HostedBackend()
        except RuntimeError as e:
            print(f"[skip] hosted-jev: {e}", file=sys.stderr)
            skipped.append("hosted-jev")

    for name, factory in (("local-laya", make_local_laya), ("local-otsone", make_local_otsone), ("local-kev", make_local_kev)):
        backend = factory()
        if _sidecar_reachable(backend):
            active[name] = backend
        else:
            print(f"[skip] {name}: sidecar at {backend.base_url} not reachable", file=sys.stderr)
            skipped.append(name)

    if len(active) == 0:
        print(
            "\n[abort] no local sidecars are reachable and/or hosted was skipped -- nothing real to benchmark.\n"
            "Start a sidecar first, e.g.:\n"
            "  pip install -e ai-knowledges/vendor/mizorewww__laya-mlx && LAYA_PORT=8000 laya-serve\n"
            "  pip install 'otsone[train]' && OTSONE_BACKEND=onnx OTSONE_MODEL_PATH=./models/otsone-base OTSONE_PORT=8001 otsone-serve\n",
            file=sys.stderr,
        )
        sys.exit(1)

    prompts = list(real_prompts())
    started = time.time()
    results = run(active)
    report = render_markdown(results, skipped, prompts)
    print(report)
    if args.out:
        Path(args.out).write_text(report)
        print(f"\n[done] wrote {args.out} ({time.time() - started:.1f}s total)", file=sys.stderr)


if __name__ == "__main__":
    main()
