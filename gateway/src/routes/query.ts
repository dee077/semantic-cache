import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { embed } from '../cache/embedder.js';
import { search, searchHybrid, upsert } from '../cache/store.js';
import { keyFor, singleflight } from '../cache/singleflight.js';
import { normalize } from '../cache/preprocess.js';
import { generate } from '../llm/ollama.js';
import { config } from '../config.js';
import { inc } from '../metrics.js';

const querySchema = z.object({
  question: z.string().trim().min(1).max(2000),
});

const scoreSchema = z.object({
  question: z.string().trim().min(1).max(2000),
});

interface QueryResult {
  cache: 'hit' | 'miss';
  answer: string;
  score: number | null;
  matched_question?: string;
  timings_ms: { embed: number; search: number; llm?: number; total: number };
}

function preprocess(question: string): string {
  return config.preprocessQuery ? normalize(question) : question.trim();
}

async function searchAny(cleaned: string, vec: number[]) {
  return config.hybridSearch ? searchHybrid(cleaned, vec) : search(vec);
}

export async function queryRoute(app: FastifyInstance): Promise<void> {
  app.post('/query', async (req, reply) => {
    inc('requests_total');

    const parse = querySchema.safeParse(req.body);
    if (!parse.success) {
      inc('errors_total');
      return reply.code(400).send({ error: 'invalid_body', detail: parse.error.flatten() });
    }
    const { question } = parse.data;
    const cleaned = preprocess(question);
    const key = keyFor(cleaned);

    const { value, leader } = await singleflight<QueryResult>(key, async () => {
      const t0 = performance.now();
      const vec = await embed(cleaned);
      const tEmbed = performance.now() - t0;

      const tSearch0 = performance.now();
      const hit = await searchAny(cleaned, vec);
      const tSearch = performance.now() - tSearch0;

      if (hit && hit.score >= config.similarityThreshold) {
        return {
          cache: 'hit',
          answer: hit.answer,
          score: hit.score,
          matched_question: hit.question,
          timings_ms: { embed: round(tEmbed), search: round(tSearch), total: round(tEmbed + tSearch) },
        };
      }

      inc('llm_calls_total');
      const tLlm0 = performance.now();
      const answer = await generate(question);
      const tLlm = performance.now() - tLlm0;

      upsert(vec, question, answer).catch((err) => req.log.error({ err }, 'upsert failed'));

      return {
        cache: 'miss',
        answer,
        score: hit?.score ?? null,
        timings_ms: {
          embed: round(tEmbed),
          search: round(tSearch),
          llm: round(tLlm),
          total: round(tEmbed + tSearch + tLlm),
        },
      };
    });

    if (value.cache === 'hit') inc('hits_total');
    else inc('misses_total');
    if (!leader) inc('singleflight_collapsed_total');

    return { ...value, single_flight: leader ? 'leader' : 'follower' };
  });

  app.post('/score', async (req, reply) => {
    const parse = scoreSchema.safeParse(req.body);
    if (!parse.success) {
      return reply.code(400).send({ error: 'invalid_body', detail: parse.error.flatten() });
    }
    const { question } = parse.data;
    const cleaned = preprocess(question);
    const vec = await embed(cleaned);
    const top = await searchAny(cleaned, vec);
    return {
      question,
      preprocessed: cleaned,
      top_score: top?.score ?? null,
      matched_question: top?.question ?? null,
    };
  });
}

function round(ms: number): number {
  return Math.round(ms * 100) / 100;
}
