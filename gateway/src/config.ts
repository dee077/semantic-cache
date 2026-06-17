import 'dotenv/config';

export const config = {
  port: Number(process.env.PORT ?? 3000),
  logLevel: process.env.LOG_LEVEL ?? 'info',

  qdrantUrl: process.env.QDRANT_URL ?? 'http://localhost:6333',
  collectionName: process.env.COLLECTION_NAME ?? 'semcache',

  ollamaUrl: process.env.OLLAMA_URL ?? 'http://localhost:11434',
  ollamaModel: process.env.OLLAMA_MODEL ?? 'llama3.2:1b',

  embedModel: process.env.EMBED_MODEL ?? 'Xenova/all-MiniLM-L6-v2',
  similarityThreshold: Number(process.env.SIMILARITY_THRESHOLD ?? 0.95),

  llmMode: (process.env.LLM_MODE ?? 'ollama') as 'ollama' | 'mock',
  mockLlmDelayMs: Number(process.env.MOCK_LLM_DELAY_MS ?? 0),

  preprocessQuery: (process.env.PREPROCESS_QUERY ?? 'false') === 'true',
  hybridSearch: (process.env.HYBRID_SEARCH ?? 'false') === 'true',
} as const;

export const VECTOR_SIZE = 384;
