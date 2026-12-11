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
