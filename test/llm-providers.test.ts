import assert from 'node:assert/strict';
import { test } from 'node:test';

// Both SDKs make their requests through the stand-in below, which each test points at its own fake. OpenAI gets a
// key here (the shared setup leaves it empty) so the chain is the real one: OpenAI first, then Claude. The module
// is imported only after that, since the Anthropic client keeps the fetch it finds when it's created.
let handler: typeof fetch = (async () => new Response('no handler', { status: 500 })) as typeof fetch;
const realFetch = globalThis.fetch;
globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => handler(input, init)) as typeof fetch;
process.env.OPENAI_API_KEY = 'test';
const { complete } = require('../src/services/llm-providers') as typeof import('../src/services/llm-providers');
test.after(() => {
  globalThis.fetch = realFetch;
});

// Nothing reaches the network.

type Sent = Array<{ url: string; body: Record<string, unknown>; headers: Headers }>;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Answers OpenAI's chat endpoint with `openai` (a reply or an HTTP status) and Anthropic's with `claude`. */
function fakeApis(sent: Sent, openai: { content?: string; finish_reason?: string } | number, claude: Record<string, unknown> = {}): typeof fetch {
  return (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    sent.push({ url, body: JSON.parse(String(init?.body)), headers: new Headers(init?.headers) });
    if (url.includes('api.openai.com')) {
      if (typeof openai === 'number') return json({ error: { message: 'down', type: 'server_error' } }, openai);
      const { content = '', finish_reason = 'stop' } = openai;
      return json({ id: 'c1', object: 'chat.completion', created: 0, model: 'served-model', choices: [{ index: 0, finish_reason, message: { role: 'assistant', content } }] });
    }
    return json({ id: 'msg_1', type: 'message', role: 'assistant', model: 'claude', stop_details: null, stop_reason: 'end_turn', content: [{ type: 'text', text: 'from claude' }], usage: { input_tokens: 1, output_tokens: 1 }, ...claude });
  }) as typeof fetch;
}

const toOpenAI = (sent: Sent) => sent.filter((s) => s.url.includes('api.openai.com'));
const toClaude = (sent: Sent) => sent.filter((s) => s.url.includes('anthropic.com'));

test('OpenAI answers first: Terra for posts and replies, Luna for the short jobs', async () => {
  const sent: Sent = [];
  handler = fakeApis(sent, { content: '{"ok":true}' });
  assert.equal(await complete('post', 'Write.', { maxTokens: 1024, tier: 'complex', json: true }), '{"ok":true}');
  assert.equal(await complete('queries', 'List.', { maxTokens: 512, tier: 'simple' }), '{"ok":true}');
  assert.equal(toClaude(sent).length, 0, "Claude isn't called when OpenAI answers");
  const [post, queries] = toOpenAI(sent).map((s) => s.body);
  assert.equal(post.model, 'gpt-6.1-terra');
  assert.equal(post.max_completion_tokens, 4096, 'room for reasoning, at least 4,096');
  assert.equal(post.max_tokens, undefined, 'max_tokens is deprecated for OpenAI reasoning models');
  assert.deepEqual(post.response_format, { type: 'json_object' });
  assert.equal(queries.model, 'gpt-6-luna');
  assert.equal(queries.response_format, undefined);
});

test('when OpenAI fails, Claude Sonnet 5.5 takes complex jobs, at low effort with the refusal fallback on', async () => {
  const sent: Sent = [];
  handler = fakeApis(sent, 400, { content: [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text: 'from claude' }] });
  assert.equal(await complete('post', 'Write.', { maxTokens: 3000, tier: 'complex' }), 'from claude', 'only the text, not the thinking');
  const [{ body, headers }] = toClaude(sent);
  assert.equal(body.model, 'claude-sonnet-5-5');
  assert.deepEqual(body.output_config, { effort: 'low' });
  assert.equal(body.max_tokens, 6000, 'twice the caller');
  assert.equal(body.fallbacks, 'default');
  assert.match(headers.get('anthropic-beta') ?? '', /server-side-fallback-2026-07-01/);
  assert.equal(body.thinking, undefined, "thinking isn't sent: Sonnet 5.5 rejects turning it off");
});

test('short jobs fall back to Haiku 5.5, without the refusal fallback it lacks', async () => {
  const sent: Sent = [];
  handler = fakeApis(sent, 400);
  await complete('score', 'Score.', { maxTokens: 512, tier: 'simple' });
  const [{ body, headers }] = toClaude(sent);
  assert.equal(body.model, 'claude-haiku-5-5');
  assert.deepEqual(body.output_config, { effort: 'low' });
  assert.equal(body.max_tokens, 4096);
  assert.equal(body.fallbacks, undefined);
  assert.doesNotMatch(headers.get('anthropic-beta') ?? '', /server-side-fallback/);
});

test("a cut-off OpenAI answer isn't returned: Claude writes it instead", async () => {
  const sent: Sent = [];
  handler = fakeApis(sent, { content: '{"half":', finish_reason: 'length' });
  assert.equal(await complete('cutOff', 'x', { maxTokens: 512, tier: 'complex' }), 'from claude');
});

test("a cut-off or declined Claude answer isn't returned either (with no Grok key, the chain fails)", async () => {
  const sent: Sent = [];
  handler = fakeApis(sent, 400, { stop_reason: 'max_tokens', content: [{ type: 'text', text: '{"half":' }] });
  await assert.rejects(complete('cutOff', 'x', { maxTokens: 512, tier: 'complex' }), /LLM_CHAIN_FAILURE/);
  handler = fakeApis(sent, 400, { stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'cyber', explanation: '' }, content: [] });
  await assert.rejects(complete('declined', 'x', { maxTokens: 512, tier: 'complex' }), /LLM_CHAIN_FAILURE/);
});
