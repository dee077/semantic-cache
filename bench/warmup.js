// k6 script: send each seed once to populate the cache.
// Run: k6 run bench/warmup.js
import http from 'k6/http';
import { check, sleep } from 'k6';
import { SharedArray } from 'k6/data';

const dataset = new SharedArray('dataset', () => [JSON.parse(open('./dataset.json'))]);
const URL = __ENV.URL || 'http://localhost:3000/query';

export const options = {
  scenarios: {
    seed: {
      executor: 'shared-iterations',
      vus: 1,
      iterations: dataset[0].seeds.length,
      maxDuration: '15m',
    },
  },
};

export default function () {
  const seeds = dataset[0].seeds;
  const q = seeds[__ITER % seeds.length];
  const res = http.post(URL, JSON.stringify({ question: q }), {
    headers: { 'Content-Type': 'application/json' },
    timeout: '10m',
  });
  check(res, {
    'status 200': (r) => r.status === 200,
    'has answer': (r) => r.json('answer') !== '',
  });
  sleep(0.2);
}
