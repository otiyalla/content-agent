import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pcmToWav, readVerbatim, wavSeconds } from '../src/instagram/reel';

test('a take is accepted only when it says the script and nothing else', () => {
  const script = "On a 10,000 balance, that's 1.25% at your stop.";
  assert.ok(readVerbatim(script, "On a 10000 balance, that's 1.25 percent at your stop!"));
  assert.ok(!readVerbatim(script, `Sure! ${script}`));
  assert.ok(!readVerbatim(script, "On a 10,000 balance, that's 1.5% at your stop."));
  assert.ok(!readVerbatim(script, "On a 10,000 balance, that's 1.25%."));
});

test('Realtime PCM becomes a WAV of the right length', () => {
  assert.equal(wavSeconds(pcmToWav(Buffer.alloc(48_000))), 1);
});
