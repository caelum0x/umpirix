---
title: Changelog
icon: lucide/history
---

# Changelog

## v0.3.0 (2026-11-11)

### Security

- `otsone-serve` (the laya HTTP sidecar, `laya_mlx/server.py`) no longer trusts a client-supplied
  `Content-Length` header unconditionally: a 1MB cap now rejects oversized bodies with `413` and
  malformed/negative values with `400` before the server ever calls `rfile.read(length)`. Previously
  an unbounded or negative `Content-Length` could force the handler to attempt an unbounded
  allocation or hang the worker thread waiting on `rfile.read(-1)`'s "read until EOF" semantics.

### Features

- `otsone eval-external`: a new CLI subcommand and module (`laya_mlx/eval_external.py`) that points
  otsone's existing gold-case calibration report (accuracy, ECE/adaptive-ECE/MCE/Brier/NLL) at a
  third party's own typed-decision model, either via a live HTTP endpoint or a precomputed answers
  file — the same scoring math as `otsone eval`, now usable as a benchmarking tool for external
  models, not only otsone's own checkpoints.

### Bug fixes

- `otsone distill`/`otsone eval` CLI dispatch: the top-level `argparse` parser no longer misflags
  `distill`/`eval`/`eval-external`'s own `--backbone`/`--gold`/etc. flags as "unrecognized arguments."
  Both subcommands now dispatch directly off `argv[0]` before any top-level parsing, replacing the
  broken `nargs=argparse.REMAINDER` subparser path.
- `find_gold()` (used by both `distill.py` and `eval_gold.py`) now also checks
  `repo.parent / "engine" / "gold.json"` — the real on-disk layout (`otsone/` is a direct child of
  `openjev/`, with `engine/gold.json` a plain sibling one level up) — instead of only searching for
  gold one directory level too deep. `otsone eval`/`otsone distill` now find the real gold set with
  no explicit `--gold` flag needed.
- `pyproject.toml`'s `onnx` and `train` extras now declare `onnxscript>=0.1`. Torch's dynamo-based
  ONNX exporter (used by `distill.py`'s export step) requires it; without it, export crashed with
  `ModuleNotFoundError: No module named 'onnxscript'` immediately after a full training run had
  already completed.

## v0.2.0 (2026-09-25)

Initial public release as part of the OpenJev monorepo (otsone: a calibrated typed-decision model
toolkit, Choice/Score/Noul, for CPU/edge and Apple silicon — trains and serves the flagship
`otsone-1` model; also runs the Laya models, Apache-2.0).
