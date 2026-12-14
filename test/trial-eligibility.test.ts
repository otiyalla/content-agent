import assert from 'node:assert/strict';
import test from 'node:test';
import { canScheduleTrialReel } from '../src/instagram/trial-eligibility';

test('Trial Reels pause below 200 followers and allow the 200 boundary', () => {
  for (const count of [0, 17, 199]) assert.equal(canScheduleTrialReel(count), false);
  for (const count of [200, 201]) assert.equal(canScheduleTrialReel(count), true);
});

test('Trial Reels fail closed when the current follower count is unavailable or invalid', () => {
  for (const count of [undefined, null, NaN, Infinity, 200.5]) assert.equal(canScheduleTrialReel(count), false);
});
