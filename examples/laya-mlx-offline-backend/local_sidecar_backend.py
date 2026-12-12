"""Local-sidecar backend for ``run_benchmark_v2.py`` -- the fix for RIT-7's
documented benchmark flaw.

``backend.py``'s ``LayaMlxBackend`` (used by the original
``run_benchmark.py``, see ``BENCHMARK-2026-12-05.md``'s "Honest read"
section) calls ``Agent.predict`` once per prompt -- 20 serial in-process
calls, never ``Agent.predict_batch``/``cache_prompts``. That measured 20
cold/serial forward passes, not laya-mlx's real batched throughput.

This module instead talks HTTP to the local ``laya-serve`` / ``otsone-serve``
sidecar (``ai-knowledges/vendor/mizorewww__laya-mlx/laya_mlx/serve.py``, vendored
again under ``openjev-public/otsone``) over its own
``POST /v1/systemone/batch`` route, which collates every request's state
into ONE tensor and calls ``Router.predict_batch`` internally (confirmed by
reading ``serve.py``'s own module docstring: "`/v1/systemone/batch`
collates `states x questions` rows into ONE tensor"). This is the Python
mirror of ``decision-core/src/backends/local-http-backend.ts``'s
``BatchableLocalSidecarBackend`` -- same wire shape, same fix, so the
TypeScript backends module and this benchmark script agree on what "batched"
means for these two local engines.

Requires a running sidecar, started separately from this process, e.g.:
    pip install -e ai-knowledges/vendor/mizorewww__laya-mlx
    LAYA_HOST=127.0.0.1 LAYA_PORT=8000 laya-serve
or, for otsone's CPU/ONNX path:
    pip install 'otsone[train]'
    OTSONE_BACKEND=onnx OTSONE_MODEL_PATH=./models/otsone-base \
      OTSONE_HOST=127.0.0.1 OTSONE_PORT=8001 otsone-serve

``kev``'s sidecar (``kev/serve.py``) has no ``/v1/systemone/batch`` route
(confirmed by reading its route table: only ``/v1/systemone``,
``/v1/systemone/permute``, ``/v1/systemone/separate``) so it is NOT wrapped
here -- ``run_benchmark_v2.py`` falls back to N serial single calls for it,
same as the hosted backend, and reports that honestly rather than inventing
a batch call the real sidecar does not expose.
"""

from __future__ import annotations

import json
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Any

from backend import BackendResult


@dataclass(frozen=True)
class LocalSidecarBackend:
    """HTTP client for a laya-serve/otsone-serve-shaped local sidecar.

    Mirrors ``decision-core``'s ``LocalSidecarDeps`` + ``BatchableLocalSidecarBackend``
    one-to-one: same default ports, same ``/v1/systemone`` and
    ``/v1/systemone/batch`` routes, same fail-open contract (every error
    returns a ``BackendResult`` with ``ok=False``, never raises).
    """

    name: str
    base_url: str
    model: str
    api_key: str | None = None
    timeout_s: float = 30.0

    def _post(self, path: str, body: dict[str, Any]) -> tuple[dict[str, Any] | None, str | None]:
        headers = {"Content-Type": "application/json"}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        req = urllib.request.Request(
            f"{self.base_url}{path}",
            data=json.dumps(body).encode("utf-8"),
            headers=headers,
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=self.timeout_s) as resp:
                return json.loads(resp.read().decode("utf-8")), None
        except urllib.error.HTTPError as e:  # noqa: BLE001
            return None, f"HTTP {e.code}: {e.read()[:300]!r}"
        except Exception as e:  # noqa: BLE001
            return None, str(e)

    def call(self, state: Any, questions: dict) -> BackendResult:
        t0 = time.perf_counter()
        body, err = self._post("/v1/systemone", {"model": self.model, "state": state, "questions": questions})
        latency_ms = (time.perf_counter() - t0) * 1000.0
        if err is not None:
            return BackendResult(self.name, False, latency_ms, None, err)
        return BackendResult(self.name, True, latency_ms, (body or {}).get("answers"))

    def call_batch(self, requests: list[dict[str, Any]]) -> list[BackendResult]:
        """One HTTP round trip for the whole list -- the actual fix.

        ``requests`` is a list of ``{"state": ..., "questions": ...}``
        dicts. Returns one ``BackendResult`` per request, in order,
        all sharing the SAME measured wall-clock latency for the whole
        batch call divided evenly -- reported per-request as
        ``total_ms / len(requests)`` so it is comparable to the original
        benchmark's per-prompt column, with the true batched total also
        kept on each result's nothing-hidden total via the caller.
        """
        t0 = time.perf_counter()
        body, err = self._post(
            "/v1/systemone/batch",
            {"model": self.model, "requests": [{"state": r["state"], "questions": r["questions"]} for r in requests]},
        )
        total_ms = (time.perf_counter() - t0) * 1000.0
        if err is not None:
            return [BackendResult(self.name, False, total_ms, None, err) for _ in requests]
        results = (body or {}).get("results")
        if not isinstance(results, list) or len(results) != len(requests):
            return [BackendResult(self.name, False, total_ms, None, "malformed /v1/systemone/batch response") for _ in requests]
        per_request_ms = total_ms / max(1, len(requests))
        return [
            BackendResult(self.name, True, per_request_ms, (r or {}).get("answers")) if r is not None
            else BackendResult(self.name, False, per_request_ms, None, "null result slot")
            for r in results
        ]


LOCAL_LAYA_DEFAULTS = {"base_url": "http://127.0.0.1:8000", "model": "laya"}
LOCAL_OTSONE_DEFAULTS = {"base_url": "http://127.0.0.1:8001", "model": "otsone-1"}
LOCAL_KEV_DEFAULTS = {"base_url": "http://127.0.0.1:8002", "model": "kev-0.8b"}


def make_local_laya() -> LocalSidecarBackend:
    return LocalSidecarBackend(name="local-laya", **LOCAL_LAYA_DEFAULTS)


def make_local_otsone() -> LocalSidecarBackend:
    return LocalSidecarBackend(name="local-otsone", **LOCAL_OTSONE_DEFAULTS)


def make_local_kev() -> LocalSidecarBackend:
    # kev/serve.py has no batch route; call_batch is never invoked for it by run_benchmark_v2.py.
    return LocalSidecarBackend(name="local-kev", **LOCAL_KEV_DEFAULTS)
