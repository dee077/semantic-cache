// In-memory BM25 index over stored questions.
// Hybrid search uses this alongside vector search and combines via RRF.

const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'if', 'then', 'else', 'when', 'at', 'by', 'for', 'of',
  'in', 'on', 'to', 'from', 'with', 'is', 'am', 'are', 'was', 'were', 'be', 'been', 'being',
  'do', 'does', 'did', 'have', 'has', 'had', 'this', 'that', 'these', 'those',
  'i', 'you', 'he', 'she', 'it', 'we', 'they', 'my', 'your', 'his', 'her', 'its', 'our', 'their',
]);

interface Doc {
  id: string;
  text: string;
  tokens: string[];
  tf: Map<string, number>;
  len: number;
}

const docs = new Map<string, Doc>();
let idf: Map<string, number> = new Map();
let avgLen = 0;

const K1 = 1.5;
const B = 0.75;

export function tokenize(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^\w\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 0 && !STOPWORDS.has(t));
}

export function add(id: string, text: string): void {
  if (docs.has(id)) return;
  const tokens = tokenize(text);
  const tf = new Map<string, number>();
  for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
  docs.set(id, { id, text, tokens, tf, len: tokens.length });
  rebuildStats();
}

function rebuildStats(): void {
  const n = docs.size;
  const df = new Map<string, number>();
  let totalLen = 0;
  for (const d of docs.values()) {
    totalLen += d.len;
    const seen = new Set<string>();
    for (const t of d.tokens) {
      if (!seen.has(t)) {
        df.set(t, (df.get(t) ?? 0) + 1);
        seen.add(t);
      }
    }
  }
  avgLen = n > 0 ? totalLen / n : 0;
  const next = new Map<string, number>();
  for (const [term, freq] of df) {
    next.set(term, Math.log(1 + (n - freq + 0.5) / (freq + 0.5)));
  }
  idf = next;
}

export interface BM25Hit {
  id: string;
  text: string;
  score: number;
}

export function search(query: string, k: number = 10): BM25Hit[] {
  const tokens = tokenize(query);
  if (tokens.length === 0) return [];
  const scores = new Map<string, number>();
  for (const d of docs.values()) {
    let score = 0;
    for (const qt of tokens) {
      const tf = d.tf.get(qt) ?? 0;
      if (tf === 0) continue;
      const i = idf.get(qt) ?? 0;
      const num = tf * (K1 + 1);
      const den = tf + K1 * (1 - B + B * (d.len / (avgLen || 1)));
      score += i * (num / den);
    }
    if (score > 0) scores.set(d.id, score);
  }
  return Array.from(scores.entries())
    .map(([id, score]) => ({ id, text: docs.get(id)!.text, score }))
    .sort((a, b) => b.score - a.score)
    .slice(0, k);
}

export function clear(): void {
  docs.clear();
  idf = new Map();
  avgLen = 0;
}

export function size(): number {
  return docs.size;
}
