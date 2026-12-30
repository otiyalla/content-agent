import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareGroups, groupReachLines } from '../src/instagram/group-reach';
import { performanceSummary } from '../src/instagram/strategist';
import type { CalendarPost } from '../src/instagram/types';

const PILLARS = ['risk-math', 'process', 'product', 'psychology', 'journaling'];
/** One post per pillar a week; reach[week][pillar]. */
const weeks = (reach: number[][], o: Partial<CalendarPost> = {}): CalendarPost[] =>
  reach.flatMap((row, w) =>
    row.map((r, i) => ({
      id: `2027-W${10 + w}-${i}`, status: 'published', pillar: PILLARS[i], hookType: 'question', ctaType: 'save',
      slides: [{ layout: i === 1 ? 'list' : 'cover', title: `Post ${w}-${i}` }],
      published: { publishedAt: '2027-03-01T13:00:00.000Z' }, insightSnapshots: { '7d': { fetchedAt: 'x', reach: r } }, ...o,
    }) as unknown as CalendarPost),
  );
// The account's reach differs a lot from week to week; risk-math always has about three times the rest of its week.
const STEADY = [[30, 9, 11, 10, 8], [9, 3, 2, 3, 4], [16, 5, 6, 4, 5], [60, 18, 21, 19, 22], [12, 4, 3, 5, 4]];

test('a topic that beats the rest of its week every week is found, even with tiny reach', () => {
  const { clear } = compareGroups(weeks(STEADY));
  assert.deepEqual(clear.map((g) => [g.names, g.posts]), [[['topic risk-math'], 5]]);
  assert.ok(clear[0].score > 2 && clear[0].score < 4, String(clear[0].score));
  assert.match(groupReachLines(weeks(STEADY)).join('\n'), /- topic risk-math: reached clearly more accounts, relative-reach score \d\.\d\d \(5 posts\)/);
});

test('groups that always go together are one finding, and one that always trails is found too', () => {
  const low = STEADY.map(([, ...rest], w) => [rest[0], [2, 0, 1, 4, 0][w], ...rest.slice(1)]);
  assert.deepEqual(compareGroups(weeks(low)).clear.map((g) => g.names), [['topic process', 'format list']]);
  assert.ok(compareGroups(weeks(low)).clear[0].score < 0.5);
});

test('a group and its mirror are the same finding whichever comes first, when their share of the week varies', () => {
  // From the review of PR 45: the group owns the first post of three weeks, then the first four of three more.
  const reach = [...Array(3).fill([95, 1, 1, 1, 1]), ...Array(3).fill([5, 5, 5, 5, 14])] as number[][];
  const posts = (own: string, other: string) => weeks(reach, { slides: [{ layout: 'cover', title: 'x' }] as CalendarPost['slides'] })
    .map((p, i) => ({ ...p, pillar: (i % 5 < (i < 15 ? 1 : 4) ? own : other) as CalendarPost['pillar'] }));
  const [a] = compareGroups(posts('risk-math', 'process')).clear;
  const [b] = compareGroups(posts('process', 'risk-math').reverse()).clear;
  assert.ok(a && b, 'found from either side');
  const forRisk = (g: typeof a, risk: boolean) => ((g.names[0] === 'topic risk-math') === risk ? g.score : 1 / g.score);
  assert.ok(Math.abs(forRisk(a, true) - forRisk(b, false)) < 1e-9);
  assert.ok(forRisk(a, true) > 1.5);
});

test('posts that reached nobody still compare, and the score is labelled as smoothed', () => {
  const [g] = compareGroups(weeks(Array(6).fill([1, 0, 0, 0, 0]))).clear;
  assert.deepEqual(g.names, ['topic risk-math']);
  assert.ok(Math.abs(g.score - 2) < 1e-9); // (1 + 1) / (0 + 1), though 1 against 0 has no literal ratio
  assert.match(groupReachLines(weeks(Array(6).fill([1, 0, 0, 0, 0]))).join('\n'), /score 2\.00 .*\n.*smoothed.*not a literal multiple of accounts/);
});

test('one lucky post, a good week, or ordinary noise is no finding', () => {
  const noise = [[7, 9, 6, 8, 7], [3, 2, 4, 3, 3], [5, 6, 4, 5, 7], [9, 7, 8, 10, 6], [4, 5, 3, 4, 5]];
  const lucky = noise.map((r) => [...r]);
  lucky[2][0] = 400;
  // Risk-math posts only ran in the good weeks: the weeks were better, not the posts.
  const goodWeeks = [[50, 52, 49, 51, 50], [50, 49, 51, 50, 52], [48, 50, 51, 49, 50], [51, 50, 49, 50, 50]];
  const mixed = [...weeks(goodWeeks), ...weeks([[2, 3, 2, 3], [3, 2, 3, 2]]).map((p, i) => ({ ...p, id: `2027-W3${i < 4 ? 0 : 1}-${i}`, pillar: 'founder' as const }))];
  for (const posts of [weeks(noise), weeks(lucky), mixed]) assert.deepEqual(compareGroups(posts).clear, []);
  assert.match(groupReachLines(weeks(noise)).join('\n'), /No kind of post clearly reached more or fewer/);
});

test('groups of fewer than 4 posts, Reels and unmeasured posts are not compared', () => {
  assert.deepEqual(groupReachLines(weeks(STEADY.slice(0, 1).map((r) => r.slice(0, 3)))), []);
  assert.deepEqual(groupReachLines(weeks(STEADY, { reel: {} as CalendarPost['reel'] })), []);
  assert.deepEqual(groupReachLines(weeks(STEADY, { insightSnapshots: {} })), []);
});

test('the planner is told about a clear group while single posts are still too small to rank', () => {
  const s = performanceSummary(weeks(STEADY));
  assert.match(s, /^NOT ENOUGH DATA YET/);
  assert.match(s, /from any single post, only from the comparison of kinds of post below/);
  assert.match(s, /topic risk-math: reached clearly more/);
  // With nothing to compare, the instruction doesn't point at a comparison that isn't there.
  assert.doesNotMatch(performanceSummary(weeks([[5, 4]])), /comparison of kinds/);
});
