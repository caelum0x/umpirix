"""
Router evaluation for AIK-9: from which calibrated-confidence threshold does
routing a call to the local otsone-1 model (vs. the hosted model) pay off?

Uses the exact 256-item AG News sample that benchmarks/results/accuracy.json
froze (indices + gold labels), so results are comparable to the published
benchmark. Local inference only (MLX); no network except the one parquet
download at the pinned dataset revision.

Output: benchmarks/results/router_eval.json + a printed threshold table.

Usage: <venv>/bin/python -I scripts/eval_router_otsone.py --model models/otsone-base

NOTE (2026-12-13): this cannot run yet on this machine — `models/otsone-base` holds only the
model card + encoder config, and every locally present weight file is a 776 KB placeholder; the
real checkpoint is an ~843 MB download and the disk had only 4.2 GB free at this run, so the
download was not attempted. The script is complete and will run once real weights are present.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time

import numpy as np
import pyarrow.parquet as pq
from huggingface_hub import hf_hub_download

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, ROOT)

from laya_mlx import Agent  # noqa: E402
DATASET = "fancyzhx/ag_news"
REVISION = "eb185aade064a813bc0b7f42de02595523103ca4"
QUESTIONS = {
    "topic": {
        "type": "choice",
        "instructions": "Classify the topic of this news article.",
        "criteria": {
            "World": "world news, international affairs and politics",
            "Sports": "sports, athletes and competitions",
            "Business": "business, companies, finance and economics",
            "Sci/Tech": "science, technology, computers and research",
        },
    }
}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", default=os.path.join(ROOT, "models", "otsone-base"))
    ap.add_argument("--out", default=os.path.join(ROOT, "benchmarks", "results", "router_eval.json"))
    args = ap.parse_args()

    frozen = json.load(open(os.path.join(ROOT, "benchmarks", "results", "accuracy.json")))
    indices = frozen["indices"]
    gold = frozen["gold_labels"]
    file = hf_hub_download(DATASET, filename="data/test-00000-of-00001.parquet",
                           repo_type="dataset", revision=REVISION)
    data = pq.read_table(file).to_pydict()
    texts = [data["text"][i] for i in indices]

    names = list(QUESTIONS["topic"]["criteria"])
    agent = Agent(args.model)
    t0 = time.time()
    confs, preds = [], []
    for text in texts:
        ans = agent.predict(text, QUESTIONS)["answers"]["topic"]
        confs.append(float(ans["confidence"]))
        preds.append(names.index(ans["choice"]))
    elapsed = time.time() - t0
    confs = np.array(confs)
    preds = np.array(preds)
    gold_arr = np.array(gold)
    correct = preds == gold_arr
    base_acc = float(correct.mean())

    rows = []
    for t in (0.50, 0.60, 0.70, 0.80, 0.90, 0.95, 0.99):
        routed = confs >= t
        share = float(routed.mean())
        acc_routed = float(correct[routed].mean()) if routed.any() else None
        # cascade accuracy if the hosted model answers every fallback correctly
        # (upper bound) and if it merely matches the local accuracy (lower bound)
        upper = (correct[routed].sum() + (~routed).sum()) / len(correct)
        lower = (correct[routed].sum() + base_acc * (~routed).sum()) / len(correct)
        rows.append({
            "threshold": t, "routed_share": round(share, 4),
            "routed_accuracy": None if acc_routed is None else round(acc_routed, 4),
            "cascade_acc_if_hosted_best": round(float(upper), 4),
            "cascade_acc_if_hosted_equal": round(float(lower), 4),
        })

    report = {
        "model": args.model,
        "dataset": DATASET, "dataset_revision": REVISION,
        "n": len(texts), "local_accuracy": round(base_acc, 4),
        "local_total_seconds": round(elapsed, 2),
        "ms_per_item": round(1000 * elapsed / len(texts), 1),
        "threshold_table": rows,
        "mean_confidence": round(float(confs.mean()), 4),
        "caveat": "Local accuracy on a small English sample (the original project includes AG News "
                  "in its training mix); the hosted baseline is not re-measured here — the two "
                  "cascade columns bound it between equal-to-local and perfect.",
    }
    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    json.dump(report, open(args.out, "w"), indent=1)
    print(json.dumps({k: v for k, v in report.items() if k != "threshold_table"}, indent=1))
    for r in rows:
        print(r)


if __name__ == "__main__":
    main()
