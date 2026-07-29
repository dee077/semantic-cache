import { describe, it, expect } from 'vitest';
import { singleflight, keyFor, getInFlightSize } from './singleflight.js';

describe('keyFor', () => {
  it('normalizes whitespace and case before hashing', () => {
    expect(keyFor('hello')).toBe(keyFor('  HELLO  '));
    expect(keyFor('Hello World')).toBe(keyFor('hello world'));
  });

  it('produces different keys for different inputs', () => {
    expect(keyFor('hello')).not.toBe(keyFor('world'));
  });
});

describe('singleflight', () => {
  it('first call is the leader', async () => {
    const r = await singleflight('k_lone', async () => 'value');
    expect(r.value).toBe('value');
    expect(r.leader).toBe(true);
  });

  it('collapses N concurrent calls to one fn invocation', async () => {
    let invocations = 0;
    const fn = async () => {
      invocations += 1;
      await new Promise((res) => setTimeout(res, 30));
      return 'val';
    };
    const [a, b, c] = await Promise.all([
      singleflight('k_burst', fn),
      singleflight('k_burst', fn),
      singleflight('k_burst', fn),
    ]);
    expect(invocations).toBe(1);
    expect(a.value).toBe('val');
    expect(b.value).toBe('val');
    expect(c.value).toBe('val');
    const leaderCount = [a.leader, b.leader, c.leader].filter(Boolean).length;
    expect(leaderCount).toBe(1);
  });

  it('cleans up the in-flight entry after the leader settles', async () => {
    await singleflight('k_clean', async () => 'x');
    expect(getInFlightSize()).toBe(0);
  });

  it('propagates errors to all followers', async () => {
    const fn = async () => {
      await new Promise((res) => setTimeout(res, 10));
      throw new Error('boom');
    };
    const [a, b] = [singleflight('k_err', fn), singleflight('k_err', fn)];
    await expect(a).rejects.toThrow('boom');
    await expect(b).rejects.toThrow('boom');
    expect(getInFlightSize()).toBe(0);
  });

  it('different keys do not interfere', async () => {
    let runs = 0;
    const fn = async () => {
      runs += 1;
      return runs;
    };
    const [a, b] = await Promise.all([
      singleflight('k_a', fn),
      singleflight('k_b', fn),
    ]);
    expect(a.leader).toBe(true);
    expect(b.leader).toBe(true);
    expect(runs).toBe(2);
  });
});
