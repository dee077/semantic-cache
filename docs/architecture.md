# Semantic Cache Layer — Architecture

## 1. Problem statement

LLM API calls are slow (1–3s) and expensive ($/1K tokens). In real workloads, many user queries are paraphrases of each other ("reset my password" / "how do I change my password" / "forgot password"). A traditional string-key cache misses all of these. A **semantic cache** treats them as the same query by comparing meaning (vectors), not bytes.

Goal: serve cached answers on semantic match, fall back to the LLM only on genuine miss.

## 2. Stack (locked)

| Layer | Choice | Why |
|---|---|---|
| Gateway | Node.js 20 + Fastify | Fast, low overhead, TS-friendly, idiomatic for I/O-bound workloads |
| Vector DB | Qdrant (Docker) | Rich filtering, HNSW index, good Node SDK, runs locally |
| Embedder | `@xenova/transformers` (MiniLM-L6-v2 via ONNX) | Local inference, ~384-dim, sub-10ms, no API key |
| LLM | Ollama serving Llama 3.2 1B (Docker) | Local, free, small enough for 8GB RAM |
| Container runtime | Colima | Docker daemon on macOS without Docker Desktop |
| Load testing | k6 | Native histograms, scriptable, already installed |

Everything runs locally via `docker compose up`. Reproducible on any dev machine with Docker.

## 3. Request flow

```
        ┌─────────────┐
client ─┤  Fastify    │
        │  /query     │
        └──────┬──────┘
               │ (1) embed(q) → vec[384]
               ▼
        ┌─────────────┐
        │ MiniLM ONNX │   (in-process, <10ms)
        └──────┬──────┘
               │ vec
               ▼
        ┌─────────────┐
        │  Qdrant     │   (2) similarity search, top-1
        │  HNSW       │       cosine ≥ threshold?
        └──────┬──────┘
       hit  ◄──┴──►  miss
        │            │
        │            ▼
        │     ┌─────────────┐
        │     │ single-     │   (3a) deduplicate concurrent
        │     │ flight gate │       cache misses for same q
        │     └──────┬──────┘
        │            │
        │            ▼
        │     ┌─────────────┐
        │     │  Ollama     │   (3b) generate answer
        │     │  Llama 3.2  │
        │     └──────┬──────┘
        │            │
        │            ▼
        │     async upsert (vec, answer) into Qdrant
        │            │
        ▼            ▼
       return answer to client
```

## 4. Components

### 4.1 Gateway (`gateway/`)
- **`src/server.ts`** — Fastify bootstrap, port 3000
- **`src/routes/query.ts`** — `POST /query { question }` handler
- **`src/cache/embedder.ts`** — wraps `@xenova/transformers`, lazy-loads MiniLM
- **`src/cache/store.ts`** — Qdrant client; `upsert`, `search`, collection bootstrap
- **`src/cache/singleflight.ts`** — in-memory map `Map<hash(q), Promise<Answer>>` to dedupe concurrent misses
- **`src/llm/ollama.ts`** — Ollama client, generates on miss
- **`src/metrics.ts`** — Prometheus-style histograms for `embed_ms`, `search_ms`, `llm_ms`, `total_ms`, `hit/miss` counters

### 4.2 Vector DB
- Single collection `semcache`, vector size 384, distance `Cosine`
- Payload schema: `{ question: string, answer: string, created_at: number, hit_count: number }`
- HNSW params: defaults (`m=16`, `ef_construct=100`); revisit if recall is low

### 4.3 Embedder
- Model: `Xenova/all-MiniLM-L6-v2` (384-dim, ~22M params)
- Loaded once on boot, cached in memory
- Pure CPU; ONNX runtime is fine for 384-dim @ <10ms

### 4.4 LLM
- Ollama container exposes `localhost:11434`
- Model: `llama3.2:1b` (~1.3GB on disk, ~1.5GB RAM)
- CPU-only inference inside Colima VM — acceptable; LLM latency is what we're trying to *avoid* via cache, so a slow LLM actually makes the cache win more dramatic.

## 5. Key design decisions

### 5.1 Why local-first / zero-cost
- Demonstrates infra mastery without needing API keys
- Reproducible by anyone reading the README
- Makes p99 numbers honest (no network jitter to hide behind)

### 5.2 Why cosine similarity
- Embeddings live on a unit sphere after normalization → cosine = dot product, fast in HNSW
- Magnitude of an embedding carries no meaning; only direction matters
- Euclidean distance on un-normalized vectors gives misleading "near-neighbor" results

### 5.3 Why single-flight, not a lock
- Lock serializes everything; single-flight only collapses *identical* in-flight requests
- 100 concurrent requests for the same novel question → 1 LLM call, 99 awaiters
- Implementation: `Map<questionHash, Promise<answer>>` keyed by SHA-256 of normalized text

### 5.4 Why threshold = 0.95 (default, configurable)
- 0.85: high hit rate, but "delete account" matches "reset password" (false positives)
- 0.95: tight; only true paraphrases hit
- Plan: benchmark hit rate at 0.85 / 0.90 / 0.92 / 0.95 / 0.98 and chart it. The chart *is* the resume bullet.

### 5.5 Why async writeback on miss
- The user already paid the LLM latency; don't make them wait for a Qdrant upsert too
- Eventual consistency is fine; the cache is best-effort

## 6. What this project explicitly does NOT do (yet)

- Authentication / per-user caches → trivial extension; out of scope for v1
- Cache eviction → unbounded for v1; document this limitation honestly
- Multi-region / horizontal scaling → architectural discussion in README, not implemented
- Embedding model versioning / re-embedding on upgrade → out of scope for v1, design discussion only

## 7. Phased build plan

| Phase | Scope | Done when |
|---|---|---|
| 0 | Setup, docker-compose, docs scaffolding | This commit ✅ |
| 1 | Skeleton: Fastify + embedder + Qdrant + Ollama wired end-to-end, naive miss path | `curl POST /query` returns answer, second identical query is a hit |
| 2 | Single-flight stampede control + benchmark dataset (paraphrases / topical / cold) | k6 reports hit rate, p50/p99, no duplicate LLM calls under load |
| 3 | Threshold sweep + hybrid search (BM25 + vector for tie-breaks) | Chart of hit rate vs threshold; hybrid catches edge cases pure-vector misses |
| 4 | Metrics, README, demo recording | Reproducible by anyone with Docker |

## 8. Metrics that matter

These are the numbers the README will lead with:
- **p50 / p95 / p99 latency** on hit vs miss
- **Hit rate** at threshold ∈ {0.85, 0.90, 0.92, 0.95, 0.98}
- **Throughput** (req/s) under k6 load
- **LLM calls saved** = `total_requests × hit_rate`
- **Cost saved** (extrapolated to GPT-4o pricing) — the bullet point recruiters love

