import { pipeline, type FeatureExtractionPipeline } from '@huggingface/transformers';
import { config } from '../config.js';

let extractor: FeatureExtractionPipeline | null = null;
let loading: Promise<FeatureExtractionPipeline> | null = null;

async function getExtractor(): Promise<FeatureExtractionPipeline> {
  if (extractor) return extractor;
  if (!loading) {
    loading = pipeline('feature-extraction', config.embedModel) as Promise<FeatureExtractionPipeline>;
  }
  extractor = await loading;
  return extractor;
}

export async function embed(text: string): Promise<number[]> {
  const ext = await getExtractor();
  const output = await ext(text, { pooling: 'mean', normalize: true });
  return Array.from(output.data as Float32Array);
}

export async function warmup(): Promise<void> {
  await embed('warmup');
}
