import { test } from 'node:test';
import assert from 'node:assert/strict';
import { env } from '../src/config/env';
import { chunkStarts, hear, pcmToWav, readVerbatim, timingProblem, wavSeconds } from '../src/instagram/reel';

test('a take is accepted only when it says the script and nothing else', () => {
  const script = "On a 10,000 balance, that's 1.25% at your stop.";
  assert.ok(readVerbatim(script, "On a 10000 balance, that's 1.25 percent at your stop!"));
  assert.ok(!readVerbatim(script, `Sure! ${script}`));
  assert.ok(!readVerbatim(script, "On a 10,000 balance, that's 1.5% at your stop."));
  assert.ok(!readVerbatim(script, "On a 10,000 balance, that's 1.25%."));
});

test('a moved decimal point or a changed sign is not the script', () => {
  assert.ok(!readVerbatim('Risk 1.5% per trade.', 'Risk 15% per trade.'));
  assert.ok(!readVerbatim("That's 1.25%.", "That's 12.5%."));
  assert.ok(!readVerbatim('A return of −5%.', 'A return of 5%.'));
  assert.ok(!readVerbatim('A return of -$20.', 'A return of +$20.'));
  assert.ok(!readVerbatim('Take 1 5 times.', 'Take 15 times.'));
  assert.ok(readVerbatim('A return of −5%.', 'A return of minus 5 percent.'));
  assert.ok(readVerbatim('A stop-loss at .5%, in 4-8 days.', 'A stop loss at 0.5%, in 4 8 days.'));
});

test('Realtime PCM becomes a WAV of the right length', () => {
  assert.equal(wavSeconds(pcmToWav(Buffer.alloc(48_000))), 1);
});

/** A Gemini answer that heard `words`, in the shape its docs give and the live API returned. */
const answer = (...words: Array<[string, string | undefined]>) => () =>
  Response.json({
    status: 'completed',
    steps: [{ type: 'model_output', content: [{ type: 'text', text: '', annotations: words.map(([text, start_offset]) => ({ type: 'word_info', text, start_offset })) }] }],
  });

/** Runs `hear` with a key set and the network answering from `replies`, one per request. */
async function hearing(replies: Array<() => Response>, key = 'k', seconds = 3.2) {
  const real = globalThis.fetch;
  const before = env.GEMINI_API_KEY;
  let calls = 0;
  env.GEMINI_API_KEY = key;
  globalThis.fetch = (async () => replies[calls++]()) as typeof fetch;
  try {
    return { heard: await hear(pcmToWav(Buffer.alloc(seconds * 48_000)), [0, 1, 1]), calls };
  } finally {
    globalThis.fetch = real;
    env.GEMINI_API_KEY = before;
  }
}

test('word timings come back as pieces the captions can be matched to', async () => {
  const { heard } = await hearing([answer(['Lose', '0.100s'], ['10%,', '0.500s'], ['and', '1.100s'], ['10,000', '1.300s'], ['becomes', '1.900s'], ['9,000.', '2s'])]);
  assert.deepEqual(heard!.slice(3), [
    { text: '10', start: 1.3 }, { text: '000', start: 1.3 }, { text: 'becomes', start: 1.9 }, { text: '9', start: 2 }, { text: '000', start: 2 },
  ]);
  assert.equal(chunkStarts('Lose 10%, and 10,000 becomes 9,000.', 3, heard).aligned, true);
});

test("the brand name keeps its time when it's misheard", async () => {
  const { heard } = await hearing([answer(['Worth', '0s'], ['$2.', '0.400s'], ['Zenbot', '2.000s'], ['does', '2.500s'], ['that.', '2.700s'])]);
  const { starts, missed } = chunkStarts('Worth $2. Zenlot does that.', 3.2, heard);
  assert.deepEqual(missed, []);
  assert.equal(Number(starts[1].toFixed(2)), 1.92);
});

test('a busy service is tried again; a refusal or silence is not', async () => {
  const busy = await hearing([() => new Response('', { status: 503 }), answer(['Hi', '0s'])]);
  assert.deepEqual(busy.heard, [{ text: 'hi', start: 0 }]);
  assert.deepEqual(await hearing([() => new Response('bad key', { status: 401 })]), { heard: null, calls: 1 });
  assert.deepEqual(await hearing([answer()]), { heard: null, calls: 1 });
  assert.deepEqual(await hearing([], ''), { heard: null, calls: 0 }); // no key: captions are timed by length
});

test('word times that are unreadable, out of order, bunched up or outside the recording are not used', async () => {
  const text = 'Worth $2. Zenlot does that.';
  const heard = async (...at: Array<string | undefined>) =>
    (await hearing([answer(...text.split(' ').map((w, i): [string, string | undefined] => [w, at[i]]))])).heard;
  const bad: Record<string, Array<string | undefined>> = {
    'past the end of a 3.2s take': ['0s', '0.4s', '20s', '2.5s', '2.7s'],
    backwards: ['0s', '0.4s', '2.0s', '1.0s', '2.7s'],
    'drifting backwards a little at a time': ['2.6s', '2.5s', '2.4s', '2.3s', '2.2s'],
    negative: ['-1s', '0.4s', '2.0s', '2.5s', '2.7s'],
    'all missing': [undefined, undefined, undefined, undefined, undefined],
    'one missing': ['0s', '0.4s', undefined, '2.5s', '2.7s'],
    'the first missing': [undefined, '0.4s', '2.0s', '2.5s', '2.7s'],
    'trailing junk': ['0s', '0.4s', '2garbage', '2.5s', '2.7s'],
    'no unit': ['0s', '0.4s', '2.0', '2.5s', '2.7s'],
    'all the same': ['1s', '1s', '1s', '1s', '1s'],
    'bunched within the slack': ['2.6s', '2.5s', '2.5s', '2.5s', '2.5s'],
  };
  for (const [why, at] of Object.entries(bad)) {
    const h = await heard(...at);
    assert.equal(h, null, why);
    assert.equal(timingProblem(text, 3.2, h), 'no word timings', why); // so the go-live check warns
  }
  // Rounding is smoothed out: never backwards, never past the end.
  assert.deepEqual((await heard('0s', '0.4s', '2.0s', '1.9s', '3.3s'))?.map((h) => h.start), [0, 0.4, 2, 2, 3.2]);
});

test('captions only count as following the voice when most words were heard', () => {
  const line = "Lose 10%, and 10,000 becomes 9,000. Zenlot shows it's 11.1% to get back.";
  const at = (words: string[]) => words.map((text, i) => ({ text, start: i * 0.4 }));
  const all = ['lose', '10', 'and', '10', '000', 'becomes', '9', '000', 'zenbot', 'shows', 'it', 's', '11', '1', 'to', 'get', 'back'];
  assert.equal(timingProblem(line, 7.5, at(all)), null); // a misheard brand name still counts
  // Every caption's first word is there, but little else is.
  const few = [{ text: 'and', start: 1 }, { text: 'zenlot', start: 4 }, { text: 'to', start: 6 }, { text: 'get', start: 6.5 }, { text: 'back', start: 6.9 }];
  assert.equal(chunkStarts(line, 7.5, few).aligned, true);
  assert.match(timingProblem(line, 7.5, few)!, /heard only 5 of 13 words/);
  assert.equal(timingProblem(line, 7.5, null), 'no word timings');
});
