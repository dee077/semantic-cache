import Fastify from 'fastify';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { config } from './config.js';
import { queryRoute } from './routes/query.js';
import { ensureCollection, rebuildBm25 } from './cache/store.js';
import { warmup } from './cache/embedder.js';
import { renderProm } from './metrics.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const indexHtml = readFileSync(resolve(__dirname, '../public/index.html'), 'utf8');

async function main(): Promise<void> {
  const app = Fastify({
    logger: {
      level: config.logLevel,
      transport: { target: 'pino-pretty', options: { translateTime: 'SYS:HH:MM:ss', ignore: 'pid,hostname' } },
    },
  });

  app.get('/', async (_req, reply) => {
    reply.header('content-type', 'text/html; charset=utf-8');
    return indexHtml;
  });

  app.get('/health', async () => ({ ok: true }));

  app.get('/config', async () => ({
    threshold: config.similarityThreshold,
    embed_model: config.embedModel,
    llm_model: config.llmMode === 'mock' ? 'mock' : config.ollamaModel,
    llm_mode: config.llmMode,
    preprocess_query: config.preprocessQuery,
    hybrid_search: config.hybridSearch,
  }));

  app.get('/metrics', async (_req, reply) => {
    reply.header('content-type', 'text/plain; version=0.0.4');
    return renderProm();
  });

  await app.register(queryRoute);

  app.log.info({ qdrant: config.qdrantUrl, ollama: config.ollamaUrl }, 'bootstrapping...');
  app.log.info('warming up embedder (first run downloads ~22MB model)...');
  await warmup();
  app.log.info('ensuring qdrant collection exists...');
  await ensureCollection();

  if (config.hybridSearch) {
    app.log.info('rebuilding BM25 index from Qdrant...');
    const count = await rebuildBm25();
    app.log.info({ docs: count }, 'BM25 ready');
  }

  await app.listen({ port: config.port, host: '0.0.0.0' });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
