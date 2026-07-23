// k6 script: mixed-traffic load test against an already-warmed cache.
// Picks queries from a 60/30/10 mix of paraphrases / cold / distinct.
// Run: k6 run bench/load.js
import http from 'k6/http';
import { check } from 'k6';
import { SharedArray } from 'k6/data';
import { Counter, Trend } from 'k6/metrics';

const dataset = new SharedArray('dataset', () => [JSON.parse(open('./dataset.json'))]);
const URL = __ENV.URL || 'http://localhost:3000/query';

const hitLatency = new Trend('hit_total_ms');
const missLatency = new Trend('miss_total_ms');
const hits = new Counter('cache_hits');
const misses = new Counter('cache_misses');

export const options = {
  scenarios: {
    steady: {
      executor: 'constant-vus',
      vus: Number(__ENV.VUS || 3),
      duration: __ENV.DURATION || '90s',
    },
  },
};

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

export default function () {
  const ds = dataset[0];
  const r = Math.random();
  let q;
  if (r < 0.6) {
    const seed = pick(ds.seeds);
    const paras = ds.paraphrases[seed] || [seed];
    q = pick(paras);
  } else if (r < 0.9) {
    q = pick(ds.cold);
  } else {
    q = pick(ds.distinct);
  }

  const res = http.post(URL, JSON.stringify({ question: q }), {
    headers: { 'Content-Type': 'application/json' },
    timeout: '10m',
  });

  if (res.status !== 200) return;
  const body = res.json();
  if (body.cache === 'hit') {
    hits.add(1);
    hitLatency.add(body.timings_ms.total);
  } else {
    misses.add(1);
    missLatency.add(body.timings_ms.total);
  }
  check(res, { 'has answer': (r) => r.json('answer') !== '' });
}

export function teardown() {
  const m = http.get(URL.replace('/query', '/metrics'));
  console.log('=== FINAL METRICS ===\n' + m.body);
}
