"""Flag-selectable decision backend: real hosted System One API, or the
local, offline laya-mlx (Apple-silicon MLX) backend -- side by side, not a
replacement for either.

Both backends answer the exact same wire request
(``{"model", "state", "questions"}``, Choice / Score / Noul) and return an
answer in the same ``{"answers": {...}}`` shape, so callers can switch with
one flag and keep their decision logic unchanged.

    hosted    -> POST https://api.typesafe.ai/v1/systemone (or any
                 OpenJev-compatible host via OPENJEV_BASE_URL), needs
                 ``typesafe_api_key`` / ``OPENJEV_API_KEY``, network required.
    laya-mlx  -> ai-knowledges/vendor/mizorewww__laya-mlx (Apache-2.0), running
                 natively via Apple's MLX framework. Apple silicon only, no
                 network after the first checkpoint download, no API key.

Reuse: this file does not reimplement typed-decision inference. The hosted
path is a plain HTTP call to the real OpenJev/TypeSafe wire contract; the
laya-mlx path is a thin adapter around the installed ``laya_mlx`` package
(``pip install -e ai-knowledges/vendor/mizorewww__laya-mlx``), projecting its native
``predict`` response onto the same ``answers`` shape the hosted API returns,
so the two are comparable question-for-question.
"""

from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Any

HOSTED_URL_DEFAULT = "https://api.typesafe.ai/v1/systemone"
LAYA_MLX_CHECKPOINT_DEFAULT = "aac6fef/laya-mlx"

BACKENDS = ("hosted", "laya-mlx")


def _read_env_key(env_path: Path, var_names: tuple[str, ...]) -> str | None:
    if not env_path.exists():
        return None
    for line in env_path.read_text().splitlines():
        for name in var_names:
            prefix = f"{name}="
            if line.strip().lower().startswith(prefix.lower()):
                return line.split("=", 1)[1].strip().strip("\"'")
    return None


@dataclass(frozen=True)
class BackendResult:
    backend: str
    ok: bool
    latency_ms: float
    answers: dict[str, Any] | None
    error: str | None = None


class HostedBackend:
    """The real OpenJev / TypeSafe System One hosted decision API."""

    name = "hosted"

    def __init__(self, base_url: str | None = None, api_key: str | None = None):
        self.base_url = base_url or os.environ.get("OPENJEV_BASE_URL", HOSTED_URL_DEFAULT)
        self.api_key = api_key or os.environ.get("OPENJEV_API_KEY") or _read_env_key(
            Path.home() / "products" / ".env", ("typesafe_api_key",)
        )
        if not self.api_key:
            raise RuntimeError(
                "No API key found. Set OPENJEV_API_KEY, or put "
                "typesafe_api_key=... in ~/products/.env"
            )

    def call(self, model: str, state: Any, questions: dict) -> BackendResult:
        body = {"model": model, "state": state, "questions": questions}
        req = urllib.request.Request(
            self.base_url,
            data=json.dumps(body).encode("utf-8"),
            headers={
                "Authorization": f"Bearer {self.api_key}",
                "Content-Type": "application/json",
            },
            method="POST",
        )
        t0 = time.perf_counter()
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                payload = json.loads(resp.read().decode("utf-8"))
            latency_ms = (time.perf_counter() - t0) * 1000.0
            return BackendResult("hosted", True, latency_ms, payload.get("answers"))
        except urllib.error.HTTPError as e:
            latency_ms = (time.perf_counter() - t0) * 1000.0
            return BackendResult("hosted", False, latency_ms, None, f"HTTP {e.code}: {e.read()[:300]!r}")
        except Exception as e:  # noqa: BLE001
            latency_ms = (time.perf_counter() - t0) * 1000.0
            return BackendResult("hosted", False, latency_ms, None, str(e))


class LayaMlxBackend:
    """Local, offline backend: native MLX inference via laya-mlx.

    Requires Apple silicon + macOS, and the ``laya_mlx`` package installed
    from ``ai-knowledges/vendor/mizorewww__laya-mlx`` (Apache-2.0, Convai Innovations'
    Laya weights). No network call after the checkpoint is cached locally.
    """

    name = "laya-mlx"

    def __init__(self, checkpoint: str = LAYA_MLX_CHECKPOINT_DEFAULT):
        try:
            import laya_mlx  # noqa: F401
        except ImportError as e:  # pragma: no cover - environment-dependent
            raise RuntimeError(
                "laya_mlx is not installed. Run "
                "`pip install -e ai-knowledges/vendor/mizorewww__laya-mlx` on Apple "
                "silicon first."
            ) from e
        import platform

        if platform.system() != "Darwin" or platform.machine() != "arm64":
            raise RuntimeError(
                "laya-mlx needs Apple silicon (Darwin/arm64); this host is "
                f"{platform.system()}/{platform.machine()}."
            )
        import laya_mlx as laya

        self._agent = laya.load(checkpoint)
        self.checkpoint = checkpoint

    def call(self, model: str, state: Any, questions: dict) -> BackendResult:
        # laya-mlx's native schema matches the hosted wire contract field for
        # field (type/instructions/criteria for choice, type/instructions for
        # noul, type/instructions/criteria for score) -- no translation needed.
        t0 = time.perf_counter()
        try:
            result = self._agent.predict(state, questions)
            latency_ms = (time.perf_counter() - t0) * 1000.0
            return BackendResult("laya-mlx", True, latency_ms, result.get("answers"))
        except Exception as e:  # noqa: BLE001
            latency_ms = (time.perf_counter() - t0) * 1000.0
            return BackendResult("laya-mlx", False, latency_ms, None, str(e))


def get_backend(name: str, **kwargs):
    """Flag entry point: ``get_backend("hosted")`` or ``get_backend("laya-mlx")``."""
    if name == "hosted":
        return HostedBackend(**kwargs)
    if name == "laya-mlx":
        return LayaMlxBackend(**{k: v for k, v in kwargs.items() if k == "checkpoint"})
    raise ValueError(f"Unknown backend {name!r}; choose one of {BACKENDS}")
