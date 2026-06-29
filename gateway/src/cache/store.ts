import { QdrantClient } from '@qdrant/js-client-rest';
import { randomUUID } from 'node:crypto';
import { config, VECTOR_SIZE } from '../config.js';
import * as bm25 from './bm25.js';

const client = new QdrantClient({ url: config.qdrantUrl });

export async function ensureCollection(): Promise<void> {
  const { collections } = await client.getCollections();
  const exists = collections.some((c) => c.name === config.collectionName);
  if (!exists) {
    await client.createCollection(config.collectionName, {
      vectors: { size: VECTOR_SIZE, distance: 'Cosine' },
    });
  }
}

export interface Hit {
  score: number;
  question: string;
  answer: string;
}

export async function search(vector: number[]): Promise<Hit | null> {
  const result = await client.search(config.collectionName, {
    vector,
    limit: 1,
    with_payload: true,
  });
  if (result.length === 0) return null;
  const top = result[0]!;
  const payload = top.payload as { question?: string; answer?: string } | undefined;
  if (!payload?.question || !payload?.answer) return null;
  return { score: top.score, question: payload.question, answer: payload.answer };
}

export async function searchHybrid(question: string, vector: number[]): Promise<Hit | null> {
  const k = 10;
  const vectorResults = await client.search(config.collectionName, {
    vector,
    limit: k,
    with_payload: true,
  });
  const bm25Results = bm25.search(question, k);

  if (vectorResults.length === 0 && bm25Results.length === 0) return null;

  const RRF_K = 60;
  const fused = new Map<string, number>();
  vectorResults.forEach((r, rank) => {
    const id = String(r.id);
    fused.set(id, (fused.get(id) ?? 0) + 1 / (RRF_K + rank));
  });
  bm25Results.forEach((r, rank) => {
    fused.set(r.id, (fused.get(r.id) ?? 0) + 1 / (RRF_K + rank));
  });

  const sorted = [...fused.entries()].sort((a, b) => b[1] - a[1]);
  if (sorted.length === 0) return null;
  const winnerId = sorted[0]![0];

  const fromVec = vectorResults.find((r) => String(r.id) === winnerId);
  if (fromVec) {
    const payload = fromVec.payload as { question?: string; answer?: string } | undefined;
    if (!payload?.question || !payload?.answer) return null;
    return { score: fromVec.score, question: payload.question, answer: payload.answer };
  }

  // BM25-only winner — fetch from Qdrant including its vector to compute cosine
  const points = await client.retrieve(config.collectionName, {
    ids: [winnerId],
    with_payload: true,
    with_vector: true,
  });
  if (points.length === 0) return null;
  const point = points[0]!;
  const payload = point.payload as { question?: string; answer?: string } | undefined;
  if (!payload?.question || !payload?.answer) return null;
  const otherVec = (Array.isArray(point.vector) ? point.vector : null) as number[] | null;
  if (!otherVec) return null;
  return { score: dot(vector, otherVec), question: payload.question, answer: payload.answer };
}

function dot(a: number[], b: number[]): number {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += a[i]! * b[i]!;
  return s;
}

export async function upsert(vector: number[], question: string, answer: string): Promise<string> {
  const id = randomUUID();
  await client.upsert(config.collectionName, {
    wait: false,
    points: [
      {
        id,
        vector,
        payload: { question, answer, created_at: Date.now() },
      },
    ],
  });
  bm25.add(id, question);
  return id;
}

export async function rebuildBm25(): Promise<number> {
  bm25.clear();
  let offset: string | number | undefined | null = undefined;
  let count = 0;
  for (let i = 0; i < 1000; i++) {
    const result = await client.scroll(config.collectionName, {
      limit: 256,
      offset: offset ?? undefined,
      with_payload: true,
    });
    for (const point of result.points ?? []) {
      const payload = point.payload as { question?: string } | undefined;
      if (payload?.question) {
        bm25.add(String(point.id), payload.question);
        count++;
      }
    }
    if (!result.next_page_offset) break;
    offset = result.next_page_offset as string | number;
  }
  return count;
}
