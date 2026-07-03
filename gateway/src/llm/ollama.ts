import { Ollama } from 'ollama';
import { createHash } from 'node:crypto';
import { config } from '../config.js';

const ollama = new Ollama({ host: config.ollamaUrl });

const MOCK_TEMPLATES = [
  'Mock answer A for: "%s"',
  'Mock answer B for: "%s"',
  'Mock answer C for: "%s"',
];

function mockAnswer(question: string): string {
  const h = createHash('sha256').update(question).digest();
  const idx = h.readUInt8(0) % MOCK_TEMPLATES.length;
  return MOCK_TEMPLATES[idx]!.replace('%s', question);
}

const sleep = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));

export async function generate(question: string): Promise<string> {
  if (config.llmMode === 'mock') {
    if (config.mockLlmDelayMs > 0) await sleep(config.mockLlmDelayMs);
    return mockAnswer(question);
  }

  const response = await ollama.generate({
    model: config.ollamaModel,
    prompt: question,
    stream: false,
  });
  return response.response.trim();
}
