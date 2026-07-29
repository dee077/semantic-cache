import { describe, it, expect, beforeEach } from 'vitest';
import * as bm25 from './bm25.js';

describe('bm25', () => {
  beforeEach(() => bm25.clear());

  it('tokenize lowercases, strips punctuation, drops stopwords', () => {
    expect(bm25.tokenize('The Quick BROWN fox?!')).toEqual(['quick', 'brown', 'fox']);
    expect(bm25.tokenize('what is the time complexity of quicksort?')).toEqual([
      'what',
      'time',
      'complexity',
      'quicksort',
    ]);
  });

  it('returns empty for empty index', () => {
    expect(bm25.search('anything')).toEqual([]);
  });

  it('returns empty for query with no non-stopword tokens', () => {
    bm25.add('1', 'how to bake a cake');
    expect(bm25.search('the and is')).toEqual([]);
  });

  it('finds a doc that shares tokens with the query', () => {
    bm25.add('d1', 'how to bake a chocolate cake');
    const r = bm25.search('chocolate recipe');
    expect(r).toHaveLength(1);
    expect(r[0]!.id).toBe('d1');
    expect(r[0]!.score).toBeGreaterThan(0);
  });

  it('ranks more relevant docs higher', () => {
    bm25.add('d1', 'how to bake a chocolate cake');
    bm25.add('d2', 'how to bake banana bread');
    bm25.add('d3', 'how to set up SSH keys for GitHub');
    const r = bm25.search('chocolate cake');
    expect(r[0]!.id).toBe('d1');
    expect(r.find((x) => x.id === 'd3')).toBeUndefined();
  });

  it('rare tokens drive ranking (high IDF)', () => {
    bm25.add('common', 'how to do something');
    bm25.add('rare', 'understanding kafka topic partitioning');
    const r = bm25.search('kafka partitioning');
    expect(r[0]!.id).toBe('rare');
  });

  it('add is idempotent on duplicate id', () => {
    bm25.add('d1', 'first text');
    bm25.add('d1', 'overwrite ignored');
    expect(bm25.size()).toBe(1);
    const r = bm25.search('first');
    expect(r[0]!.id).toBe('d1');
    expect(bm25.search('overwrite')).toEqual([]);
  });

  it('clear empties the index', () => {
    bm25.add('d1', 'foo');
    bm25.add('d2', 'bar');
    expect(bm25.size()).toBe(2);
    bm25.clear();
    expect(bm25.size()).toBe(0);
    expect(bm25.search('foo')).toEqual([]);
  });
});
