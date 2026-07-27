#!/usr/bin/env node
// Threshold sweep: scores every test query in dataset.json against a freshly seeded cache,
// then computes hit-rate / false-positive-rate at a range of thresholds.
//
// Run gateway in mock-LLM mode for speed:
//   cd gateway && LLM_MODE=mock npm run dev
//   (in another terminal) node bench/sweep.mjs
//
// Compare with/without query preprocessing by restarting the gateway with PREPROCESS_QUERY=true|false.

import { readFileSync } from 'node:fs';

const GATEWAY = process.env.GATEWAY_URL || 'http://localhost:3000';
const QDRANT = process.env.QDRANT_URL || 'http://localhost:6333';
const COLLECTION = process.env.COLLECTION_NAME || 'semcache';
const THRESHOLDS = [0.80, 0.85, 0.90, 0.92, 0.95, 0.98];

const dataset = JSON.parse(readFileSync(new URL('./dataset.json', import.meta.url), 'utf8'));

async function resetCollection() {
  await fetch(`${QDRANT}/collections/${COLLECTION}`, { method: 'DELETE' }).catch(() => {});
  const r = await fetch(`${QDRANT}/collections/${COLLECTION}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ vectors: { size: 384, distance: 'Cosine' } }),
  });
  if (!r.ok) throw new Error(`recreate collection failed: ${r.status} ${await r.text()}`);
}

async function seedCache() {
  for (const q of dataset.seeds) {
    const r = await fetch(`${GATEWAY}/query`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: q }),
    });
    if (!r.ok) throw new Error(`seed failed for "${q}": ${r.status} ${await r.text()}`);
  }
}

async function scoreQuery(question) {
  const r = await fetch(`${GATEWAY}/score`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ question }),
  });
  if (!r.ok) throw new Error(`score failed for "${question}": ${r.status} ${await r.text()}`);
  return r.json();
}

async function fetchConfig() {
  const r = await fetch(`${GATEWAY}/config`);
  return r.ok ? r.json() : null;
}

function pad(s, n) { return String(s).padEnd(n); }

async function main() {
  const cfg = await fetchConfig();
  if (cfg) {
    console.log(`Gateway config:`);
    console.log(`  llm_mode         = ${cfg.llm_mode}`);
    console.log(`  preprocess_query = ${cfg.preprocess_query}`);
    console.log(`  embed_model      = ${cfg.embed_model}`);
    console.log(`  threshold (live) = ${cfg.threshold}`);
    if (cfg.llm_mode !== 'mock') {
      console.log(`\n  ⚠️  llm_mode is "${cfg.llm_mode}". The sweep will be slow because seeding triggers real LLM calls.`);
      console.log(`     Restart with LLM_MODE=mock for fast sweeps.\n`);
    }
  }

  console.log('Resetting cache...');
  await resetCollection();

  const t0 = Date.now();
  console.log(`Seeding ${dataset.seeds.length} seeds...`);
  await seedCache();
  console.log(`  ${Date.now() - t0} ms\n`);

  console.log('Scoring test queries...');
  const results = [];
  for (const seed of dataset.seeds) {
    const paraphrases = dataset.paraphrases[seed] || [];
    for (const p of paraphrases) {
      const s = await scoreQuery(p);
      results.push({ query: p, bucket: 'paraphrase', expected_hit: true, target_seed: seed, score: s.top_score, matched: s.matched_question });
    }
  }
  for (const q of dataset.distinct) {
    const s = await scoreQuery(q);
    results.push({ query: q, bucket: 'distinct', expected_hit: false, score: s.top_score, matched: s.matched_question });
  }
  for (const q of dataset.cold) {
    const s = await scoreQuery(q);
    results.push({ query: q, bucket: 'cold', expected_hit: false, score: s.top_score, matched: s.matched_question });
  }

  // Per-query
  console.log('\n=== Per-query scores ===\n');
  console.log(`${pad('bucket', 11)} ${pad('expect', 7)} ${pad('score', 8)} query`);
  console.log('-'.repeat(80));
  for (const r of results) {
    const exp = r.expected_hit ? 'HIT' : 'MISS';
    const score = r.score != null ? r.score.toFixed(4) : '  n/a ';
    console.log(`${pad(r.bucket, 11)} ${pad(exp, 7)} ${pad(score, 8)} ${r.query}`);
  }

  // Threshold sweep
  console.log('\n=== Threshold sweep ===\n');
  const expHit = results.filter((r) => r.expected_hit);
  const expMiss = results.filter((r) => !r.expected_hit);
  console.log(`Paraphrases (should hit): ${expHit.length}`);
  console.log(`Distinct + cold (should miss): ${expMiss.length}\n`);
  console.log('threshold | TP  | FP  | recall  | precision | F1');
  console.log('----------|-----|-----|---------|-----------|------');
  for (const t of THRESHOLDS) {
    const tp = expHit.filter((r) => r.score != null && r.score >= t).length;
    const fp = expMiss.filter((r) => r.score != null && r.score >= t).length;
    const fn = expHit.length - tp;
    const recall = expHit.length > 0 ? tp / expHit.length : 0;
    const precision = tp + fp > 0 ? tp / (tp + fp) : 1;
    const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
    console.log(
      `   ${t.toFixed(2)}   | ${pad(tp, 3)} | ${pad(fp, 3)} | ${pad((recall * 100).toFixed(1) + '%', 7)} | ${pad((precision * 100).toFixed(1) + '%', 9)} | ${(f1 * 100).toFixed(1)}%`,
    );
  }

  // Best threshold by F1
  let best = { t: null, f1: -1 };
  for (const t of THRESHOLDS) {
    const tp = expHit.filter((r) => r.score != null && r.score >= t).length;
    const fp = expMiss.filter((r) => r.score != null && r.score >= t).length;
    const recall = expHit.length > 0 ? tp / expHit.length : 0;
    const precision = tp + fp > 0 ? tp / (tp + fp) : 1;
    const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
    if (f1 > best.f1) best = { t, f1 };
  }
  console.log(`\nBest by F1: threshold=${best.t.toFixed(2)} (F1=${(best.f1 * 100).toFixed(1)}%)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
