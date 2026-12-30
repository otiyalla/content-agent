import test from 'node:test';
import assert from 'node:assert/strict';
import { lintCopy } from '../src/content/brand-guard';

test('copy that says Zenlot blocks or locks trades is held', () => {
  for (const claim of [
    'Zenlot blocks new entries after the daily loss limit.',
    'Zenlot locks new trades until tomorrow.',
    'Zenlot prevents you from overtrading.',
    'Zenlot will block the trade.',
    'Zenlot warns or blocks trades once you hit your limit.',
    'Hit your daily limit and the app locks you out.',
    'Zenlot checks your daily limit. After that it blocks new trades.',
    'New entries are blocked in Zenlot after two losses.',
    'With Zenlot, new entries get blocked at your limit.',
    'Zenlot doesn’t place orders. The app blocks new trades.',
  ]) assert.notEqual(lintCopy(claim).length, 0, claim);
});

test('true statements about warnings, and other uses of the words, pass', () => {
  for (const ok of [
    'Zenlot warns you when a trade breaks your rules and asks you to confirm.',
    'Zenlot never blocks a trade.',
    'Zenlot warns you. It doesn’t block the trade.',
    "Zenlot doesn't lock you out; you can still log it.",
    'Zenlot warns instead of blocking.',
    'Zenlot does not block or lock trades.',
    'Trades are not blocked in Zenlot.',
    'Zenlot shows the pattern behind your mental blocks.',
    'Write the plan first. Zenlot unlocks insights after 10 evaluated trades.',
    'Lock your own daily limit before the session starts.',
  ]) assert.deepEqual(lintCopy(ok), [], ok);
});
