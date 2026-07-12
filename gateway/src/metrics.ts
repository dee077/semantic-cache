import { getInFlightSize } from './cache/singleflight.js';

export const counters = {
  requests_total: 0,
  hits_total: 0,
  misses_total: 0,
  llm_calls_total: 0,
  singleflight_collapsed_total: 0,
  errors_total: 0,
};

export type CounterName = keyof typeof counters;

export function inc(name: CounterName, by: number = 1): void {
  counters[name] += by;
}

export function renderProm(): string {
  const lines: string[] = [];
  for (const [name, value] of Object.entries(counters)) {
    lines.push(`# TYPE semcache_${name} counter`);
    lines.push(`semcache_${name} ${value}`);
  }
  lines.push(`# TYPE semcache_inflight gauge`);
  lines.push(`semcache_inflight ${getInFlightSize()}`);
  return lines.join('\n') + '\n';
}
