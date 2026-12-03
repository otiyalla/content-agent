import assert from 'node:assert/strict';
import { test } from 'node:test';

// The Anthropic client keeps the fetch it finds when it's created (at import), so a stand-in goes in first and each
// test swaps what it answers. The module is imported only after that.
let handler: typeof fetch = (async () => new Response('no handler', { status: 500 })) as typeof fetch;
const realFetch = globalThis.fetch;
globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => handler(input, init)) as typeof fetch;
const { complete } = require('../src/services/llm-providers') as typeof import('../src/services/llm-providers');
globalThis.fetch = realFetch;

// The everyday Claude call: what it sends, and what it does with a cut-off answer. Nothing reaches the network.

function fakeClaude(reply: Record<string, unknown>, sent: Array<{ url: string; body: Record<string, unknown>; headers: Headers }>): typeof fetch {
  return (async (input: unknown, init?: RequestInit) => {
    sent.push({ url: String(input), body: JSON.parse(String(init?.body)), headers: new Headers(init?.headers) });
    const message = { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', stop_details: null, usage: { input_tokens: 1, output_tokens: 1 }, ...reply };
    return new Response(JSON.stringify(message), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}

async function withFetch<T>(f: typeof fetch, run: () => Promise<T>): Promise<T> {
  handler = f;
  return run();
}

test('everyday completions use Sonnet 5.5 at low effort, with room for its thinking and the fallback on', async () => {
  const sent: Array<{ url: string; body: Record<string, unknown>; headers: Headers }> = [];
  const text = await withFetch(fakeClaude({ stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text: '{"ok":true}' }] }, sent), () =>
    complete('test', 'Say ok.', { maxTokens: 512, tier: 'simple', json: true }),
  );
  assert.equal(text, '{"ok":true}', 'only the text is returned, not the thinking');
  assert.equal(sent.length, 1);
  const { body, headers } = sent[0];
  assert.equal(body.model, 'claude-sonnet-5-5');
  assert.deepEqual(body.output_config, { effort: 'low' });
  assert.equal(body.max_tokens, 4096, 'a 512-token caller gets at least 4,096 for Claude');
  assert.equal(body.fallbacks, 'default');
  assert.match(headers.get('anthropic-beta') ?? '', /server-side-fallback-2026-07-01/);
  assert.equal(body.thinking, undefined, "thinking isn't sent: Sonnet 5.5 rejects turning it off");
});

test('a larger caller gets twice its maxTokens for Claude', async () => {
  const sent: Array<{ url: string; body: Record<string, unknown>; headers: Headers }> = [];
  await withFetch(fakeClaude({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] }, sent), () => complete('test', 'x', { maxTokens: 3000, tier: 'complex' }));
  assert.equal(sent[0].body.max_tokens, 6000);
});

test("a cut-off or declined answer isn't returned (the backups get it; with none set up, the chain fails)", async () => {
  const sent: Array<{ url: string; body: Record<string, unknown>; headers: Headers }> = [];
  await assert.rejects(
    withFetch(fakeClaude({ stop_reason: 'max_tokens', content: [{ type: 'text', text: '{"half":' }] }, sent), () => complete('cutOff', 'x', { maxTokens: 512, tier: 'simple' })),
    /LLM_CHAIN_FAILURE/,
  );
  await assert.rejects(
    withFetch(fakeClaude({ stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'cyber', explanation: '' }, content: [] }, sent), () => complete('declined', 'x', { maxTokens: 512, tier: 'simple' })),
    /LLM_CHAIN_FAILURE/,
  );
});
