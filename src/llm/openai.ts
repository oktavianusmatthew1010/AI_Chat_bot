// OpenAI provider with HYBRID per-stage routing: a cheap FAST model for the
// front classification stages, a smarter REPLY model for the customer answer.
// Models resolved from OPENAI_CHAT_MODEL_FAST / _REPLY (falling back to
// OPENAI_CHAT_MODEL). Handles the gpt-5.x param differences.
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { fetchWithRetry } from './fetch-retry.js';
import { embedOpenAI } from './anthropic.js';
import { costOf, type ClassifyResult, type GenerateResult, type LlmProvider, type LlmUsage } from './types.js';

// A text sliced mid-emoji (chat history, knowledge chunks) leaves a lone UTF-16
// surrogate; OpenAI rejects the whole request with 400 "Invalid body: failed to
// parse JSON value" and the chat degraded to a human handoff (RRFX #205,
// 2026-11-23). Every string in every request body is cleaned here.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
export function safeBody(body: unknown): string {
  return JSON.stringify(body, (_k, v) => (typeof v === 'string' ? v.replace(LONE_SURROGATE, '') : v));
}

const CHAT_URL = 'https://api.openai.com/v1/chat/completions';

export class OpenAIProvider implements LlmProvider {
  private key: string;
  private fastModel: string;
  private replyModel: string;
  constructor() {
    const e = env();
    if (!e.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY not set');
    this.key = e.OPENAI_API_KEY;
    this.fastModel = e.OPENAI_CHAT_MODEL_FAST ?? e.OPENAI_CHAT_MODEL;
    this.replyModel = e.OPENAI_CHAT_MODEL_REPLY ?? e.OPENAI_CHAT_MODEL;
  }

  async classify<T>(opts: {
    system: string;
    user: string;
    schemaName: string;
    schema: Record<string, unknown>;
    maxTokens?: number;
    timeoutMs?: number;
  }): Promise<ClassifyResult<T>> {
    // Front stages → FAST model.
    const system = `${opts.system}\n\nRespond with ONLY a JSON object matching this schema:\n${JSON.stringify(opts.schema)}`;
    const { content, usage, model } = await this.chat(this.fastModel, system, opts.user, true, opts.maxTokens ?? 512, opts.timeoutMs);
    let data: T;
    try {
      data = JSON.parse(content) as T;
    } catch (err) {
      logger.error({ err: String(err), content: content.slice(0, 200) }, 'openai classify: bad JSON');
      throw new Error('classify returned non-JSON');
    }
    return { data, usage, model };
  }

  async generate(opts: { system: string; user: string; maxTokens?: number; timeoutMs?: number }): Promise<GenerateResult> {
    // Customer-facing reply → REPLY (smart) model. Free-text per the
    // LlmProvider contract (see types.ts) — do NOT force response_format:
    // json_object here. Some callers (renderInLang, askForDetails) explicitly
    // ask for plain prose ("no quotes, no notes"); forcing JSON mode on those
    // contradicts the prompt and makes the model invent a wrapper key (e.g.
    // `{"translation": "..."}`), which then leaks to the customer verbatim
    // since generate()'s callers that want prose never JSON.parse the result.
    // Callers that DO want JSON (generateReply, adaptTemplateReply, etc.)
    // already say so in their own system prompt and JSON.parse the output
    // themselves, same as the Anthropic provider — so this stays safe for them.
    const { content, usage, model } = await this.chat(this.replyModel, opts.system, opts.user, false, opts.maxTokens ?? 1024, opts.timeoutMs);
    return { text: content, usage, model };
  }

  async embed(texts: string[]): Promise<{ vectors: number[][]; usage: LlmUsage }> {
    return embedOpenAI(texts);
  }

  // Vision: describe/extract text from a customer image using the (smart) reply
  // model, which is multimodal (gpt-4o / gpt-5.x).
  async describeImage(opts: { url: string; prompt: string }): Promise<GenerateResult> {
    const model = this.replyModel;
    const isV5 = usesCompletionTokens(model);
    const tokenParam = isV5 ? { max_completion_tokens: 2000 } : { max_tokens: 700 };
    const res = await fetchWithRetry(CHAT_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.key}`, 'Content-Type': 'application/json' },
      body: safeBody({
        model,
        ...tokenParam,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: opts.prompt },
              { type: 'image_url', image_url: { url: opts.url } },
            ],
          },
        ],
      }),
    }, { timeoutMs: 30_000, label: `vision ${model}` });
    if (!res.ok) {
      const t = await res.text();
      throw new Error(`OpenAI vision (${model}) ${res.status}: ${t.slice(0, 200)}`);
    }
    const j = (await res.json()) as {
      choices: Array<{ message: { content: string } }>;
      usage: { prompt_tokens: number; completion_tokens: number };
    };
    const content = j.choices[0]?.message?.content ?? '';
    const inTok = j.usage?.prompt_tokens ?? 0;
    const outTok = j.usage?.completion_tokens ?? 0;
    return { text: content, usage: { inputTokens: inTok, outputTokens: outTok, costUsd: costOf(model, inTok, outTok) }, model };
  }

  private async chat(
    model: string,
    system: string,
    user: string,
    json: boolean,
    maxTokens: number,
    timeoutMs?: number,
  ): Promise<{ content: string; usage: LlmUsage; model: string }> {
    // gpt-5.x renamed max_tokens → max_completion_tokens and reserves headroom
    // for reasoning tokens, so give it more budget.
    const isV5 = usesCompletionTokens(model);
    const tokenParam = isV5 ? { max_completion_tokens: Math.max(maxTokens, 2000) } : { max_tokens: maxTokens };

    // response_format:json_object requires the literal word "json" somewhere in
    // the messages. Newer gpt-5.x models (e.g. gpt-5.4-nano / gpt-5.6-luna)
    // ENFORCE this and 400 otherwise; gpt-4o-mini / gpt-5.2 were lenient.
    // classify() already injects a JSON instruction; guard generate() and any
    // future caller so a prompt that forgets "json" can never 400 the model.
    const sysContent = json && !/json/i.test(system) && !/json/i.test(user)
      ? `${system}\n\nRespond with a single valid JSON object.`
      : system;

    // Determinism for STABILITY: temperature 0 makes the same question yield the
    // same answer (the default ~1.0 rolls dice every call). gpt-5.4 / gpt-4o
    // accept 0; gpt-5.5+/gpt-6/o-series reasoning models only support the default
    // (1) and 400 on any other value, so skip it for them.
    const supportsTemp0 = !/^(gpt-5\.[5-9]|gpt-6|o[1-9])/.test(model);
    // gpt-5.x are REASONING models: they accept temperature only while
    // reasoning_effort is "none" (today the default). Pin it explicitly so our
    // determinism can't be silently lost if OpenAI changes that default, and so
    // the dependency is visible to whoever edits this next. "none" is also the
    // latency-optimised path OpenAI recommends for classification/ranking.
    const pinEffortNone = supportsTemp0 && /^gpt-5/.test(model);

    const res = await fetchWithRetry(CHAT_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.key}`, 'Content-Type': 'application/json' },
      body: safeBody({
        model,
        ...tokenParam,
        ...(supportsTemp0 ? { temperature: 0 } : {}),
        ...(pinEffortNone ? { reasoning_effort: 'none' } : {}),
        ...(json ? { response_format: { type: 'json_object' } } : {}),
        messages: [
          { role: 'system', content: sysContent },
          { role: 'user', content: user },
        ],
      }),
    // JSON calls: 10 s (was 6 s). Multi-market (staging 2026-11-09): Bangla /
    // Urdu / Spanish JSON answers often passed 6 s — 29 timeouts in a day and two
    // pipeline-error handoffs in a 30-chat test; prod (Tagalog / English) had none.
    }, { timeoutMs: timeoutMs ?? (json ? 10_000 : 25_000), label: `chat ${model}` });
    if (!res.ok) {
      const t = await res.text();
      throw new Error(`OpenAI chat (${model}) ${res.status}: ${t.slice(0, 200)}`);
    }
    const j = (await res.json()) as {
      choices: Array<{ message: { content: string } }>;
      usage: { prompt_tokens: number; completion_tokens: number };
    };
    const content = j.choices[0]?.message?.content ?? '';
    const inTok = j.usage?.prompt_tokens ?? 0;
    const outTok = j.usage?.completion_tokens ?? 0;
    return { content, usage: { inputTokens: inTok, outputTokens: outTok, costUsd: costOf(model, inTok, outTok) }, model };
  }
}

// gpt-5.x and later (gpt-6…) and the o-series renamed max_tokens →
// max_completion_tokens and 400 on the old name. Was /^gpt-5/ only — staging
// on gpt-6-luna got a 400 on every generate/describeImage call (2026-10-12).
function usesCompletionTokens(model: string): boolean {
  return /^(gpt-([5-9]|\d{2,})|o[1-9])/.test(model);
}
