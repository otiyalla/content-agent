import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contentHash } from '../src/instagram/approval';
import { env } from '../src/config/env';
import { FRED_NOTICE, attachMarketData } from '../src/instagram/market-data';
import { DISCOVERY_SLOTS, REEL_SLOT, WEEKLY_SLOTS, loadCalendar } from '../src/instagram/calendar';
import { buildDiscoveryPost, discoveryProblems, discoveryPrompt, discoveryRuleIssues, loadIdeas, planDiscoveryReels, unusedIdeas, type DiscoveryIdea } from '../src/instagram/discovery';
import { postSectionHtml } from '../src/instagram/preview';
import { performanceSummary } from '../src/instagram/strategist';
import type { CalendarPost, DiscoveryReel } from '../src/instagram/types';
import { instagramService } from '../src/services/social/instagram.service';
import { sampleDiscovery } from './fixtures/discovery-sample';

// Discovery Reels: written for non-followers, published as trial Reels once the account qualifies. Nothing here calls a model,
// records a voice or reaches the network.

const MONDAY = new Date('2026-12-07T00:00:00Z'); // 2026-W50
const SUNDAY = { day: 'sun', hourUtc: 13 } as const;
const IDEAS: DiscoveryIdea[] = [
  { id: 'five-losses-account', idea: 'What happens to your account after five consecutive losses?', angle: '' },
  { id: 'lot-size-over-entry', idea: 'Why your lot size matters more than your entry.', angle: '' },
];
const post = (o: Partial<DiscoveryReel> = {}, idea: DiscoveryIdea | null = IDEAS[0]) => buildDiscoveryPost('2026-W50', MONDAY, SUNDAY, { ...sampleDiscovery(), ...o }, idea, true);
// The full checks render every slide and frame, which takes a lot of memory per call. The planning tests use the
// discovery rules alone; the full checks run on the sample once, and once to show they're wired in.
const rulesOnly = async (p: CalendarPost, others: CalendarPost[], _w: Date, opts: { market?: boolean } = {}) => discoveryRuleIssues(p, others, opts);

test('one discovery Reel a week, on Sunday, on a day of its own', () => {
  assert.deepEqual(DISCOVERY_SLOTS, [{ day: 'sun', hourUtc: 13 }]);
  const taken = new Set([...WEEKLY_SLOTS.map((s) => s.day), REEL_SLOT.day]);
  for (const s of DISCOVERY_SLOTS) assert.ok(!taken.has(s.day), `${s.day} already has a post`);
  assert.equal(new Set(DISCOVERY_SLOTS.map((s) => s.day)).size, DISCOVERY_SLOTS.length);
});

test('the ideas file: the five owner topics with three price-movement ones in between, ids unique', () => {
  const ideas = loadIdeas();
  assert.deepEqual(ideas.map((i) => i.id), [
    'three-risk-mistakes', 'how-far-a-pair-moves', 'lot-size-over-entry', 'trend-vs-range',
    'profitable-trades-not-trader', 'months-going-nowhere', 'five-losses-account', 'how-disciplined-traders-journal',
  ]);
  assert.deepEqual(ideas.filter((i) => i.market).map((i) => i.id), ['how-far-a-pair-moves', 'trend-vs-range', 'months-going-nowhere']);
  assert.equal(new Set(ideas.map((i) => i.id)).size, ideas.length);
  assert.ok(ideas.every((i) => i.angle.length > 0));
});

test('ideas are used in order; one skipped by hand or missed comes back, one the planner held does not', () => {
  const made = (ideaId: string, o: Partial<CalendarPost> = {}): CalendarPost => ({ ...post(), discovery: { graduation: 'SS_PERFORMANCE', ideaId }, ...o });
  assert.deepEqual(unusedIdeas(IDEAS, []).map((i) => i.id), ['five-losses-account', 'lot-size-over-entry']);
  assert.deepEqual(unusedIdeas(IDEAS, [made('five-losses-account', { status: 'published' })]).map((i) => i.id), ['lot-size-over-entry']);
  assert.deepEqual(unusedIdeas(IDEAS, [made('five-losses-account', { status: 'skipped' })]).map((i) => i.id), ['five-losses-account', 'lot-size-over-entry']);
  assert.deepEqual(unusedIdeas(IDEAS, [made('five-losses-account', { status: 'missed' })]).map((i) => i.id), ['five-losses-account', 'lot-size-over-entry']);
  assert.deepEqual(unusedIdeas(IDEAS, [made('five-losses-account', { status: 'skipped', held: ['maths'] })]).map((i) => i.id), ['lot-size-over-entry']);
});

test('a discovery Reel is a Sunday trial Reel that asks strangers to follow', async () => {
  const p = post();
  assert.equal(p.id, '2026-W50-sun');
  assert.equal(p.format, 'reel');
  assert.equal(p.scheduledAt, '2026-12-13T13:00:00.000Z');
  assert.deepEqual(p.discovery, { graduation: 'SS_PERFORMANCE', ideaId: 'five-losses-account' });
  assert.equal(p.reel!.from, p.id); // no carousel behind it
  assert.equal(p.ctaType, 'follow');
  assert.equal(p.series, 'Survival Maths'); // risk-math's weekly series
  assert.match(p.caption, /Follow @zenlot_app for more Survival Maths\.\n\nEducational content, not financial advice\.$/);
  assert.deepEqual(await discoveryProblems(p, [], MONDAY), []);
  // A caption without the ask or the disclaimer gets both.
  assert.match(post({ caption: 'Five losses. Count them.' }).caption, /Follow @zenlot_app for more Survival Maths\.\n\nEducational content, not financial advice\.$/);
  // The model chose the topic: no idea id.
  assert.deepEqual(post({}, null).discovery, { graduation: 'SS_PERFORMANCE' });
});

test('discovery Reels get every slide and script check', async () => {
  const bad = sampleDiscovery();
  bad.slides[1].body = bad.slides[1].body.replace('= 9,510', '= 9,610');
  bad.scenes[4].say = 'Most traders hit 7 losses in a row every month.';
  bad.slides[5].body = 'Zenlot does this maths for you.';
  const problems = (await discoveryProblems(post({ slides: bad.slides, scenes: bad.scenes }), [], MONDAY)).join('\n');
  assert.match(problems, /= 9,610" but it works out to 9510/, 'a wrong sum is caught');
  assert.match(problems, /"7".*no slide shows/);
  assert.match(problems, /names Zenlot/);
});

test('discovery Reels never sell, and keep their own shape and caption', () => {

  const named = sampleDiscovery();
  named.slides[5].body = 'Zenlot does this maths for you.';
  assert.match(discoveryRuleIssues(post({ slides: named.slides }), []).join(), /names Zenlot/);

  const noCover = sampleDiscovery();
  noCover.slides[0].layout = 'point';
  assert.match(discoveryRuleIssues(post({ slides: noCover.slides }), []).join(), /open on a cover/);

  const screen = sampleDiscovery();
  screen.slides[4] = { ...screen.slides[4], layout: 'screen', screen: 'trade-entry' };
  assert.match(discoveryRuleIssues(post({ slides: screen.slides }), []).join(), /uses screen/);

  const twin = { ...post(), id: '2026-W50-mon' };
  assert.match(discoveryRuleIssues(post(), [twin]).join(), /opens like 2026-W50-mon/);
});

test('until the account may post trial Reels, the discovery Reel is planned and published as a normal one', async () => {
  const prompts: string[] = [];
  const plan = (trial?: boolean) => planDiscoveryReels('2026-W50', MONDAY, [], [], { check: rulesOnly, ideas: IDEAS, trial, write: async (p) => (prompts.push(p), sampleDiscovery()) });
  const normal = (await plan()).posts[0];
  assert.equal(normal.status, 'scheduled');
  assert.deepEqual(normal.discovery, { ideaId: 'five-losses-account' });
  assert.match(prompts[0], /posted as a normal Reel/);
  assert.doesNotMatch(prompts[0], /trial Reel/);
  const trial = (await plan(true)).posts[0];
  assert.deepEqual(trial.discovery, { graduation: 'SS_PERFORMANCE', ideaId: 'five-losses-account' });
  assert.match(prompts[1], /as a trial Reel/);
  // The reviewer is told which it is, and switching needs a fresh preview.
  assert.match(postSectionHtml(normal, [], [], []), /publishes as a normal Reel/);
  assert.match(postSectionHtml(trial, [], [], []), /Trial Reel:/);
  assert.notEqual(contentHash(normal), contentHash(trial));
});

test('planning: uses the next idea, retries once, holds what still breaks, and never stops the week', async () => {
  const ok = await planDiscoveryReels('2026-W50', MONDAY, [], [], { check: rulesOnly, ideas: IDEAS, write: async () => sampleDiscovery() });
  assert.equal(ok.posts.length, 1);
  assert.equal(ok.posts[0].status, 'scheduled');
  assert.equal(ok.posts[0].discovery?.ideaId, 'five-losses-account');
  assert.deepEqual(ok.warnings, []);

  const prompts: string[] = [];
  const bad = { ...sampleDiscovery(), slides: sampleDiscovery().slides.slice(1) }; // no cover
  let calls = 0;
  const fixed = await planDiscoveryReels('2026-W50', MONDAY, [], [], {
    check: rulesOnly,
    ideas: IDEAS,
    write: async (p) => (prompts.push(p), ++calls === 1 ? bad : sampleDiscovery()),
  });
  assert.equal(calls, 2);
  assert.equal(fixed.posts[0].status, 'scheduled');
  assert.match(prompts[0], /What happens to your account after five consecutive losses\?/);
  assert.match(prompts[1], /open on a cover/);

  const held = await planDiscoveryReels('2026-W50', MONDAY, [], [], { check: rulesOnly, ideas: IDEAS, write: async () => bad });
  assert.equal(held.posts[0].status, 'skipped');
  assert.match(held.posts[0].held!.join(), /open on a cover/);

  const down = await planDiscoveryReels('2026-W50', MONDAY, [], [], {
    check: rulesOnly,
    ideas: IDEAS,
    write: async () => {
      throw new Error('overloaded');
    },
  });
  assert.deepEqual(down.posts, []);
  assert.match(down.warnings.join(), /No discovery Reel on sun: it could not be written \(overloaded\)/);

  // Out of ideas: the model picks, and the email says the list ran out.
  const out = await planDiscoveryReels('2026-W50', MONDAY, [], [], { check: rulesOnly, ideas: [], write: async (p) => (prompts.push(p), sampleDiscovery()) });
  assert.equal(out.posts[0].discovery?.ideaId, undefined);
  assert.match(out.warnings.join(), /ideas list has run out/);
  assert.match(prompts[prompts.length - 1], /Choose one yourself/);

  // A day that already has a post is never doubled up.
  const clash = await planDiscoveryReels('2026-W50', MONDAY, [{ ...post(), id: '2026-W50-sun' }], [], { check: rulesOnly, ideas: IDEAS, write: async () => sampleDiscovery() });
  assert.deepEqual(clash.posts, []);
  assert.match(clash.warnings.join(), /already there/);
});

test('more discovery Reels a week is one more slot, each with its own idea', async () => {
  const twice = await planDiscoveryReels('2026-W50', MONDAY, [], [], {
    check: rulesOnly,
    ideas: IDEAS,
    slots: [SUNDAY, { day: 'wed', hourUtc: 18 }],
    write: async (p) => (/Why your lot size/.test(p) ? { ...sampleDiscovery(), caption: 'A different hook for a different Reel.\n\nEducational content, not financial advice.' } : sampleDiscovery()),
  });
  assert.deepEqual(twice.posts.map((p) => [p.id, p.discovery?.ideaId, p.status]), [
    ['2026-W50-sun', 'five-losses-account', 'scheduled'],
    ['2026-W50-wed', 'lot-size-over-entry', 'scheduled'],
  ]);
});

test('a trial Reel publishes with trial_params, and still shares to the feed once it graduates', async () => {
  const real = globalThis.fetch;
  const sent: URLSearchParams[] = [];
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    sent.push(init?.body ? new URLSearchParams(String(init.body)) : url.searchParams);
    if (url.pathname.endsWith('/1/media')) return new Response(JSON.stringify({ id: 'c1' }));
    if (url.pathname.endsWith('/c1')) return new Response(JSON.stringify({ status_code: 'FINISHED' }));
    if (url.pathname.endsWith('/media_publish')) return new Response(JSON.stringify({ id: 'm1' }));
    return new Response(JSON.stringify({ permalink: 'https://www.instagram.com/reel/y/' }));
  }) as unknown as typeof fetch;
  try {
    await instagramService.publishReel('https://social.zenlot.net/d.mp4', 'caption', undefined, {}, 'SS_PERFORMANCE');
    const create = sent[0];
    assert.equal(create.get('media_type'), 'REELS');
    assert.deepEqual(JSON.parse(create.get('trial_params')!), { graduation_strategy: 'SS_PERFORMANCE' });
    assert.equal(create.get('share_to_feed'), 'true');
    assert.equal(create.get('is_ai_generated'), 'true');
    sent.length = 0;
    await instagramService.publishReel('https://social.zenlot.net/d.mp4', 'caption', undefined, {}, undefined);
    assert.equal(sent[0].get('trial_params'), null); // a normal Reel never asks for a trial
  } finally {
    globalThis.fetch = real;
  }
});

test('changing how a trial graduates needs a fresh preview', () => {
  const p = post();
  const manual = { ...p, discovery: { ...p.discovery!, graduation: 'MANUAL' as const } };
  assert.notEqual(contentHash(p), contentHash(manual));
  // Posts that aren't discovery Reels keep the fingerprint they were previewed with.
  const feed = loadCalendar('2026-W49')!.posts[0];
  assert.equal(contentHash(feed), contentHash({ ...feed, discovery: undefined }));
});

test('discovery Reels are summarised apart from the weekly Reels', () => {
  const snap = { '7d': { fetchedAt: '2026-12-21T00:00:00Z', reach: 4200, saved: 30, shares: 12, likes: 90, comments: 6, avgWatchMs: 9100 } };
  const normal = buildDiscoveryPost('2026-W50', MONDAY, SUNDAY, sampleDiscovery(), IDEAS[0]);
  const published = { mediaId: '1', publishedAt: '2026-12-13T13:07:00Z', imageUrls: [] };
  const text = performanceSummary([{ ...normal, status: 'published', insightSnapshots: snap, published }]);
  assert.match(text, /Discovery Reels \(made for non-followers/);
  assert.match(text, /- sun, "Five losses in a row\. What's \*\*left\*\*\?"|sun, "Five losses in a row\. What's left\?" — at 7 days: reach 4200/);
  assert.match(text, /, normal Reel/);
  assert.match(performanceSummary([{ ...post(), status: 'published', insightSnapshots: snap, published: { ...published, trial: 'SS_PERFORMANCE' } }]), /, trial Reel \(non-followers first\)/);
  assert.doesNotMatch(text, /the weekly carousel retold/);
});

test('a trial Reel recovered after a crash is not counted as normal or trial', () => {
  const snap = { '7d': { fetchedAt: '2026-12-21T00:00:00Z', reach: 4200 } };
  // What the publisher records when it finds the Reel already live: no `trial`, though one was planned.
  const recovered: CalendarPost = { ...post(), status: 'published', insightSnapshots: snap, published: { mediaId: '1', publishedAt: '2026-12-13T13:07:00Z', imageUrls: [], videoUrl: 'https://example.com/v.mp4' } };
  const text = performanceSummary([recovered]);
  assert.match(text, /unknown mode[^\n]*leave them out of any trial or normal comparison\):\n- sun, .*reach 4200/);
  assert.doesNotMatch(text, /, normal Reel|, trial Reel \(|Discovery Reels \(made for/);
});

test('discovery Reels keep the charts and backgrounds they ask for, like the weekly Reel', () => {
  const none = { kind: 'none' as const, risks: [], trades: 0, losses: [], bars: [], winRate: 0, reward: 0, pair: '', from: '', to: '', trend: 'none' as const };
  const streak = { ...none, kind: 'streak' as const, risks: [1, 5], trades: 5 };
  const scenes = sampleDiscovery().scenes.map((s, i) => ({ ...s, chart: i === 2 ? streak : none }));
  const p = post({ scenes, art: { hook: 'a lone desk lamp at night', rest: 'a quiet skyline at dawn' } });
  assert.deepEqual(p.reel!.scenes[2].chart, streak);
  assert.ok(p.reel!.scenes.every((s, i) => i === 2 || !('chart' in s)), 'kind "none" is not stored');
  assert.deepEqual(p.reel!.art, { hook: { prompt: 'a lone desk lamp at night' }, rest: { prompt: 'a quiet skyline at dawn' } });
  assert.equal(post().reel!.art, undefined); // none asked for: plain brand background
});

test('discovery Reels draw no market charts: their rates would never be fetched, checked or credited', () => {
  assert.match(discoveryPrompt(null, []), /Never use kind "market"/);
  assert.doesNotMatch(discoveryPrompt(null, []), /"market": real daily exchange rates/);
  const none = { kind: 'none' as const, risks: [], trades: 0, losses: [], bars: [], winRate: 0, reward: 0, pair: '', from: '', to: '', trend: 'none' as const };
  const market = { ...none, kind: 'market' as const, pair: 'EUR/USD', from: '2025-01-06', to: '2025-03-28', trend: 'down' as const };
  const scenes = sampleDiscovery().scenes.map((s, i) => ({ ...s, chart: i === 2 ? market : none }));
  assert.ok(discoveryRuleIssues(post({ scenes }), []).some((p) => /no market charts/.test(p)));
  assert.ok(!discoveryRuleIssues(post(), []).some((p) => /market/.test(p)));
});

const NONE = { kind: 'none' as const, risks: [], trades: 0, losses: [], bars: [], winRate: 0, reward: 0, pair: '', from: '', to: '', trend: 'none' as const };
const EURUSD = { ...NONE, kind: 'market' as const, pair: 'EUR/USD', from: '2025-01-06', to: '2025-03-28', trend: 'up' as const };
const PAIR_IDEA: DiscoveryIdea = { id: 'how-far-a-pair-moves', idea: 'How far can a currency pair really move in a week?', angle: '', market: true };
const withMarket = (): DiscoveryReel => ({ ...sampleDiscovery(), scenes: sampleDiscovery().scenes.map((s, i) => ({ ...s, chart: i === 2 ? EURUSD : NONE })) });

test('a price-movement idea may draw market charts; the others may not', () => {
  assert.match(discoveryPrompt(PAIR_IDEA, [], { market: true }), /"market": real daily exchange rates/);
  assert.match(discoveryPrompt(PAIR_IDEA, [], { market: true }), /Show it with real market charts/);
  assert.match(discoveryPrompt(IDEAS[0], [], { market: false }), /Never use kind "market"/);
  // No FRED key in tests, so even a market idea gets no market charts by default.
  assert.match(discoveryPrompt(PAIR_IDEA, []), /Never use kind "market"/);
  const p = post({ scenes: withMarket().scenes }, PAIR_IDEA);
  assert.deepEqual(discoveryRuleIssues(p, [], { market: true }).filter((i) => /market/.test(i)), []);
  assert.ok(discoveryRuleIssues(p, []).some((i) => /no market charts/.test(i)));
});

test("planning a price-movement Reel: its rates are fetched and credited, and without a key it's planned without them", async () => {
  // Without a key: planned as usual, no fetch, and the email says it has no market chart.
  let fetches = 0;
  const attach = async (scenes: Parameters<typeof attachMarketData>[0]) => {
    fetches++;
    for (const s of scenes) if (s.chart?.kind === 'market') s.chart.data = { series: 'DEXUSEU', from: s.chart.from!, to: s.chart.to!, dates: ['2025-01-06', '2025-03-28'], values: [1.03, 1.08], accessed: '2026-12-01' };
    return [] as string[];
  };
  const plain = await planDiscoveryReels('2026-W50', MONDAY, [], [], { check: rulesOnly, attach, ideas: [PAIR_IDEA], write: async () => sampleDiscovery() });
  assert.equal(fetches, 0);
  assert.equal(plain.posts[0].status, 'scheduled', plain.posts[0].held?.join());
  assert.ok(plain.warnings.some((w) => /no FRED_API_KEY, so it has no market chart/.test(w)));

  const was = env.FRED_API_KEY;
  (env as { FRED_API_KEY?: string }).FRED_API_KEY = 'k';
  try {
    let asked = '';
    const planned = await planDiscoveryReels('2026-W50', MONDAY, [], [], { check: rulesOnly, attach, ideas: [PAIR_IDEA], write: async (prompt) => ((asked = prompt), withMarket()) });
    assert.match(asked, /"market": real daily exchange rates/);
    assert.equal(fetches, 1);
    const p = planned.posts[0];
    assert.equal(p.status, 'scheduled', p.held?.join());
    assert.deepEqual(p.reel!.scenes[2].chart?.data?.values, [1.03, 1.08]);
    assert.ok(p.caption.endsWith(FRED_NOTICE), 'the caption credits FRED');
    assert.deepEqual(planned.warnings, []);

    // A non-market idea that draws one anyway is sent back, even with a key, and never fetched.
    fetches = 0;
    const other = await planDiscoveryReels('2026-W50', MONDAY, [], [], { check: rulesOnly, attach, ideas: IDEAS, write: async () => withMarket() });
    assert.equal(fetches, 0);
    assert.equal(other.posts[0].status, 'skipped');
    assert.ok(other.posts[0].held!.some((h) => /no market charts/.test(h)));
  } finally {
    (env as { FRED_API_KEY?: string }).FRED_API_KEY = was;
  }
});
