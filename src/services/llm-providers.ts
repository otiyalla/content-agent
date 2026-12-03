import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import type { Fetch } from 'openai/core';
import { env } from '../config/env';

// ---------------------------------------------------------------------------
// Provider chain, tried in order (a provider without an API key is skipped):
//
//   1. OpenAI             (primary)
//   2. Anthropic Claude   (first backup)
//   3. xAI Grok           (second backup — OpenAI-compatible API at api.x.ai)
//
// The model depends on the job (Tier). Prices per 1M tokens, input / output, as listed on 3 Dec 2026:
//
//   tier       OpenAI                     Claude                         Grok
//   writing    GPT-6.2 Sol    $2 / $10    Opus 5.5        $4 / $20      grok-4.7   (week plan, Reel scripts)
//   complex    GPT-6.1 Terra  $1 / $5     Sonnet 5.5 low  $2 / $10      grok-4.7   (posts, replies, analysis)
//   simple     GPT-6 Luna  $0.10 / $0.50  Haiku 5.5 low   $0.10 / $0.50 grok-4.3   (search queries, scores)
//
// The week plan and Reel scripts call Claude themselves (structured output, Opus 5.5); everything else goes through
// complete(). Every hop is logged as [LLM_FALLBACK], with the provider that served it, so it shows in the Action logs.
// ---------------------------------------------------------------------------

export type ProviderName = 'anthropic' | 'openai' | 'xai';

/** "writing" = the week plan and Reel scripts, "complex" = posts, replies and judgement, "simple" = short lists and scores. */
export type Tier = 'writing' | 'complex' | 'simple';

export interface CompleteOptions {
  maxTokens: number;
  tier: Tier;
  /** Ask OpenAI-compatible providers for a JSON object response. */
  json?: boolean;
}

// OpenAI's own pricing page spelled out only gpt-6.2-astra as an ID; these follow the same pattern. Each can be set
// from the environment without a code change (OPENAI_MODEL_WRITING, OPENAI_MODEL, OPENAI_MODEL_SIMPLE). A wrong ID
// fails that one call, and Claude takes over ([LLM_FALLBACK] in the logs names the error).
const OPENAI_MODELS: Record<Tier, string> = {
  writing: env.OPENAI_MODEL_WRITING ?? 'gpt-6.2-sol',
  complex: env.OPENAI_MODEL ?? 'gpt-6.1-terra',
  simple: env.OPENAI_MODEL_SIMPLE ?? 'gpt-6-luna',
};

// Claude for complete(), the backup. It always thinks a little (Sonnet 5.5 and Haiku 5.5 can't turn thinking off),
// at low effort, and its tokenizer counts about 30% more tokens than older models for the same text.
const CLAUDE_MODELS: Record<Tier, string> = { writing: 'claude-sonnet-5-5', complex: 'claude-sonnet-5-5', simple: 'claude-haiku-5-5' };
const CLAUDE_EFFORT = 'low';

// grok-4.7 is xAI's flagship; grok-4.3 is the cheaper 1M-context model.
const XAI_MODELS: Record<Tier, string> = {
  writing: env.XAI_MODEL ?? 'grok-4.7',
  complex: env.XAI_MODEL ?? 'grok-4.7',
  simple: env.XAI_MODEL_SIMPLE ?? 'grok-4.3',
};

/**
 * Callers size maxTokens for the answer alone. Models that reason first (GPT-6, Claude 5.5) spend some of the cap
 * on that, so they get twice as much, at least 4,096. It's a cap, not a spend: only tokens used are billed.
 */
export const withThinkingRoom = (maxTokens: number) => Math.max(4096, maxTokens * 2);

const claude = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
// Node's own fetch, looked up on each call (the SDK would otherwise bring node-fetch), so tests can stand in for it.
const nodeFetch = ((url: string, init?: RequestInit) => globalThis.fetch(url, init)) as unknown as Fetch;
const openai = env.OPENAI_API_KEY ? new OpenAI({ apiKey: env.OPENAI_API_KEY, fetch: nodeFetch }) : null;
const xai = env.XAI_API_KEY ? new OpenAI({ apiKey: env.XAI_API_KEY, baseURL: 'https://api.x.ai/v1', fetch: nodeFetch }) : null;

export const availableBackups: ProviderName[] = [...(openai ? ['openai' as const] : []), ...(xai ? ['xai' as const] : [])];
if (!openai) console.warn('[LLM] No OPENAI_API_KEY: OpenAI, the primary model, is skipped and Claude does the work.');

/** Thrown when every configured provider failed for the same operation. */
export class LLMChainError extends Error {
  constructor(
    public readonly operation: string,
    public readonly errors: Partial<Record<ProviderName, unknown>>,
  ) {
    super(`[LLM_CHAIN_FAILURE] All providers failed for op=${operation}: ${Object.keys(errors).join(', ')}`);
    this.name = 'LLMChainError';
  }
}

async function viaClaude(prompt: string, opts: CompleteOptions): Promise<string> {
  const model = CLAUDE_MODELS[opts.tier];
  // Server-side refusal fallback (as the Instagram calls have); Haiku has none, so it isn't asked for there.
  const fallback = model.includes('haiku') ? {} : { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const };
  const message = await claude.beta.messages.create({
    model,
    max_tokens: withThinkingRoom(opts.maxTokens),
    output_config: { effort: CLAUDE_EFFORT },
    ...fallback,
    messages: [{ role: 'user', content: prompt }],
  });
  if (message.stop_reason === 'refusal') throw new Error(`Claude declined the request (${message.stop_details?.category ?? 'unknown'})`);
  // A cut-off answer (often broken JSON) goes to the next provider rather than to the caller.
  if (message.stop_reason === 'max_tokens') throw new Error('Claude ran out of tokens before finishing');
  return message.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
}

async function viaOpenAICompatible(client: OpenAI, provider: 'openai' | 'xai', model: string, prompt: string, opts: CompleteOptions): Promise<string> {
  const response = await client.chat.completions.create({
    model,
    // OpenAI's reasoning models take max_completion_tokens (max_tokens is deprecated there) and spend part of it
    // reasoning; Grok keeps max_tokens as before.
    ...(provider === 'openai' ? { max_completion_tokens: withThinkingRoom(opts.maxTokens) } : { max_tokens: opts.maxTokens }),
    messages: [{ role: 'user', content: prompt }],
    ...(opts.json ? { response_format: { type: 'json_object' as const } } : {}),
  });
  const choice = response.choices[0];
  if (choice?.finish_reason === 'length') throw new Error(`${model} ran out of tokens before finishing`);
  const text = choice?.message.content ?? '';
  if (!text.trim()) throw new Error(`${model} returned an empty response`);
  if (provider === 'openai' && response.model) console.log(`[LLM] ${model} → served by ${response.model}`);
  return text;
}

/** One step of the chain: a provider name and how to call it. */
export interface ProviderStep<T> {
  name: ProviderName;
  run: () => Promise<T>;
}

/**
 * Runs steps in order until one succeeds. Use this directly when a provider
 * needs special handling (e.g. Claude structured outputs); otherwise use complete().
 */
export async function runChain<T>(operation: string, steps: ProviderStep<T>[]): Promise<T> {
  const errors: Partial<Record<ProviderName, unknown>> = {};
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    try {
      const result = await step.run();
      if (i > 0) console.warn(`[LLM_FALLBACK] op=${operation} served_by=${step.name}`);
      return result;
    } catch (err) {
      errors[step.name] = err;
      const reason = err instanceof Error ? err.message : String(err);
      const next = steps[i + 1]?.name;
      console.warn(`[LLM_FALLBACK] op=${operation} provider=${step.name} failed reason="${reason}"${next ? ` → trying ${next}` : ''}`);
    }
  }
  console.error(`[LLM_CHAIN_FAILURE] op=${operation}`);
  throw new LLMChainError(operation, errors);
}

/** The OpenAI-compatible providers (OpenAI, then Grok) as chain steps for a given prompt. */
export function backupSteps(prompt: string, opts: CompleteOptions): ProviderStep<string>[] {
  const steps: ProviderStep<string>[] = [];
  if (openai) steps.push({ name: 'openai', run: () => viaOpenAICompatible(openai, 'openai', OPENAI_MODELS[opts.tier], prompt, opts) });
  if (xai) steps.push({ name: 'xai', run: () => viaOpenAICompatible(xai, 'xai', XAI_MODELS[opts.tier], prompt, opts) });
  return steps;
}

/** The chain's order: OpenAI first, then Claude, then Grok. */
export function openAIFirst<T>(claudeStep: ProviderStep<T>, others: ProviderStep<T>[]): ProviderStep<T>[] {
  return [...others.filter((s) => s.name === 'openai'), claudeStep, ...others.filter((s) => s.name !== 'openai')];
}

/** Text completion through the full OpenAI → Claude → Grok chain. */
export function complete(operation: string, prompt: string, opts: CompleteOptions): Promise<string> {
  return runChain(operation, openAIFirst({ name: 'anthropic', run: () => viaClaude(prompt, opts) }, backupSteps(prompt, opts)));
}
