import { describe, it, expect } from 'vitest';
import { normalize } from './preprocess.js';

describe('normalize', () => {
  it('lowercases', () => {
    expect(normalize('Hello World')).toBe('hello world');
  });

  it('strips trailing punctuation', () => {
    expect(normalize('how are you?')).toBe('how are you');
    expect(normalize('amazing!')).toBe('amazing');
    expect(normalize('done.')).toBe('done');
    expect(normalize('what?!?!')).toBe('what');
  });

  it('strips polite prefixes', () => {
    expect(normalize('please tell me about kafka')).toBe('about kafka');
    expect(normalize('Can you explain how SSH works?')).toBe('how ssh works');
    expect(normalize("I want to know what's new in Postgres 15")).toBe("what's new in postgres 15");
  });

  it('strips multiple stacked prefixes', () => {
    expect(normalize('please can you tell me about kafka')).toBe('about kafka');
  });

  it('preserves question form prefixes (how, why, what)', () => {
    expect(normalize('how do I reset my password?')).toBe('how do i reset my password');
    expect(normalize('what is the time complexity of quicksort?')).toBe('what is the time complexity of quicksort');
  });

  it('falls back to original trim if stripping leaves nothing', () => {
    expect(normalize('   please   ')).toBe('please');
  });

  it('handles empty-ish input gracefully', () => {
    expect(normalize('   ')).toBe('');
  });
});
