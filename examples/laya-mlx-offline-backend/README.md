# laya-mlx: a flag-selectable offline local backend

Adds `mizorewww/laya-mlx` (Apache-2.0, native Apple-MLX typed decisions,
`ai-knowledges/vendor/mizorewww__laya-mlx`) as a second, **selectable** way to answer
OpenJev's Choice/Score/Noul questions, next to the real hosted System One
API -- never replacing it.

```
backend.py        get_backend("hosted" | "laya-mlx") -> same call(model, state, questions) -> BackendResult
prompts_real.py   20 real decision prompts, reused verbatim from this portfolio's own past API calls
run_benchmark.py  runs both backends on the 20 prompts, reports latency + agreement
BENCHMARK-2026-12-05.md   the actual, measured run (see it for real numbers and the honest read)
```

## Requirements

- Hosted backend: `typesafe_api_key` in `~/products/.env` (or `OPENJEV_API_KEY` env var), network access.
- laya-mlx backend: **Apple silicon only** (macOS, arm64). Install it from the local clone:

  ```bash
  pip install -e ai-knowledges/vendor/mizorewww__laya-mlx
  ```

  The first call downloads the `aac6fef/laya-mlx` checkpoint (421M params,
  FP16) from Hugging Face and caches it; later calls are fully offline.

## Use

```bash
# both backends, compared
python run_benchmark.py

# one backend only
python run_benchmark.py --backend laya-mlx
python run_benchmark.py --backend hosted

# write the report to a file
python run_benchmark.py --out BENCHMARK.md
```

Or call the backend directly from your own code:

```python
from backend import get_backend

backend = get_backend("laya-mlx")  # or "hosted"
result = backend.call(
    model="jev-latest",
    state="...",
    questions={"department": {"type": "choice", "instructions": "...", "criteria": {...}}},
)
print(result.answers, result.latency_ms)
```

Both backends take the identical request shape and return the identical
`{"answers": {...}}` shape, so switching backends is a one-line flag change,
not a rewrite.

## Attribution

`laya-mlx` is by [mizorewww](https://github.com/mizorewww/laya-mlx)
(Apache-2.0), itself a port of [NandhaKishorM/laya](https://github.com/NandhaKishorM/laya)
(Convai Innovations). Kept under its own licence; see
`ai-knowledges/vendor/mizorewww__laya-mlx/LICENSE` and `NOTICE`.
