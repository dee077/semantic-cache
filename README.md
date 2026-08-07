# Semantic Cache Layer

A drop-in cache for LLM APIs that uses **vector similarity** to recognize when a new query *means the same thing* as a previous one — and serves the cached answer instead of paying for another LLM call.

> Goal: turn `~2000ms` LLM calls into `~50ms` cache hits, with measurable hit-rate, p99 latency, and cost-saved numbers for a real benchmark.

---

## 1. The problem

LLM API calls are slow (1–3 seconds) and expensive ($0.x–$x per 1K tokens). In real workloads, **a huge fraction of user queries are paraphrases of each other**:

```
"how do I reset my password?"
"forgot my password, help"
"i can't log in, need to change my password"
"password reset please"
```

To a human these are obviously the same question. To a traditional cache (Redis `GET key`, HTTP cache, CDN) they are **four completely different cache keys** — and so we make four LLM calls when we only needed one.

This wastes money, adds latency, and at scale becomes a real infrastructure problem.

## 2. The approach — semantic cache

Instead of comparing query strings byte-for-byte, we compare their **meaning**:

1. Convert the incoming query into a high-dimensional vector (an *embedding*) using a small local model.
2. Search a **vector database** for the nearest stored query — measured by cosine similarity in embedding space.
3. If the nearest match has similarity above a threshold (e.g. 0.95), it's "the same question" → return the cached answer.
4. If not, fall through to the LLM, return the answer, and asynchronously store `(vector, answer)` for next time.

### Why this works

Modern embedding models are trained so that **semantically similar text ends up close together in vector space**. "Reset password" and "forgot password" sit next to each other; "delete account" sits in a different neighborhood. This lets us treat the cache as a *meaning-keyed* lookup instead of a string-keyed one.

### Why it's interesting engineering

It surfaces a stack of distributed-systems and infra problems that don't show up in CRUD apps:

- **Cache stampede** — what happens when 100 identical novel queries hit a cold cache simultaneously? (Single-flight pattern.)
- **Threshold tuning** — too tight, low hit rate; too loose, cache returns wrong answers. Precision vs recall is a deliberate operational dial.
- **Approximate nearest neighbor (HNSW)** — exact vector search doesn't scale; ANN trades a tiny bit of recall for huge latency wins.
- **Embedding model versioning** — upgrade the model and your entire cache becomes incomparable. How do you migrate?
- **Hybrid search** — vectors miss exact-match cases (error codes, product IDs); BM25 + vector fusion handles both.
- **Async writeback** — the user already paid for the LLM call; don't make them wait for the DB write too.

These are exactly the kinds of problems a senior backend / infra engineer is expected to reason about.

## 3. Architecture (high level)

```
        ┌─────────────┐
client ─┤  Fastify    │
        │  /query     │
        └──────┬──────┘
               │ (1) embed(q) → vec[384]
               ▼
        ┌─────────────┐
        │ MiniLM ONNX │   in-process, <10ms
        └──────┬──────┘
               │ vec
               ▼
        ┌─────────────┐
        │  Qdrant     │   (2) HNSW similarity search
        │  (cosine)   │       cosine ≥ threshold ?
        └──────┬──────┘
       hit ◄───┴───►  miss
        │             │
        │             ▼
        │     ┌─────────────┐
        │     │ single-     │   (3a) dedupe concurrent
        │     │ flight gate │       cache misses
        │     └──────┬──────┘
        │            │
        │            ▼
        │     ┌─────────────┐
        │     │  Ollama     │   (3b) generate answer
        │     │  Llama 3.2  │
        │     └──────┬──────┘
        │            │
        │            ▼
        │     async upsert (vec, answer)
        │            │
        ▼            ▼
       return answer to client
```

Full design rationale, component breakdown, and decision log: **[`docs/architecture.md`](docs/architecture.md)**.

## 4. Stack

| Layer | Choice | Why |
|---|---|---|
| Gateway | Node.js 20 + Fastify | Fast, low overhead, idiomatic for I/O-bound work |
| Vector DB | Qdrant (HNSW, cosine) | Rich filtering, good Node SDK, runs locally |
| Embedder | MiniLM-L6-v2 (384-dim) via `@xenova/transformers` (ONNX) | Local inference, sub-10ms, no API key |
| LLM | Ollama serving Llama 3.2 1B | Local, free, fits in 8GB RAM |
| Container runtime | Colima (Docker daemon for macOS) | No Docker Desktop needed |
| Load testing | k6 | HDR histograms, scriptable, accurate p99 |

**Everything runs locally. No API keys. `docker compose up` brings up the whole stack.**

This is a deliberate constraint — it keeps the project reproducible, makes the latency numbers honest (no network jitter), and proves the engineering rather than relying on a paid service.

## 5. Results

All numbers below are reproducible from this codebase via `bench/{warmup,stampede,sweep}`.

### Hit vs miss latency

Mixed traffic, 3 concurrent VUs, 90 seconds, against a warmed cache:

| | Cache hit | LLM miss |
|---|---:|---:|
| p50 | **29.8 ms** | 59.0 s |
| p95 | 57.3 ms | 96.2 s |

The hit path is dominated by embedding (~5 ms) and Qdrant search (~25 ms) — there is no LLM round-trip on a hit. Median speedup vs the same query un-cached: **~1980×**.

### Single-flight stampede control

50 concurrent identical novel queries against an empty cache:

| Counter | Δ |
|---|---:|
| `requests_total` | +50 |
| `llm_calls_total` | **+1** |
| `singleflight_collapsed_total` | **+49** |

Wall clock: 46 s. Without single-flight: 50 × 46 s ≈ 38 minutes of redundant LLM work.

### Threshold sweep — precision vs recall

Run with `PREPROCESS_QUERY=true` against the included dataset (16 paraphrases that should hit; 14 distinct/cold queries that should miss):

| Threshold | TP/16 | FP/14 | Recall | Precision | F1 |
|---|---:|---:|---:|---:|---:|
| 0.80 | 16 | 0 | 100% | 100% | 100% |
| 0.85 | 16 | 0 | 100% | 100% | 100% |
| 0.90 | 16 | 0 | 100% | 100% | 100% |
| 0.92 | 16 | 0 | 100% | 100% | 100% |
| **0.95** | **16** | **0** | **100%** | **100%** | **100%** |
| 0.98 | 11 | 0 | 69% | 100% | 81% |

Without preprocessing, recall at threshold 0.95 drops to 87.5%. Preprocessing (lowercase, trim trailing punctuation, strip polite lead-ins like "please " / "can you " / "tell me ") raises the paraphrase score floor without raising the distinct-query ceiling.

### Hybrid search — honest limit

Hybrid retrieval (BM25 + vector, fused via Reciprocal Rank Fusion) is implemented behind `HYBRID_SEARCH=true`. Tested against deliberately tricky version-mismatch distinct queries ("Postgres 14 partitioning" / "Postgres 16 partitioning" against a "Postgres 15 partitioning" seed): pure cosine returns **false positives** at ≥0.95. Hybrid via RRF does **not** fix these — both vector and BM25 rank the wrong seed first because the queries share most tokens and only differ in the version number.

The proper fix is a cross-encoder reranker, which is out of scope here. Documented as a known limitation rather than concealed.

