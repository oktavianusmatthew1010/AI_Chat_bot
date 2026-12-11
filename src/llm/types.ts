// Provider-agnostic LLM surface used by the pipeline stages.
// Real impl = Anthropic; tests/dev-without-keys = deterministic mock.

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface ClassifyResult<T> {
  data: T;
  usage: LlmUsage;
  model: string;
}

export interface GenerateResult {
  text: string;
  usage: LlmUsage;
  model: string;
}

export interface LlmProvider {
  // Structured classification (front stages: detect / intent / risk judge).
  // Uses the fast model. Returns the parsed JSON object validated by caller.
  classify<T>(opts: {
    system: string;
    user: string;
    schemaName: string;
    schema: Record<string, unknown>;
    cacheSystem?: boolean;
    // Defaults (512 tokens, the provider's quick JSON timeout) suit the short
    // front-stage classifiers; a long structured answer (the console
    // translator's batch) raises them.
    maxTokens?: number;
    timeoutMs?: number;
  }): Promise<ClassifyResult<T>>;

  // Free-text generation (customer-facing reply). Uses the reply model.
  generate(opts: {
    system: string;
    user: string;
    cacheSystem?: boolean;
    // Default 1024 tokens / the provider's prose timeout suit a chat reply; a
    // long document rewrite (knowledge-ingest refine) raises them.
    maxTokens?: number;
    timeoutMs?: number;
  }): Promise<GenerateResult>;

  // Embeddings for retrieval.
  embed(texts: string[]): Promise<{ vectors: number[][]; usage: LlmUsage }>;

  // Optional: describe/extract text from a customer image (screenshot, deposit
  // slip, error screen). Only providers with a vision model implement it.
  describeImage?(opts: { url: string; prompt: string }): Promise<GenerateResult>;
}

// Pricing per 1M tokens (USD). Source: claude-api skill model table + OpenAI.
export const PRICING = {
  'claude-sonnet-4-6': { in: 3.0, out: 15.0 },
  'claude-haiku-4-5': { in: 1.0, out: 5.0 },
  'claude-opus-4-7': { in: 5.0, out: 25.0 },
  'gpt-4o-mini': { in: 0.15, out: 0.6 },
  'gpt-4o': { in: 2.5, out: 10.0 },
  'gpt-5-mini': { in: 0.25, out: 2.0 },
  'gpt-5.2': { in: 1.75, out: 14.0 },
  'gpt-5.4': { in: 2.5, out: 15.0 },
  'gpt-5.6-luna': { in: 1.0, out: 6.0 }, // REPLY model (replaced gpt-5.2, retired 2026-08-10)
  'gpt-5.4-nano': { in: 0.2, out: 1.25 }, // FAST model (replaced gpt-4o-mini)
  'gpt-5.4-mini': { in: 0.75, out: 4.5 }, // REPLY model (stability: temp-0 capable, replaced gpt-5.6-luna)
  'text-embedding-3-small': { in: 0.02, out: 0 },
} as const;

export function costOf(model: string, inTok: number, outTok: number): number {
  const p = (PRICING as Record<string, { in: number; out: number }>)[model];
  if (!p) return 0;
  return (inTok / 1_000_000) * p.in + (outTok / 1_000_000) * p.out;
}
