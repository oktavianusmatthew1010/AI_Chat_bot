import { env } from '../config/env.js';
import { AnthropicProvider } from './anthropic.js';
import { OpenAIProvider } from './openai.js';
import { MockProvider } from './mock.js';
import { logger } from '../lib/logger.js';
import type { LlmProvider } from './types.js';
import { applyBusiness } from './business.js';

let cached: LlmProvider | null = null;

export function llm(): LlmProvider {
  if (cached) return cached;
  cached = withBusinessPrompts(pick());
  return cached;
}

// Every system prompt passes through the turn's business context (business.ts).
function withBusinessPrompts(p: LlmProvider): LlmProvider {
  return {
    classify: (opts) => p.classify({ ...opts, system: applyBusiness(opts.system) }),
    generate: (opts) => p.generate({ ...opts, system: applyBusiness(opts.system) }),
    embed: (texts) => p.embed(texts),
    ...(p.describeImage ? { describeImage: (opts: { url: string; prompt: string }) => p.describeImage!({ ...opts, prompt: applyBusiness(opts.prompt) }) } : {}),
  } as LlmProvider;
}

function pick(): LlmProvider {
  const e = env();
  if (e.NODE_ENV === 'test' || e.LLM_MOCK || e.LLM_PROVIDER === 'mock') {
    return new MockProvider();
  }
  if (e.LLM_PROVIDER === 'anthropic') return new AnthropicProvider();
  if (e.LLM_PROVIDER === 'openai') return new OpenAIProvider();
  // auto
  if (e.ANTHROPIC_API_KEY) return new AnthropicProvider();
  if (e.OPENAI_API_KEY) {
    logger.info('LLM provider: OpenAI (no Anthropic key set)');
    return new OpenAIProvider();
  }
  logger.warn('No LLM key set; using deterministic mock provider');
  return new MockProvider();
}

export function _setLlmForTest(p: LlmProvider | null): void {
  cached = p;
}
