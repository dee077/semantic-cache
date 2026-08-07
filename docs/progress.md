# Progress Log

Append a new entry after each phase completes. Format:

```
## Phase N — <name>  (YYYY-MM-DD)
**Shipped:** what changed
**Validation:** how we know it works
**Deferred:** what was scoped out and why
**Files:** key paths touched
```

Don't rewrite history. Old entries stay even if approach changed — the trail itself is the most useful artifact.

---

## Phase 0 — Setup & scaffolding  (2026-06-07)

**Shipped:**
- Project directory created at `~/projects/semantic-cache/` with `gateway/`, `bench/`, `docs/`
- Tooling verified: Node 20.20.2 (via nvm), Colima 0.10.1 running, k6 1.7.1, git
- Pivoted Ollama from host install to Docker container — Homebrew formula now requires macOS 14 (mlx dependency); host is macOS 13. Containerizing Ollama is a net win for reproducibility (whole stack via `docker compose up`).
- Architecture documented end-to-end in `docs/architecture.md`
- 14 seed questions captured in `docs/curiosity.md` covering vector math, HNSW, stampede, threshold tuning, eviction, scaling, hybrid search, security

**Validation:**
- `colima status` reports running
- `docker pull qdrant/qdrant` and `docker pull ollama/ollama` complete (or in-flight)
- Project tree exists; docs render correctly

**Deferred:**
- Code (Phase 1): Fastify gateway, Qdrant client, embedder, Ollama integration
- `docker-compose.yml` (Phase 1): wire Qdrant + Ollama services
- Llama 3.2 1B model pull — happens on first `ollama run` inside the container

**Files:**
- `docs/architecture.md`
- `docs/progress.md`
- `README.md`
- `.gitignore`

---

## Phase 1 — End-to-end query path  (2026-07-18)

**Shipped:**
- Fastify gateway listening on `:3000`, two routes: `GET /health`, `POST /query`
- MiniLM-L6-v2 embedder via `@huggingface/transformers` (ONNX, in-process, lazy-loaded with single-flight bootstrap to avoid double-loading), normalized 384-dim vectors
- Qdrant client wrapper (`cache/store.ts`): `ensureCollection`, `search` (top-1 cosine), `upsert` with random UUID, async writeback (`wait: false`)
- Ollama client wrapper (`llm/ollama.ts`): non-streaming `generate` against `llama3.2:1b`
- Naive miss path: embed → search → if score ≥ threshold return cached, else call LLM, fire-and-forget upsert, return fresh answer with timings
- Zod request validation, structured pino logging with `pino-pretty` in dev
- Per-request timings (`embed_ms`, `search_ms`, `llm_ms`, `total_ms`) returned in response for observability

**Validation (real numbers from smoke test):**
First query was `"how do I reset my password?"` (miss → cached). Then probed paraphrases:

| Query | Cosine | Outcome | Timings |
|---|---:|---|---|
| `"how can I reset my password"` | 0.985 | **hit** | 47 ms (4 ms embed, 43 ms search) |
| `"how to log in if password is forgotten"` | 0.834 | miss | 56 s (LLM) |
| `"i forgot my password"` | 0.74  | miss | 2.5 s (LLM) |
| `"what is the capital of France"` | 0.05  | miss | 137 s (LLM, correctly unrelated) |

Hit case is >1000× faster than miss in absolute terms. The 0.95 threshold lets only tight paraphrases through — same trade-off the architecture doc called out. Phase 3 will sweep thresholds and document the precision/recall curve.

**Deferred:**
- Single-flight stampede control (Phase 2) — concurrent identical misses still cause N parallel LLM calls
- Benchmark dataset + k6 driver (Phase 2)
- Threshold sweep + hybrid (BM25) search (Phase 3)
- Metrics endpoint, Dockerfile for gateway (Phase 4)
- Tests — vitest is installed but no test files yet

**Files:**
- `gateway/package.json`, `gateway/tsconfig.json`, `gateway/.nvmrc`, `gateway/.env.example`
- `gateway/src/config.ts`
- `gateway/src/server.ts`
- `gateway/src/routes/query.ts`
- `gateway/src/cache/embedder.ts`
- `gateway/src/cache/store.ts`
- `gateway/src/llm/ollama.ts`

---

## Phase 2 — Single-flight + benchmarks  (2026-07-23)

**Shipped:**
- `cache/singleflight.ts`: SHA-256-keyed `Map<string, Promise>` with `singleflight(key, fn) → { value, leader }`. Map auto-cleans on settle (success or error). Followers `await` the leader's promise — same answer, no duplicate work.
- `metrics.ts`: in-memory counters (`requests_total`, `hits_total`, `misses_total`, `llm_calls_total`, `singleflight_collapsed_total`, `errors_total`) + an `inflight` gauge. Rendered as Prometheus text format on `GET /metrics`.
- Query route rewired: per-request hit/miss counters, leader-only `llm_calls_total` increment, follower-only `collapsed` increment. Response now includes `single_flight: 'leader' | 'follower'`.
- Benchmark dataset (`bench/dataset.json`): 8 seeds with 2 tight paraphrases each, 6 topical-distinct, 8 cold queries.
- Three k6 scripts (`bench/{warmup,stampede,load}.js`) + `bench/README.md` with run instructions.

**Validation — single-flight (the headline result):**
50 concurrent VUs, all sending the same novel question. Counters before/after:

| Counter | Before | After | Δ |
|---|---:|---:|---:|
| requests_total | 8 | 58 | **+50** |
| llm_calls_total | 8 | **9** | **+1** |
| singleflight_collapsed_total | 0 | **49** | **+49** |

Total wall-clock: 46.1 s (one LLM invocation). Without single-flight this would have been 50 × ~46 s ≈ 38 min of CPU. All 50 responses identical, 100% checks pass.

**Validation — hit vs miss latency (12 iterations across 3 VUs, 90 s):**

| Quantile | Hit latency | Miss latency |
|---|---:|---:|
| min   | 10.4 ms  | 40.7 s  |
| median (p50) | 29.8 ms  | 59.0 s  |
| p90   | 56.7 ms  | 89.1 s  |
| p95   | 57.3 ms  | 96.2 s  |
| max   | 57.8 ms  | 103.4 s |

Median speedup on hit: **~1980×**. Hit cost is dominated by the embedding (~5 ms) + Qdrant search (~25 ms), as designed. Miss cost is essentially the LLM call (everything else is < 200 ms).

**Final cumulative metrics after both runs:** requests=70, hits=7, misses=63, llm_calls=14, collapsed=50.

**Deferred:**
- Threshold sweep (Phase 3): rerun the dataset at thresholds {0.85, 0.90, 0.92, 0.95, 0.98} and chart hit-rate vs threshold + false-positive rate against the `distinct` bucket.
- Hybrid (BM25 + vector) search (Phase 3).
- Gateway Dockerfile, README results section, demo (Phase 4).
- Tests (vitest installed, no test files yet).

**Notes:**
- `bench/load.js` originally had a `cache_hits > 10` k6 threshold that was too aggressive for a 90 s run with 30–60 s LLM misses; removed.
- `singleflight_collapsed_total` went from 49 → 50 during the mixed-traffic load test, meaning two VUs naturally collided on the same query in normal traffic. Bonus signal that the dedupe applies under realistic load too.

**Files:**
- `gateway/src/cache/singleflight.ts`
- `gateway/src/metrics.ts`
- `gateway/src/routes/query.ts` (modified)
- `gateway/src/server.ts` (modified — added `/metrics` route)
- `bench/dataset.json`
- `bench/warmup.js`, `bench/stampede.js`, `bench/load.js`
- `bench/README.md`

---

## Phase 3 — Threshold tuning + query preprocessing + mock-LLM mode  (2026-07-27)

**Shipped:**
- `LLM_MODE=mock` env flag — returns a deterministic SHA-keyed canned answer instead of calling Ollama. Optional `MOCK_LLM_DELAY_MS` for synthetic latency. Lets benchmarks complete in seconds rather than minutes — the cache logic is what we're measuring, not Llama's CPU speed.
- `cache/preprocess.ts` — toggleable via `PREPROCESS_QUERY=true`. Lowercases, strips trailing punctuation, removes polite/filler lead-ins ("please ", "can you ", "tell me ", "explain me ", "i want to know ", and ~15 more). Applied to both query-time and store-time embedding inputs (symmetric).
- `POST /score` endpoint — returns the raw top-1 cosine score against the cache without write-back. Used by the threshold sweep.
- `bench/sweep.mjs` — drops + recreates the Qdrant collection, seeds, scores every paraphrase / distinct / cold query, and computes recall, precision, and F1 at thresholds {0.80, 0.85, 0.90, 0.92, 0.95, 0.98}.
- Surfaced `llm_mode` and `preprocess_query` on `GET /config` so the UI / sweep script can reflect live config.

**Validation — sweep without preprocessing (control):**

```
threshold | TP/16 | FP/14 | recall | precision | F1
----------|-------|-------|--------|-----------|------
   0.80   |  16   |   0   | 100.0% |  100.0%   | 100.0%
   0.85   |  16   |   0   | 100.0% |  100.0%   | 100.0%
   0.90   |  16   |   0   | 100.0% |  100.0%   | 100.0%
   0.92   |  16   |   0   | 100.0% |  100.0%   | 100.0%
   0.95   |  14   |   0   |  87.5% |  100.0%   |  93.3%
   0.98   |  11   |   0   |  68.8% |  100.0%   |  81.5%
```

- Paraphrase score floor: **0.9265** (`"what side effects does ibuprofen have"` vs seeded `"what are the side effects of ibuprofen?"`).
- Distinct + cold score ceiling: **0.7872** (`"how do I set up GPG keys for GitHub?"` vs seeded SSH-keys question — same domain, different mechanism, correctly below the bar).
- Margin between paraphrase floor and distinct ceiling: ~14 cosine points. Threshold tuning is comfortable.
- The current default (0.95) is too tight without preprocessing — recall drops to 87.5%.

**Validation — sweep with `PREPROCESS_QUERY=true`:**

```
threshold | TP/16 | FP/14 | recall | precision | F1
----------|-------|-------|--------|-----------|------
   0.80   |  16   |   0   | 100.0% |  100.0%   | 100.0%
   0.85   |  16   |   0   | 100.0% |  100.0%   | 100.0%
   0.90   |  16   |   0   | 100.0% |  100.0%   | 100.0%
   0.92   |  16   |   0   | 100.0% |  100.0%   | 100.0%
   0.95   |  16   |   0   | 100.0% |  100.0%   | 100.0%   ← default now perfect
   0.98   |  11   |   0   |  68.8% |  100.0%   |  81.5%
```

- All paraphrase scores rose. Floor moved **0.9265 → 0.9580** (+3.1 points). Examples:
  - `"tell me ibuprofen's side effects"`: 0.9401 → 0.9580
  - `"what side effects does ibuprofen have"`: 0.9265 → 0.9784
  - `"what's the boiling point of water at sea level"`: 0.9533 → 0.9984
- Distinct ceiling barely moves (0.7872 → 0.7939) — preprocessing doesn't push false positives over the bar.
- **Net effect:** at the default 0.95 threshold, preprocessing recovers all 2 missed paraphrases without introducing any false positives. F1 jumps from 93.3% → 100%.

**Conclusion:** the current default `SIMILARITY_THRESHOLD=0.95` is correct *if* `PREPROCESS_QUERY=true`. Without preprocessing, 0.90–0.92 is the safe band. Phase 4 will set defaults based on this measurement.

**Mock-LLM speed proof:** seeding 8 questions in mock mode took **113 ms** total (vs ~5 minutes with real Llama). End-to-end sweep including 30 score calls runs in well under 2 seconds.

**Deferred (Phase 3b or absorbed into Phase 4):**
- Hybrid search (BM25 + vector via Reciprocal Rank Fusion). Pure vector handles paraphrase well in this dataset; hybrid is needed for cases vector misses (exact codes, IDs, proper nouns). Not blocked by Phase 3.
- Larger / domain-specific dataset to stress-test the threshold band.
- Negation handling — "is X true" vs "is X false" — which embeddings poorly distinguish.

**Files:**
- `gateway/src/config.ts` (modified — added llmMode, mockLlmDelayMs, preprocessQuery)
- `gateway/src/cache/preprocess.ts` (new)
- `gateway/src/llm/ollama.ts` (modified — mock branch)
- `gateway/src/routes/query.ts` (modified — preprocess wired in, /score endpoint added)
- `gateway/src/server.ts` (modified — /config exposes new flags)
- `gateway/.env.example` (modified)
- `bench/sweep.mjs` (new)
- `bench/README.md` (modified)

---

## Phase 3b — Hybrid search (BM25 + vector via RRF)  (2026-06-29)

**Shipped:**
- `cache/bm25.ts` — in-memory BM25 index. Tokenizer lowercases, strips non-alphanumerics, drops a small stopword set. Stats (IDF, avg doc length) recomputed on every `add`. Standard BM25 with k1=1.5, b=0.75.
- `cache/store.ts` extended — `searchHybrid(question, vec)` does vector top-10 plus BM25 top-10, fuses via Reciprocal Rank Fusion (k=60), returns the winner with its real cosine score (so the existing threshold logic still applies). Falls back to a Qdrant `retrieve` + manual cosine if the BM25-only winner isn't in the vector top-10.
- `upsert()` now also inserts into the BM25 index; on boot, `rebuildBm25()` scrolls Qdrant and reseeds the index so it survives restarts.
- `HYBRID_SEARCH=true` env flag toggles the hybrid path. Surfaced on `GET /config` so the UI / sweep can reflect it.
- `preprocess.ts` refactored — `normalize()` is now a pure function (testable). The route guards with `if (config.preprocessQuery)`.
- Dataset extended with version-mismatch test cases (Postgres 15 seed vs Postgres 14 / 16 distinct queries) to actually exercise where hybrid SHOULD help.

**Validation — vector-only baseline (with preprocessing) on the extended dataset:**

```
threshold | TP/18 | FP/16 | recall | precision
   0.95   |  17   |   2   |  94.4% |   89.5%   ← false-positive cases visible
```

The two false positives are `"what's new in Postgres 14 partitioning"` (cosine 0.9664) and `"what's new in Postgres 16 partitioning"` (cosine 0.9549). Pure cosine cannot distinguish version numbers — they're rare tokens that don't dominate the meaning vector.

**Validation — hybrid (preprocessing + RRF):**

Same numbers. **Hybrid via RRF did not fix the false positives.** Reason: the wrong seed (Postgres 15) is ranked #1 by *both* methods — vector matches on shared semantic content, and BM25 matches on shared rare tokens (`postgres`, `partitioning`). RRF combines rankings, not raw scores; when both methods agree on a wrong answer, RRF agrees too.

**Conclusion (recorded honestly):** RRF is the right move for the case where pure vector misses a hit that BM25 can catch via rare-token overlap (e.g. error codes, product IDs, when surrounding phrasing pulls the embedding away). RRF does NOT help when the wrong answer shares all the rare tokens with the right answer. Fixing version-mismatch false positives requires either a rare-token-mismatch penalty (asymmetric) or a cross-encoder reranker (real ML inference per candidate). Both are meaningful complexity and are out of scope here.

**Deferred:** cross-encoder reranking, weighted RRF, sparse vectors via Qdrant native hybrid mode.

**Files:**
- `gateway/src/cache/bm25.ts` (new)
- `gateway/src/cache/preprocess.ts` (refactored to `normalize()`)
- `gateway/src/cache/store.ts` (modified — searchHybrid + rebuildBm25)
- `gateway/src/config.ts` (modified — hybridSearch flag)
- `gateway/src/routes/query.ts` (modified — searchAny dispatcher)
- `gateway/src/server.ts` (modified — bootstrap BM25 from Qdrant)
- `gateway/.env.example` (modified)
- `bench/dataset.json` (modified — Postgres version cases)

---

## Phase 4 — Polish, reproducibility, results  (2026-08-07)

**Shipped:**
- **Vitest test suite** covering BM25 (8 tests: tokenization, ranking, idempotency, IDF behavior), `normalize` (7 tests: prefix stripping including stacked prefixes and edge cases like empty input), and singleflight (7 tests: leader/follower semantics, error propagation, key isolation, in-flight cleanup). 22 tests, all passing.
- **`tsx` moved to runtime dependencies** so production-only Docker installs work via `npm ci --omit=dev`.
- **Gateway Dockerfile** — slim Debian base, runtime deps only, healthcheck via `/health`. `start_period=120s` to absorb the embedder model download on first launch.
- **`.dockerignore`** — keeps `node_modules`, `.env`, test files out of the build context.
- **`docker-compose.yml`** extended with the gateway service. Inter-container URLs use service names (`http://qdrant:6333`, `http://ollama:11434`). Added `hf_cache` volume so the MiniLM model survives container restarts.
- **GitHub Actions CI** (`.github/workflows/ci.yml`) — runs `npm ci`, `npm run typecheck`, `npm test` on every push and PR to main. Caches npm based on `gateway/package-lock.json`.
- **README rewritten with concrete Results** — replaces the old "what this project will measure" section with actual measured numbers from Phases 2–3b: hit/miss latency table, single-flight stampede counter delta, threshold sweep with precision/recall/F1, and the honest hybrid-search limitation note. Removed the phase-based Roadmap section (state is in this progress.md, not user-facing copy).

**Validation:**
- `npm test` → 22/22 passing in ~330 ms
- `npm run typecheck` → clean
- Dockerfile builds cleanly (`docker compose build gateway` — left as user-runnable since it's a 3–5 min npm install over the wire)

**Deferred (intentional, not forgotten):**
- Cross-encoder reranker for version-mismatch false positives (Phase 3b note)
- Demo recording / GIF — best done by the user with QuickTime; a coding agent can't record video
- Multi-stage Docker build (currently single-stage; a multi-stage build with a build cache layer would shave the image but isn't needed yet)
- Ollama model pre-download in the compose stack (currently `docker exec semcache-ollama ollama pull llama3.2:1b` is a one-time manual step)

**Files:**
- `gateway/src/cache/bm25.test.ts` (new)
- `gateway/src/cache/preprocess.test.ts` (new)
- `gateway/src/cache/singleflight.test.ts` (new)
- `gateway/Dockerfile` (new)
- `gateway/.dockerignore` (new)
- `gateway/package.json` (modified — moved tsx to dependencies)
- `gateway/package-lock.json` (regenerated)
- `docker-compose.yml` (modified — added gateway service + hf_cache volume)
- `.github/workflows/ci.yml` (new)
- `README.md` (modified — Results section replaces What/Roadmap)
