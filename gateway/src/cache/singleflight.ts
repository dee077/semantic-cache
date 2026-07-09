import { createHash } from 'node:crypto';

const inFlight = new Map<string, Promise<unknown>>();

export function keyFor(question: string): string {
  return createHash('sha256').update(question.trim().toLowerCase()).digest('hex');
}

export interface SingleflightResult<T> {
  value: T;
  leader: boolean;
}

export async function singleflight<T>(
  key: string,
  fn: () => Promise<T>,
): Promise<SingleflightResult<T>> {
  const existing = inFlight.get(key);
  if (existing) {
    return { value: (await existing) as T, leader: false };
  }
  const promise = fn().finally(() => {
    inFlight.delete(key);
  });
  inFlight.set(key, promise);
  return { value: (await promise) as T, leader: true };
}

export function getInFlightSize(): number {
  return inFlight.size;
}
