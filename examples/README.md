# Examples

Runnable, zero-dependency scripts against a running OpenJev server (`npm run dev` or
`docker compose up`). Each batches a typed question set (Choice + Score + Noul) per item
in one request, then applies a ranking/routing policy in plain code over the returned
probabilities — the model only judges the candidates you hand it, the decision logic stays
in your code and is free to change without another inference call.

| Example | Language | Shows |
|---|---|---|
| [`rank-ads.mjs`](./rank-ads.mjs) | Node.js (built-in `fetch`, no dependency) | Ranking ad-copy hooks by a composite score built from `score` + two `noul` flags |
| [`triage-tickets.py`](./triage-tickets.py) | Python (`openjev` SDK) | Routing support tickets by department (`choice`) and a priority built from `score` + `noul` |

Run either with the server already up:

```bash
npm run dev                                           # http://localhost:8080
OPENJEV_BASE_URL=http://localhost:8080 node examples/rank-ads.mjs
pip install ./sdk/python && python examples/triage-tickets.py
```

Both read `OPENJEV_BASE_URL` (default `http://localhost:3000` for the Node example,
`http://localhost:8080` for the Python one — match whichever you started). No API key is
needed: the SDK sends no `Authorization` header unless `OPENJEV_API_KEY` is set, which you
only do when your server issues keys.
