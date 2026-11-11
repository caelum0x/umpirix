# Examples

Runnable scripts against a running OpenJev server (`npm run dev` or
`docker compose up`). Each batches a typed question set (Choice + Score + Noul) per item
in one request, then applies a ranking/routing policy in plain code over the returned
probabilities — the model only judges the candidates you hand it, the decision logic stays
in your code and is free to change without another inference call.

| Example | Language | Shows |
|---|---|---|
| [`rank-ads.mjs`](./rank-ads.mjs) | Node.js (built-in `fetch`, no dependency) | Ranking ad-copy hooks by a composite score built from `score` + two `noul` flags |
| [`triage-tickets.py`](./triage-tickets.py) | Python (`openjev` SDK) | Routing support tickets by department (`choice`) and a priority built from `score` + `noul` |
| [`official-sdk.py`](./official-sdk.py) | Python (official `typesafe-sdk` from PyPI) | The unmodified TypeSafe SDK against OpenJev: choice, score, noul, several questions at once, `models.list()`, a rejected request |
| [`official-sdk.mjs`](./official-sdk.mjs) | Node.js (official `@typesafe-ai/sdk` from npm) | The same, plus a zstd-compressed request body |

Run either with the server already up:

```bash
npm run dev                                           # http://localhost:8080
OPENJEV_BASE_URL=http://localhost:8080 node examples/rank-ads.mjs
pip install ./sdk/python && python examples/triage-tickets.py
```

The two official-SDK examples need their package installed first and read the SDK's own
variables:

```bash
pip install typesafe-sdk && TYPESAFE_BASE_URL=http://localhost:8080 python examples/official-sdk.py
npm install @typesafe-ai/sdk && TYPESAFE_BASE_URL=http://localhost:8080 node examples/official-sdk.mjs
```

The first two read `OPENJEV_BASE_URL` (default `http://localhost:3000` for the Node example,
`http://localhost:8080` for the Python one — match whichever you started). No API key is
needed: the SDK sends no `Authorization` header unless `OPENJEV_API_KEY` is set, which you
only do when your server issues keys.

[`feedback.txt`](./feedback.txt) is sample input for the no-server command line classifier:
`node scripts/cli.mjs classify bug,feature,praise < examples/feedback.txt` (see the main README).

[`classify-eval.jsonl`](./classify-eval.jsonl) is a synthetic, hand-labeled gold set (65
rows, built for this repo, not scraped) for measuring `openjev classify`'s lexical-engine
accuracy, including rows that deliberately reuse a *different* label's vocabulary
(`shared_vocab: true`). Run `npm run classify-eval` — see the "Lexical-engine accuracy"
section in the main README for the measured before/after numbers.
