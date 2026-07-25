# Benchmarks

k6 scripts for exercising the gateway. Assumes the gateway is running on `localhost:3000`.

## Scripts

| Script | What it does |
|---|---|
| `warmup.js` | Sends each seed query once to populate the cache. Run before the others. |
| `stampede.js` | Fires N concurrent identical queries with a novel question. Verifies single-flight collapses them: `llm_calls_total` should rise by exactly 1, `singleflight_collapsed_total` by N-1. |
| `load.js` | Mixed-traffic load: 60% tight paraphrases (expect hits), 30% cold (always miss), 10% topical-distinct (should miss). Measures hit latency vs miss latency. |
| `sweep.mjs` | Threshold sweep: resets the cache, seeds it, scores every test query, then reports recall/precision/F1 at thresholds 0.80–0.98. Runs in seconds with `LLM_MODE=mock`. |

## Run

```bash
# Start the stack
docker compose up -d
cd gateway && npm run dev   # in another terminal

# Seed the cache
k6 run bench/warmup.js

# Verify single-flight (uses 50 concurrent VUs by default)
k6 run bench/stampede.js
# or with a specific query / different concurrency:
k6 run -e VUS=100 -e QUERY="my novel test question" bench/stampede.js

# Mixed-traffic load (3 VUs for 90s by default)
k6 run bench/load.js
# or:
k6 run -e VUS=10 -e DURATION=2m bench/load.js

# Threshold sweep (use mock LLM for speed)
# In one terminal:
cd gateway && LLM_MODE=mock npm run dev
# In another terminal:
node bench/sweep.mjs
# Compare with preprocessing enabled — restart gateway with PREPROCESS_QUERY=true and rerun.
```

## Reading the output

`/metrics` exposes Prometheus-format counters:

- `semcache_requests_total` — every request received
- `semcache_hits_total` — cache hits returned (per-request, includes followers)
- `semcache_misses_total` — cache misses returned
- `semcache_llm_calls_total` — actual LLM invocations (key metric for cache effectiveness)
- `semcache_singleflight_collapsed_total` — followers that piggybacked on a leader
- `semcache_inflight` — current in-flight singleflight entries (gauge)

For stampede, the proof is: with N=50 identical queries, `llm_calls_total` rises by 1 and `singleflight_collapsed_total` rises by 49.
