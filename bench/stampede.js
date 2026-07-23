// k6 script: fire N concurrent identical queries to verify single-flight collapses them into 1 LLM call.
// Run: k6 run -e QUERY="some novel question" bench/stampede.js
// Verify after run: GET /metrics — singleflight_collapsed_total should equal N-1, llm_calls_total +1.
import http from 'k6/http';
import { check } from 'k6';
import { Trend } from 'k6/metrics';

const URL = __ENV.URL || 'http://localhost:3000/query';
const QUERY = __ENV.QUERY || `stampede test ${Date.now()} novel query unique to this run`;
const VUS = Number(__ENV.VUS || 50);

const totalLatency = new Trend('stampede_total_ms');

export const options = {
  scenarios: {
    burst: {
      executor: 'shared-iterations',
      vus: VUS,
      iterations: VUS,
      maxDuration: '10m',
    },
  },
};

export function setup() {
  const before = http.get(URL.replace('/query', '/metrics'));
  return { before: before.body, query: QUERY };
}

export default function (data) {
  const res = http.post(URL, JSON.stringify({ question: data.query }), {
    headers: { 'Content-Type': 'application/json' },
    timeout: '10m',
  });
  check(res, {
    'status 200': (r) => r.status === 200,
    'has answer': (r) => r.json('answer') !== '',
  });
  if (res.status === 200) {
    totalLatency.add(res.json('timings_ms').total);
  }
}

export function teardown(data) {
  const after = http.get(URL.replace('/query', '/metrics'));
  console.log('=== METRICS BEFORE ===\n' + data.before);
  console.log('=== METRICS AFTER ===\n' + after.body);
  console.log(`\nQuery used: "${data.query}"`);
  console.log(`Expected: llm_calls_total +1, singleflight_collapsed_total +${VUS - 1}`);
}
