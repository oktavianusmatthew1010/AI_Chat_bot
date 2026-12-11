import Anthropic from '@anthropic-ai/sdk';
import { fetchWithRetry } from './fetch-retry.js';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { costOf, type ClassifyResult, type GenerateResult, type LlmProvider, type LlmUsage } from './types.js';

// Real provider: Haiku for classify, Sonnet for generate, OpenAI for embed.
// We instruct JSON via the system prompt and parse it, rather than relying on
// the SDK's output_config typing (not present in this SDK version). The schema
// is embedded in the system prompt for the model to follow.
export class AnthropicProvider implements LlmProvider {
  private client: Anthropic;
  constructor() {
    const key = env().ANTHROPIC_API_KEY;
    if (!key) throw new Error('ANTHROPIC_API_KEY not set');
    this.client = new Anthropic({ apiKey: key });
  }

  async classify<T>(opts: {
    system: string;
    user: string;
    schemaName: string;
    schema: Record<string, unknown>;
    cacheSystem?: boolean;
    maxTokens?: number;
    timeoutMs?: number;
  }): Promise<ClassifyResult<T>> {
    const model = env().ANTHROPIC_MODEL_FAST;
    const sys = `${opts.system}\n\nRespond with ONLY a single JSON object matching this schema (no prose, no markdown fences):\n${JSON.stringify(opts.schema)}`;
    const res = await this.client.messages.create({
      model,
      max_tokens: opts.maxTokens ?? 512,
      system: opts.cacheSystem
        ? [{ type: 'text', text: sys, cache_control: { type: 'ephemeral' } }]
        : sys,
      messages: [{ role: 'user', content: opts.user }],
    }, opts.timeoutMs ? { timeout: opts.timeoutMs } : undefined);
    const text = firstText(res);
    let data: T;
    try {
      data = JSON.parse(stripFences(text)) as T;
    } catch (err) {
      logger.error({ err: String(err), text: text.slice(0, 200) }, 'classify: bad JSON');
      throw new Error('classify returned non-JSON');
    }
    return { data, usage: usageOf(res, model), model };
  }

  async generate(opts: { system: string; user: string; cacheSystem?: boolean; maxTokens?: number; timeoutMs?: number }): Promise<GenerateResult> {
    const model = env().ANTHROPIC_MODEL_REPLY;
    const res = await this.client.messages.create({
      model,
      max_tokens: opts.maxTokens ?? 1024,
      system: opts.cacheSystem
        ? [{ type: 'text', text: opts.system, cache_control: { type: 'ephemeral' } }]
        : opts.system,
      messages: [{ role: 'user', content: opts.user }],
    });
    return { text: firstText(res), usage: usageOf(res, model), model };
  }

  async embed(texts: string[]): Promise<{ vectors: number[][]; usage: LlmUsage }> {
    return embedOpenAI(texts);
  }
}

function stripFences(s: string): string {
  const t = s.trim();
  if (t.startsWith('```')) {
    return t.replace(/^```[a-z]*\n?/i, '').replace(/```$/, '').trim();
  }
  return t;
}

function firstText(res: Anthropic.Message): string {
  for (const block of res.content) {
    if (block.type === 'text') return block.text;
  }
  return '';
}

function usageOf(res: Anthropic.Message, model: string): LlmUsage {
  const u = res.usage as {
    input_tokens?: number;
    output_tokens?: number;
    cache_read_input_tokens?: number;
    cache_creation_input_tokens?: number;
  };
  const inTok = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
  const outTok = u.output_tokens ?? 0;
  return { inputTokens: inTok, outputTokens: outTok, costUsd: costOf(model, inTok, outTok) };
}

// OpenAI embeddings via direct fetch (no openai SDK dependency).
export async function embedOpenAI(texts: string[]): Promise<{ vectors: number[][]; usage: LlmUsage }> {
  const key = env().OPENAI_API_KEY;
  if (!key) throw new Error('OPENAI_API_KEY not set');
  const model = env().OPENAI_EMBED_MODEL;
  const res = await fetchWithRetry('https://api.openai.com/v1/embeddings', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, input: texts.map((t) => t.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')) }),
  }, { timeoutMs: 10_000, label: `embed ${model}` });
  if (!res.ok) {
    const t = await res.text();
    throw new Error(`OpenAI embeddings ${res.status}: ${t.slice(0, 200)}`);
  }
  const json = (await res.json()) as {
    data: Array<{ index: number; embedding: number[] }>;
    usage: { prompt_tokens: number };
  };
  // The embeddings API does NOT guarantee `data` is returned in input order —
  // each item carries its input `index`. Reconstruct by index so text[i] gets
  // ITS OWN vector; positional mapping would silently mis-pair chunks with other
  // chunks' embeddings and corrupt the whole knowledge search index.
  const vectors: number[][] = new Array(texts.length);
  for (const d of json.data) {
    if (Number.isInteger(d.index) && d.index >= 0 && d.index < texts.length) vectors[d.index] = d.embedding;
  }
  // Defensive: fill any slot the API somehow omitted, so we never store a hole.
  for (let i = 0; i < texts.length; i++) if (!vectors[i]) vectors[i] = json.data[i]?.embedding ?? [];
  const inTok = json.usage?.prompt_tokens ?? 0;
  return { vectors, usage: { inputTokens: inTok, outputTokens: 0, costUsd: costOf(model, inTok, 0) } };
}
