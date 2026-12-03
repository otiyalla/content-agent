import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'fs';
import { env } from '../src/config/env';
import { loadCalendar } from '../src/instagram/calendar';
import { FRED_NOTICE, attachMarketData, copyrightTag, fetchSeries, parseObservations, withMarketCredit, type MarketSeries } from '../src/instagram/market-data';
import { calendarJson } from '../src/instagram/calendar';
import { reelIssues } from '../src/instagram/qa';
import { chartFor, reelFingerprint, reelLayoutIssues } from '../src/instagram/reel';
import { chartInputIssues, chartView, marketSummary, marketTrendIssue, sceneChart } from '../src/instagram/reel-chart';
import { buildReelPost, creditMarketData, planReel, scriptPrompt } from '../src/instagram/reel-script';
import type { CalendarPost, ReelChart, ReelScene, ReelScript } from '../src/instagram/types';

// Market charts: real daily exchange rates (Federal Reserve H.10 via FRED) drawn under a Reel scene.

const MONDAY = new Date('2026-11-23T00:00:00Z');
const source = (): CalendarPost => ({ ...structuredClone(loadCalendar('2026-W48')!.posts.find((p) => p.id === '2026-W48-mon')!), status: 'scheduled' });
const none = { risks: [], trades: 0, losses: [], bars: [], winRate: 0, reward: 0, pair: '', from: '', to: '', trend: 'none' as const };

/** Weekdays from a start day, with rates that run from `a` to `b` in a straight line, plus one 2% drop on day 10. */
function rates(from: string, n: number, a: number, b: number): MarketSeries & { last: string } {
  const dates: string[] = [];
  const values: number[] = [];
  const d = new Date(`${from}T00:00:00Z`);
  while (dates.length < n) {
    if (d.getUTCDay() % 6 !== 0) dates.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  for (let k = 0; k < n; k++) values.push(Number((a + ((b - a) * k) / (n - 1) - (k === 10 ? 0.02 * a : 0)).toFixed(4)));
  return { series: 'DEXUSEU', from, to: dates[n - 1], dates, values, last: dates[n - 1] };
}

const fall = rates('2022-01-03', 60, 1.137, 1.0666);

const PUBLIC = 'public domain: citation requested';
/** A stand-in for the FRED API: a series' tags (its copyright tag in the "cc" group), then its rates. `asked` logs each URL. */
function fakeFred(series: { dates: string[]; values: number[] } = fall, tag = PUBLIC, asked: string[] = []): typeof fetch {
  return (async (url: string) => {
    asked.push(url);
    if (new URL(url).pathname.endsWith('/tags')) return new Response(JSON.stringify({ tags: [{ name: 'daily', group_id: 'freq' }, { name: tag, group_id: 'cc' }] }));
    return new Response(JSON.stringify({ observations: series.dates.map((date, i) => ({ date, value: String(series.values[i]) })) }));
  }) as typeof fetch;
}
const rateCalls = (asked: string[]) => asked.filter((u) => u.includes('/observations')).length;
const quick = { waits: [0, 0, 0], gap: 0 };
const marketChart = (o: Partial<ReelChart> = {}): ReelChart => ({
  kind: 'market',
  ...none,
  pair: 'EUR/USD',
  from: fall.from,
  to: fall.last,
  trend: 'down',
  data: { series: fall.series, from: fall.from, to: fall.last, dates: fall.dates, values: fall.values },
  ...o,
});

test('FRED observations become dates and rates; days with no rate (".") are left out', () => {
  const got = parseObservations({ observations: [
    { date: '2022-01-03', value: '1.1300' },
    { date: '2022-01-17', value: '.' },
    { date: 'bad', value: '1.2' },
    { date: '2022-01-18', value: '1.1334' },
  ] });
  assert.deepEqual(got, { dates: ['2022-01-03', '2022-01-18'], values: [1.13, 1.1334] });
  assert.throws(() => parseObservations({}), /without observations/);
});

test('fetchSeries checks the copyright tag, then asks for the series and period as JSON, never putting the key in an error', async () => {
  const asked: string[] = [];
  const got = await fetchSeries('DEXUSEU', '2022-01-03', '2022-03-25', 'secretkey', fakeFred({ dates: ['2022-01-03'], values: [1.137] }, PUBLIC, asked), { ...quick, today: new Date('2026-11-30T12:00:00Z') });
  const [tags, obs] = asked.map((u) => new URL(u));
  assert.equal(tags.origin + tags.pathname, 'https://api.stlouisfed.org/fred/series/tags');
  assert.deepEqual(Object.fromEntries(tags.searchParams), { series_id: 'DEXUSEU', file_type: 'json', api_key: 'secretkey' });
  assert.equal(obs.origin + obs.pathname, 'https://api.stlouisfed.org/fred/series/observations');
  assert.deepEqual(Object.fromEntries(obs.searchParams), { series_id: 'DEXUSEU', observation_start: '2022-01-03', observation_end: '2022-03-25', file_type: 'json', api_key: 'secretkey' });
  assert.deepEqual(got, { series: 'DEXUSEU', from: '2022-01-03', to: '2022-03-25', dates: ['2022-01-03'], values: [1.137], accessed: '2026-11-30' });
  const refused = (async () => new Response(JSON.stringify({ error_message: 'Bad Request.  The value for variable api_key is not registered.' }), { status: 400 })) as typeof fetch;
  await assert.rejects(fetchSeries('DEXUSEU', '2022-01-03', '2022-03-25', 'secretkey', refused, quick), (err: Error) => /FRED failed \(400\)/.test(err.message) && !err.message.includes('secretkey'));
});

test('a series FRED no longer tags "Public Domain: Citation Requested" is never fetched', async () => {
  const asked: string[] = [];
  await assert.rejects(fetchSeries('DEXUSEU', '2022-01-03', '2022-03-25', 'k', fakeFred(fall, 'copyrighted: citation required', asked), quick), /tags DEXUSEU "copyrighted: citation required", not "Public Domain: Citation Requested"/);
  assert.equal(rateCalls(asked), 0);
  assert.equal(copyrightTag({ tags: [{ name: 'Public Domain: Citation Requested', group_id: 'cc' }] }), PUBLIC);
  assert.equal(copyrightTag({ tags: [{ name: 'nsa', group_id: 'seas' }] }), undefined);
});

test('attachMarketData fetches a market chart once, again when its period changes, and says why it has none', async () => {
  const asked: string[] = [];
  const fetchFn = fakeFred(fall, PUBLIC, asked);
  const scenes: Array<{ chart: Partial<ReelChart> }> = [{ chart: { kind: 'streak' } }, { chart: marketChart({ data: undefined }) }];
  assert.deepEqual(await attachMarketData(scenes, { key: 'k', fetchFn, ...quick }), []);
  assert.equal(rateCalls(asked), 1);
  assert.deepEqual(scenes[1].chart.data?.values, fall.values);
  await attachMarketData(scenes, { key: 'k', fetchFn, ...quick });
  assert.equal(rateCalls(asked), 1, 'rates already in memory are reused within a run');
  (scenes[1].chart as ReelChart).from = '2022-01-10';
  await attachMarketData(scenes, { key: 'k', fetchFn, ...quick });
  assert.equal(rateCalls(asked), 2, 'an edited period is fetched again');

  const noKey = [{ chart: marketChart({ data: undefined }) }];
  assert.match((await attachMarketData(noKey, { key: '' })).join(), /no FRED_API_KEY/);
  const down = [{ chart: marketChart({ data: undefined }) }];
  const failing = (async () => { throw new Error('network down'); }) as typeof fetch;
  assert.match((await attachMarketData(down, { key: 'k', fetchFn: failing, ...quick })).join(), /scene 1's market chart has no data: FRED unreachable: network down/);
  assert.equal(down[0].chart.data, undefined);
});

test('a market chart draws the rates against where they started, with figures from the data and its source', () => {
  const view = chartView(marketChart(), { has: () => false, about: () => false });
  assert.equal(view?.kind, 'lines');
  if (view?.kind !== 'lines') return;
  assert.equal(view.lines.length, 1);
  assert.equal(view.lines[0].values[0], 1);
  assert.ok(Math.abs(view.lines[0].values[59] - 1.0666 / 1.137) < 1e-12);
  assert.equal(view.lines[0].label, 'EUR/USD, from 1.1370 to 1.0666');
  assert.equal(view.lines[0].end, '−6.2%');
  assert.equal(view.axis, `3 Jan 2022 to ${Number(fall.last.slice(8))} Mar 2022, biggest day −2.1%`);
  assert.equal(view.source, 'Source: Federal Reserve (H.10) via FRED');
  assert.deepEqual(view.missing, [], "a market chart's figures needn't be on the slides");
  // Low, high and the first and last day too: a corrected script is given them (and the low here is the end).
  assert.deepEqual(view.figures, ['1.1370', '1.0666', '6.2', '2.1', '2022', '1.0666', '1.1370', '3', String(Number(fall.last.slice(8)))]);
  assert.equal(chartView(marketChart({ data: undefined }), { has: () => true, about: () => true }), null, 'no rates, nothing drawn');
  assert.equal(chartView(marketChart({ from: '2022-01-04' }), { has: () => true, about: () => true }), null, 'rates for another period are never drawn');
});

test("a market chart's inputs: a known pair, a past period of 2 weeks to 5 years, a trend, and rates that cover it", () => {
  const now = Date.parse('2026-11-30T00:00:00Z');
  assert.deepEqual(chartInputIssues(marketChart(), { now }), []);
  const issues = (o: Partial<ReelChart>) => chartInputIssues(marketChart(o), { now }).join(' | ');
  assert.match(issues({ pair: 'EUR/GBP' }), /one of these pairs: EUR\/USD, GBP\/USD/);
  assert.match(issues({ from: '2022-1-3' }), /YYYY-MM-DD/);
  assert.match(issues({ from: '2022-02-30' }), /YYYY-MM-DD/);
  assert.match(issues({ from: '1998-06-01', to: '1999-03-01' }), /can't start before 1999-01-04/);
  assert.match(issues({ from: '2026-11-20', to: '2026-12-20' }), /can't be in the future/);
  assert.match(issues({ to: '2022-01-10' }), /2 weeks to 5 years/);
  assert.match(issues({ from: '2015-01-02', to: '2022-01-03' }), /2 weeks to 5 years/);
  assert.match(issues({ trend: 'none' }), /needs a trend/);
  assert.match(issues({ data: undefined }), /no rates for its pair and period yet/);
  const short = { ...fall, dates: fall.dates.slice(0, 3), values: fall.values.slice(0, 3) };
  assert.match(issues({ data: short }), /only 3 rates/);
  // FRED runs behind: rates that stop weeks before the period ends don't cover it.
  const behind = { ...fall, to: '2022-06-30', dates: fall.dates, values: fall.values };
  assert.match(issues({ to: '2022-06-30', data: behind }), /only has EUR\/USD rates from 2022-01-03 to 2022-03-25; pick a period inside that/);
});

test('what the voice says the pair did is checked against the rates', () => {
  assert.equal(marketTrendIssue(marketChart({ trend: 'down' })), null);
  assert.match(marketTrendIssue(marketChart({ trend: 'up' }))!, /EUR\/USD fell from 1.1370 on 3 Jan 2022 to 1.0666 on .* \(−6.2%, low .*, high 1.1370\), so it didn't go "up"/);
  assert.match(marketTrendIssue(marketChart({ trend: 'range' }))!, /didn't go "range"/);
  // Back and forth: up 5%, back down to 0.4% above the start, is a range, and neither up nor down.
  const swing = rates('2023-03-01', 40, 1.05, 1.1025);
  const back = { ...swing, dates: swing.dates, values: [...swing.values.slice(0, 20), ...swing.values.slice(0, 20).reverse().map((v) => Number((v * 1.004).toFixed(4)))] };
  const ranged = marketChart({ from: swing.from, to: swing.last, data: { ...back, to: swing.last } });
  assert.equal(marketTrendIssue({ ...ranged, trend: 'range' }), null);
  assert.match(marketTrendIssue({ ...ranged, trend: 'up' })!, /didn't go "up"/);
  assert.ok(Math.abs(marketSummary('EUR/USD', back).change) < 1);
});

const scenes = (chart: ReelChart, say = 'EUR/USD fell from 1.1370 to 1.0666 in 2022, 6.2% in under three months.'): ReelScene[] => [
  { slide: 0, say: 'A 50% loss needs a 100% gain to recover. Here is why.', cards: [] },
  { slide: 1, say: "Lose 10%, and 10,000 becomes 9,000. That's 11.1% to get back.", cards: [] },
  { slide: 4, say, cards: [], chart },
  { slide: 5, say: 'Save this before your next drawdown. Educational, not financial advice.', cards: [] },
];
const script = (s: ReelScene[]): ReelScript => ({
  scenes: s,
  caption: 'Markets trend for longer than it feels.\n\nSave this for the next red week.\n\nEducational content, not financial advice.',
  hashtags: ['forextrading', 'eurusd'],
});

test("the voice may say a market chart's figures, and only those beyond the slides'", () => {
  const post = buildReelPost('2026-W48', MONDAY, source(), script(scenes(marketChart())));
  assert.deepEqual(reelIssues(post).filter((i) => /scene 3/.test(i)), []);
  const made = buildReelPost('2026-W48', MONDAY, source(), script(scenes(marketChart(), 'EUR/USD fell 7.5% in 2022.')));
  assert.match(reelIssues(made).join(), /scene 3 says "7.5", which no slide shows; a Reel only retells the slides' numbers \(and a market chart's\)/);
  // Without its rates, the chart's figures aren't the voice's to say.
  const bare = buildReelPost('2026-W48', MONDAY, source(), script(scenes(marketChart({ data: undefined }))));
  assert.match(reelIssues(bare).join(), /no rates for its pair and period yet/);
  assert.match(reelIssues(bare).join(), /scene 3 says "1.1370"/);
});

test("a Reel with a market chart cites each series as FRED asks, with the day it was fetched, and FRED's notice", () => {
  const post = buildReelPost('2026-W48', MONDAY, source(), script(scenes(marketChart({ data: { ...marketChart().data!, accessed: '2026-11-30' } }))));
  creditMarketData(post);
  assert.ok(post.caption.endsWith(
    'Data: Board of Governors of the Federal Reserve System (US), U.S. Dollars to Euro Spot Exchange Rate [DEXUSEU], retrieved from FRED, ' +
      `Federal Reserve Bank of St. Louis; https://fred.stlouisfed.org/series/DEXUSEU, November 30, 2026.\n${FRED_NOTICE}`,
  ), post.caption);
  assert.match(post.caption, /not financial advice\.\n\nData: /);
  // Written again on a later run, it replaces the old credit rather than adding a second.
  post.reel!.scenes[2].chart!.data!.accessed = '2026-12-04';
  creditMarketData(post);
  assert.equal(post.caption.split('Data: ').length, 2);
  assert.match(post.caption, /December 4, 2026\./);
  const plain = buildReelPost('2026-W48', MONDAY, source(), script(scenes({ ...marketChart(), kind: 'none' })));
  creditMarketData(plain);
  assert.ok(!plain.caption.includes('FRED'));
  assert.equal(withMarketCredit('Hook.\n\nData: old credit', []), 'Hook.');
});

test("a market chart's rates are never saved with the calendar (FRED's terms), only kept in memory", () => {
  const post = buildReelPost('2026-W48', MONDAY, source(), script(scenes(marketChart())));
  const saved = JSON.parse(calendarJson({ week: '2026-W48', theme: 't', generatedAt: '', posts: [post] } as never));
  const chart = saved.posts[0].reel.scenes[2].chart;
  assert.equal(chart.kind, 'market');
  assert.equal(chart.pair, 'EUR/USD');
  assert.equal(chart.data, undefined);
  assert.ok(!calendarJson({ week: 'w', theme: 't', generatedAt: '', posts: [post] } as never).includes(String(fall.values[30])), 'no rate is written');
  assert.ok(post.reel!.scenes[2].chart!.data, 'the post in memory keeps them for this run');
});

test('market charts are offered to the script only with a FRED key, for past periods', () => {
  const today = new Date('2026-11-30T00:00:00Z');
  assert.doesNotMatch(scriptPrompt(source(), { market: false, today }), /"market": real daily/);
  const prompt = scriptPrompt(source(), { market: true, today });
  assert.match(prompt, /"market": real daily exchange rates/);
  assert.match(prompt, /ending by 2026-11-20/);
  assert.match(prompt, /never a forecast/);
});

test('a market chart fits the Reel frame and draws, and its rates are part of the fingerprint', async () => {
  const post = buildReelPost('2026-W48', MONDAY, source(), script(scenes(marketChart())));
  assert.deepEqual(await reelLayoutIssues(post), []);
  assert.equal(chartFor(post, post.reel!.scenes[2])?.kind, 'lines');
  const before = await reelFingerprint(post);
  post.reel!.scenes[2].chart!.data!.values[30] += 0.001;
  assert.notEqual(await reelFingerprint(post), before);
});

test('planning: a market chart with no data is sent back, and the retry gets the real rates when there are some', async () => {
  const week = [source()];
  // No key: the chart can't be drawn, so the script is asked again and drops it.
  let asked = '';
  let calls = 0;
  const plain = scenes({ ...marketChart(), kind: 'none', data: undefined }, 'Ten losses in a row at 1% risk cost about 9.6%.');
  const planned = await planReel('2026-W48', MONDAY, week, async (prompt) => {
    asked = prompt;
    return ++calls === 1 ? script(scenes(marketChart({ data: undefined }), 'Watch EUR/USD slide through 2022.')) : script(plain);
  });
  assert.equal(calls, 2);
  assert.match(asked, /no FRED_API_KEY, so use another chart kind/);
  assert.equal(planned.post?.status, 'scheduled', planned.post?.held?.join());

  // With a key: the rates are fetched, and a script that got the trend wrong is told what really happened.
  const was = { key: env.FRED_API_KEY, fetch: globalThis.fetch };
  (env as { FRED_API_KEY?: string }).FRED_API_KEY = 'k';
  globalThis.fetch = fakeFred();
  try {
    calls = 0;
    const fixed = await planReel('2026-W48', MONDAY, week, async (prompt) => {
      asked = prompt;
      return ++calls === 1 ? script(scenes(marketChart({ data: undefined, trend: 'up' }), 'Watch EUR/USD climb in early 2022.')) : script(scenes(marketChart({ data: undefined })));
    });
    assert.equal(calls, 2);
    assert.match(asked, /didn't go "up"/);
    assert.match(asked, /# The market charts' real rates\n- scene 3: EUR\/USD went from 1.1370 on 3 Jan 2022/);
    assert.doesNotMatch(asked.split('# Your previous script')[1], /"values"/, "the retry shows the script as written, not the stored rates");
    assert.equal(fixed.post?.status, 'scheduled', fixed.post?.held?.join());
    assert.deepEqual(fixed.post?.reel?.scenes[2].chart?.data?.values, fall.values);
    assert.ok(fixed.post?.caption.endsWith(FRED_NOTICE));
    assert.match(fixed.post!.caption, /\[DEXUSEU\], retrieved from FRED, Federal Reserve Bank of St\. Louis; https:\/\/fred\.stlouisfed\.org\/series\/DEXUSEU, /);
  } finally {
    (env as { FRED_API_KEY?: string }).FRED_API_KEY = was.key;
    globalThis.fetch = was.fetch;
  }
});

test('the market rules load without the app config (QA reads them)', () => {
  assert.doesNotMatch(fs.readFileSync('src/instagram/market-rules.ts', 'utf8'), /^import /m);
});

// ---- Review findings: each test below failed before its fix. ----

test('what the voice says about the pair must match the rates, not only the trend field', () => {
  const issues = (say: string, o: Partial<ReelChart> = {}) =>
    reelIssues(buildReelPost('2026-W48', MONDAY, source(), script(scenes(marketChart(o), say)))).filter((i) => /scene 3/.test(i)).join(' | ');
  assert.match(issues('EUR/USD climbed all through early 2022.'), /scene 3 says EUR\/USD rose, but it fell from 1.1370 on 3 Jan 2022 to 1.0666/);
  assert.match(issues('EUR/USD went sideways in early 2022.'), /scene 3 says EUR\/USD went nowhere, but it fell/);
  assert.equal(issues('EUR/USD slid all through early 2022.'), '');
  // A swing told as a swing, and a loss that isn't the pair's, are fine.
  assert.equal(issues('EUR/USD rallied, then dropped hard in early 2022.'), '');
  assert.equal(issues('Traders who fought EUR/USD in early 2022 lost.'), '');
});

test("the voice may say a market chart's figure written another way (1.137 for 1.1370, 12% for 12.0%)", () => {
  const ten = rates('2022-01-03', 60, 1.137, 1.0006); // −12.0%
  const chart = marketChart({ to: ten.last, data: { series: ten.series, from: ten.from, to: ten.last, dates: ten.dates, values: ten.values } });
  assert.equal(chartView(chart, { has: () => false, about: () => false })?.kind === 'lines' && (chartView(chart, { has: () => false, about: () => false }) as { lines: { end: string }[] }).lines[0].end, '−12.0%');
  const post = buildReelPost('2026-W48', MONDAY, source(), script(scenes(chart, 'EUR/USD fell 12% from 1.137 to 1.0006 in 2022.')));
  assert.deepEqual(reelIssues(post).filter((i) => /scene 3/.test(i)), []);
});

test('rates for an edited market chart are fetched again before the publisher and the preview check it', async () => {
  const post = buildReelPost('2026-W48', MONDAY, source(), script(scenes(marketChart())));
  post.reel!.scenes[2].chart!.from = '2022-01-10';
  const asked: string[] = [];
  const { refreshMarketData } = await import('../src/instagram/market-data');
  const got = await refreshMarketData(post, { key: 'k', fetchFn: fakeFred(fall, PUBLIC, asked), ...quick });
  assert.equal(rateCalls(asked), 1);
  assert.equal(got.fetched, 1);
  assert.equal(post.reel!.scenes[2].chart!.data?.from, '2022-01-10');
  // Both re-check hand-edited calendars, so both must fetch first: before the fingerprint and QA.
  const publisher = fs.readFileSync('src/workflows/instagram-publisher.ts', 'utf8');
  assert.ok(publisher.indexOf('refreshMarketData(post') > 0 && publisher.indexOf('refreshMarketData(post') < publisher.indexOf('fingerprint = await renderHash(post)'));
  const preview = fs.readFileSync('src/instagram/preview.ts', 'utf8');
  assert.ok(preview.indexOf('refreshMarketData(post') > 0 && preview.indexOf('refreshMarketData(post') < preview.indexOf('await qaPost(post)'));
});

test('without a FRED key the script is told not to use market charts (the schema still lists the kind)', () => {
  assert.match(scriptPrompt(source(), { market: false, today: new Date('2026-11-30T00:00:00Z') }), /Never use kind "market"/);
});

test('up and down need a move that stands out from the swings, and the biggest day skips holiday gaps', () => {
  // Up 1.2% net after a 30% round trip: not a trend.
  const swing = rates('2019-01-02', 40, 100, 130);
  const values = [...swing.values.slice(0, 20), ...swing.values.slice(0, 20).reverse().map((v) => Number((v * 1.012).toFixed(2)))];
  const data = { series: 'DEXJPUS', from: swing.from, to: swing.last, dates: swing.dates, values };
  assert.match(marketTrendIssue(marketChart({ pair: 'USD/JPY', from: swing.from, to: swing.last, trend: 'up', data }))!, /didn't go "up"/);
  // A 3% jump across a 4-day holiday gap isn't one day's move.
  const gap = { series: 'DEXUSEU', from: '2022-12-19', to: '2022-12-30', dates: ['2022-12-19', '2022-12-20', '2022-12-21', '2022-12-22', '2022-12-27', '2022-12-28', '2022-12-29', '2022-12-30'], values: [1, 1.001, 1.002, 1.003, 1.033, 1.034, 1.035, 1.036] };
  assert.equal(marketSummary('EUR/USD', gap).biggest, '+0.1%');
});

test('a brief FRED outage is retried before the chart is given up', async () => {
  let calls = 0;
  const flaky = (async (url: string) => {
    calls++;
    if (calls === 1) return new Response('busy', { status: 503 });
    if (calls === 2) throw new TypeError('fetch failed');
    return fakeFred({ dates: ['2022-01-03'], values: [1.137] })(url);
  }) as typeof fetch;
  const got = await fetchSeries('DEXUSEU', '2022-01-03', '2022-03-25', 'k', flaky, quick);
  assert.equal(calls, 4, 'the tags after two retries, then the rates');
  assert.deepEqual(got.values, [1.137]);
  calls = 0;
  const bad = (async () => { calls++; return new Response(JSON.stringify({ error_message: 'bad series' }), { status: 400 }); }) as typeof fetch;
  await assert.rejects(fetchSeries('DEXUSEU', '2022-01-03', '2022-03-25', 'k', bad, quick), /400/);
  assert.equal(calls, 1, 'a bad request is not retried');
});

// ---- Second review: each test below failed before its fix. ----

/** EUR/USD through 2022 in shape: up to 1.1464, down to 0.9616, back to end 5% down (a 16% swing, a real 5% fall). */
function volatileYear(): MarketSeries & { last: string } {
  const up = rates('2022-01-03', 20, 1.129, 1.1464);
  const down = rates('2022-02-01', 160, 1.1464, 0.9616);
  const back = rates('2022-09-26', 70, 0.9616, 1.0726);
  return { series: 'DEXUSEU', from: up.from, to: back.last, dates: [...up.dates, ...down.dates, ...back.dates], values: [...up.values, ...down.values, ...back.values], last: back.last };
}

test('a real net fall through a volatile year can be called a fall, by the trend and by the voice', () => {
  const y = volatileYear();
  const chart = marketChart({ from: y.from, to: y.last, trend: 'down', data: { series: y.series, from: y.from, to: y.last, dates: y.dates, values: y.values } });
  assert.equal(marketTrendIssue(chart), null);
  const post = buildReelPost('2026-W48', MONDAY, source(), script(scenes(chart, 'EUR/USD fell through 2022.')));
  assert.deepEqual(reelIssues(post).filter((i) => /scene 3/.test(i)), []);
});

test('what any scene, or the caption, says about a charted pair is checked against its rates', () => {
  const s = scenes(marketChart(), 'Look at how this year went.');
  s[3] = { ...s[3], say: 'EUR/USD climbed all year. Save this. Educational, not financial advice.' };
  const post = buildReelPost('2026-W48', MONDAY, source(), script(s));
  assert.match(reelIssues(post).join(' | '), /scene 4 says EUR\/USD rose, but it fell/);
  const captioned = buildReelPost('2026-W48', MONDAY, source(), { ...script(scenes(marketChart())), caption: 'EUR/USD rallied hard in early 2022.\n\nEducational content, not financial advice.' });
  assert.match(reelIssues(captioned).join(' | '), /caption says EUR\/USD rose, but it fell/);
});

test("negations and 'lower high' / 'higher low' aren't read as the pair's direction", () => {
  const issues = (say: string) => reelIssues(buildReelPost('2026-W48', MONDAY, source(), script(scenes(marketChart(), say)))).filter((i) => /scene 3/.test(i));
  assert.deepEqual(issues("EUR/USD didn't rise once in early 2022."), []);
  assert.deepEqual(issues('EUR/USD made a higher low, then broke down in 2022.'), []);
  assert.deepEqual(issues('EUR/USD ended lower in 2022.'), []);
});

test('ig:repreview and the go-live check fetch rates for an edited market chart before fingerprinting or checking it', () => {
  const repreview = fs.readFileSync('src/workflows/instagram-repreview.ts', 'utf8');
  assert.ok(repreview.indexOf('refreshMarketData(post') > 0 && repreview.indexOf('refreshMarketData(post') < repreview.indexOf('await renderHash(post)'));
  const golive = fs.readFileSync('src/workflows/golive-check.ts', 'utf8');
  assert.ok(golive.indexOf('refreshMarketData(') > 0 && golive.indexOf('refreshMarketData(') < golive.indexOf('await qaPost('));
});

test('a market chart fetched again on a later day keeps the Reel previewed (the fetch date is not content)', async () => {
  const { contentHash } = await import('../src/instagram/approval');
  const post = buildReelPost('2026-W48', MONDAY, source(), script(scenes(marketChart({ data: { ...marketChart().data!, accessed: '2026-11-30' } }))));
  const [render, text] = [await reelFingerprint(post), contentHash(post)];
  post.reel!.scenes[2].chart!.data!.accessed = '2026-12-04';
  assert.equal(await reelFingerprint(post), render, 'the render fingerprint ignores the fetch date');
  assert.equal(contentHash(post), text, 'the text hash ignores the fetch date');
  // Saved without its rates (FRED's terms) and fetched again, the text hash is unchanged too.
  delete post.reel!.scenes[2].chart!.data;
  assert.equal(contentHash(post), text, 'the text hash ignores the rates');
});

test("the retry's real figures (low, high, the first and last day) may be said", () => {
  const m = marketSummary('EUR/USD', marketChart().data!);
  const say = `EUR/USD fell from ${m.start} on 3 January 2022 to ${m.end} on ${Number(fall.last.slice(8, 10))} March 2022, with a low of ${m.low} and a high of ${m.high}.`;
  const post = buildReelPost('2026-W48', MONDAY, source(), script(scenes(marketChart(), say)));
  assert.deepEqual(reelIssues(post).filter((i) => /scene 3/.test(i)), []);
});

test("an edited market chart's caption credit cites the series it now draws, and only changes when that does", async () => {
  const { refreshMarketData } = await import('../src/instagram/market-data');
  const post = buildReelPost('2026-W48', MONDAY, source(), script(scenes(marketChart({ vintage: '2026-11-30', data: { ...marketChart().data!, accessed: '2026-11-30' } }))));
  creditMarketData(post);
  const credited = post.caption;
  // Fetched again on a later day, same series: the caption stays as previewed.
  delete post.reel!.scenes[2].chart!.data;
  let got = await refreshMarketData(post, { key: 'k', fetchFn: fakeFred(), ...quick, today: new Date('2026-12-04T00:00:00Z') });
  assert.equal(post.caption, credited);
  assert.equal(got.credited, false);
  // A new pair: the credit cites the new series.
  post.reel!.scenes[2].chart!.pair = 'USD/JPY';
  got = await refreshMarketData(post, { key: 'k', fetchFn: fakeFred(), ...quick, today: new Date('2026-12-04T00:00:00Z') });
  assert.equal(got.credited, true);
  assert.match(post.caption, /\[DEXJPUS\]/);
  assert.doesNotMatch(post.caption, /DEXUSEU/);
  assert.equal(post.caption.split('Data: ').length, 2);
  // No market chart left: no credit.
  post.reel!.scenes[2].chart!.kind = 'none';
  got = await refreshMarketData(post, { key: 'k', fetchFn: fakeFred(), ...quick });
  assert.equal(got.credited, true);
  assert.ok(!post.caption.includes('FRED'));
});

test('"the pair" is read against its own scene\'s chart when the Reel has two, and against the only one otherwise', () => {
  const rise = rates('2022-01-03', 60, 1.30, 1.40);
  const gbp = marketChart({ pair: 'GBP/USD', trend: 'up', data: { series: 'DEXUSUK', from: rise.from, to: rise.last, dates: rise.dates, values: rise.values } });
  const two = scenes(marketChart(), 'The pair slid all through early 2022.');
  two.splice(3, 0, { slide: 4, say: 'GBP/USD climbed over the same weeks.', cards: [], chart: gbp });
  const issues = reelIssues(buildReelPost('2026-W48', MONDAY, source(), script(two))).filter((i) => /GBP\/USD|EUR\/USD/.test(i));
  assert.deepEqual(issues, [], 'scene 3\'s "the pair" is EUR/USD, not GBP/USD');
  // Naming a pair is still checked in any scene.
  two[1].say = 'Meanwhile GBP/USD fell.';
  assert.match(reelIssues(buildReelPost('2026-W48', MONDAY, source(), script(two))).join(), /scene 2 says GBP\/USD fell/);
  // With one chart, "the pair" anywhere means that chart.
  const one = scenes(marketChart());
  one[1].say = 'The pair rose all quarter.';
  assert.match(reelIssues(buildReelPost('2026-W48', MONDAY, source(), script(one))).join(), /scene 2 says EUR\/USD rose/);
});

test('the biggest day skips a midweek holiday gap (a missing weekday), not only long ones', () => {
  // 4 July 2022 was a Monday holiday; here a Wednesday is missing: Tuesday to Thursday is two days' move.
  const gap = { series: 'DEXUSEU', from: '2022-07-05', to: '2022-07-15', dates: ['2022-07-05', '2022-07-07', '2022-07-08', '2022-07-11', '2022-07-12', '2022-07-13', '2022-07-14', '2022-07-15'], values: [1, 1.03, 1.031, 1.032, 1.033, 1.034, 1.035, 1.036] };
  assert.equal(marketSummary('EUR/USD', gap).biggest, '+0.1%');
});

test('a market chart is fetched as FRED published it on its vintage day (ALFRED), so every run draws the same rates', async () => {
  const { refreshMarketData } = await import('../src/instagram/market-data');
  const post = buildReelPost('2026-W48', MONDAY, source(), script(scenes(marketChart({ data: undefined }))));
  const chart = post.reel!.scenes[2].chart!;
  const run = async (today: string) => {
    const asked: string[] = [];
    delete chart.data; // never saved: every run fetches again
    const got = await refreshMarketData(post, { key: 'k', fetchFn: fakeFred(fall, PUBLIC, asked), ...quick, today: new Date(`${today}T12:00:00Z`) });
    const obs = new URL(asked.find((u) => u.includes('/observations'))!).searchParams;
    return { got, realtime: [obs.get('realtime_start'), obs.get('realtime_end')] };
  };
  // Planned: the vintage is the day the rates were first fetched, and the calendar must save it.
  let r = await run('2026-12-02');
  assert.equal(chart.vintage, '2026-12-02');
  assert.deepEqual(r.realtime, ['2026-12-02', '2026-12-02']);
  assert.equal(chart.data?.accessed, '2026-12-02', 'the citation dates the vintage drawn');
  assert.equal(r.got.dated, 1);
  // A later run asks for the same vintage, so a revision since can't change the take.
  r = await run('2026-12-09');
  assert.equal(chart.vintage, '2026-12-02');
  assert.deepEqual(r.realtime, ['2026-12-02', '2026-12-02']);
  assert.equal(chart.data?.accessed, '2026-12-02');
  assert.equal(r.got.dated, 0);
  // A vintage that can't hold the period (before its last day, in the future, or not a date) is set again.
  for (const bad of ['2022-03-01', '2027-01-01', 'soon']) {
    chart.vintage = bad;
    r = await run('2026-12-09');
    assert.equal(chart.vintage, '2026-12-09', bad);
    assert.equal(r.got.dated, 1, bad);
  }
});

test("a market chart's vintage is saved with the calendar, and its rates are not", () => {
  const post = buildReelPost('2026-W48', MONDAY, source(), script(scenes(marketChart({ vintage: '2026-12-02' }))));
  const chart = JSON.parse(calendarJson({ week: '2026-W48', theme: 't', generatedAt: '', posts: [post] } as never)).posts[0].reel.scenes[2].chart;
  assert.equal(chart.vintage, '2026-12-02');
  assert.equal(chart.data, undefined);
  assert.equal(sceneChart(post.reel!.scenes[2])?.vintage, '2026-12-02');
});

test('the publisher saves a vintage it set before fingerprinting', () => {
  const src = fs.readFileSync('src/workflows/instagram-publisher.ts', 'utf8');
  assert.match(src, /if \(fresh\.credited \|\| fresh\.dated\) changed = true;/);
});

test("a market chart is offered only for a lesson about how a pair moved, never to dress up one it can't show", async () => {
  const prompt = scriptPrompt(source(), { market: true, today: new Date('2026-11-30T00:00:00Z') }).replace(/\s+/g, ' ');
  assert.match(prompt, /Use it only when the scene's slide is about how a pair moved/);
  assert.match(prompt, /never to illustrate what a line of daily rates can't show: slippage, spreads, fills, gaps within a day, position size, a stop/);
  assert.match(prompt, /Most Reels have no market chart/);
  const { ReelChartSchema } = await import('../src/instagram/types');
  assert.match(ReelChartSchema.shape.kind.description ?? '', /"market": .*only for a lesson about how a pair moved/);
});

test('the planner is offered lessons about how far pairs really move, written with illustrative numbers only', async () => {
  const { topicsForPrompt, TAXONOMY_VERSION } = await import('../src/instagram/taxonomy');
  const { BRAND_BRIEF } = await import('../src/instagram/strategist');
  const topics = topicsForPrompt();
  assert.match(topics, /- market-basics: .*how far pairs really move.*leverage turns a 5% move into 100% of margin; how far a pair can move in a month/);
  assert.match(topics, /- trade-planning: .*a stop sized for how much the pair really moves/);
  assert.match(topics, /- drawdown: .*holding a loser while the pair keeps going the wrong way for months/);
  assert.match(topics, /Never a market view/);
  assert.equal(TAXONOMY_VERSION, 2);
  // The planner has no rates: its slides use illustrative numbers, and only the Reel's chart shows real ones.
  assert.match(BRAND_BRIEF.replace(/\s+/g, ' '), /Never quote real past exchange rates or moves from memory/);
});

test("a chart's vintage reset by an edit re-dates the caption's citation (it names the rates drawn)", async () => {
  const { refreshMarketData } = await import('../src/instagram/market-data');
  const post = buildReelPost('2026-W48', MONDAY, source(), script(scenes(marketChart({ data: undefined, vintage: '2026-12-02' }))));
  const chart = post.reel!.scenes[2].chart!;
  const run = (today: string) => refreshMarketData(post, { key: 'k', fetchFn: fakeFred(), ...quick, today: new Date(`${today}T12:00:00Z`) });
  creditMarketData(post); // as planned, with no rates yet: cites today, so re-credit with the drawn vintage
  await run('2026-12-02');
  creditMarketData(post);
  assert.match(post.caption, /DEXUSEU, December 2, 2026\./);
  // A later run with the same vintage leaves the caption as previewed.
  delete chart.data;
  assert.equal((await run('2026-12-09')).credited, false);
  // The end date is edited past the vintage: it's reset, and so is the citation's date.
  delete chart.data;
  chart.to = '2026-12-05';
  const got = await run('2026-12-20');
  assert.equal(chart.vintage, '2026-12-20');
  assert.equal(got.credited, true);
  assert.match(post.caption, /DEXUSEU, December 20, 2026\./);
  assert.doesNotMatch(post.caption, /December 2, 2026/);
  assert.equal(post.caption.split('Data: ').length, 2);
});

test('a vintage too soon after the period (FRED publishes about a week late) is set again', async () => {
  const { refreshMarketData } = await import('../src/instagram/market-data');
  const post = buildReelPost('2026-W48', MONDAY, source(), script(scenes(marketChart({ data: undefined, vintage: '2026-12-02', to: '2026-11-30' }))));
  await refreshMarketData(post, { key: 'k', fetchFn: fakeFred(), ...quick, today: new Date('2026-12-20T12:00:00Z') });
  assert.equal(post.reel!.scenes[2].chart!.vintage, '2026-12-20');
  // Ten days after the period is enough.
  const kept = buildReelPost('2026-W48', MONDAY, source(), script(scenes(marketChart({ data: undefined, vintage: '2026-12-10', to: '2026-11-30' }))));
  await refreshMarketData(kept, { key: 'k', fetchFn: fakeFred(), ...quick, today: new Date('2026-12-20T12:00:00Z') });
  assert.equal(kept.reel!.scenes[2].chart!.vintage, '2026-12-10');
});

test("rates FRED couldn't send leave a previewed Reel unfingerprinted: the publisher and re-preview retry, not re-preview", async () => {
  const post = buildReelPost('2026-W48', MONDAY, source(), script(scenes(marketChart({ vintage: '2026-11-30' }))));
  const previewed = await reelFingerprint(post);
  const { refreshMarketData } = await import('../src/instagram/market-data');
  const down = (async () => new Response('busy', { status: 503 })) as unknown as typeof fetch;
  post.reel!.scenes[2].chart!.data = undefined; // rates are never saved: each run fetches them again
  const got = await refreshMarketData(post, { key: 'k', fetchFn: down, ...quick, today: new Date('2026-12-02T00:00:00Z') });
  assert.equal(got.problems.length, 1);
  // Fingerprinted now, the unchanged Reel would look edited since its preview.
  assert.notEqual(await reelFingerprint(post), previewed);
  for (const file of ['src/workflows/instagram-publisher.ts', 'src/workflows/instagram-repreview.ts']) {
    const src = fs.readFileSync(file, 'utf8');
    const refresh = src.indexOf('refreshMarketData(post)');
    const guard = src.indexOf('problems.length) throw new Error(', refresh);
    assert.ok(refresh > 0 && guard > refresh && guard < src.indexOf('await renderHash(post)', refresh), `${file} stops before fingerprinting when rates are missing`);
  }
});

test('a pair charted twice: a named claim is held to its own scene\'s chart, or to whichever of the pair\'s charts it agrees with', () => {
  const later = rates('2023-01-02', 60, 1.05, 1.10);
  const up = marketChart({ trend: 'up', from: later.from, to: later.last, data: { series: 'DEXUSEU', from: later.from, to: later.last, dates: later.dates, values: later.values } });
  const two = scenes(marketChart(), 'EUR/USD slid all through those weeks.');
  two.splice(3, 0, { slide: 4, say: 'A year on, EUR/USD climbed back.', cards: [], chart: up });
  const issues = (s: ReelScene[], caption?: string) => {
    const post = buildReelPost('2026-W48', MONDAY, source(), script(s));
    if (caption !== undefined) post.caption = caption;
    return reelIssues(post).filter((i) => /EUR\/USD/.test(i));
  };
  assert.deepEqual(issues(two), [], 'each scene is read against its own EUR/USD chart');
  // A scene without a chart, or the caption, may name either period.
  two[1].say = 'EUR/USD fell, then it rose.';
  assert.deepEqual(issues(two, 'EUR/USD fell hard. Then EUR/USD rose.'), []);
  // A claim no chart of the pair bears out is still caught, and a scene's own chart can't be excused by the other one.
  two[1].say = 'EUR/USD went nowhere.';
  assert.match(issues(two).join(), /scene 2 says EUR\/USD went nowhere/);
  two[1].say = 'Then it was calm.';
  two[2].say = 'EUR/USD climbed all through those weeks.';
  assert.match(issues(two).join(), /scene 3 says EUR\/USD rose, but it fell/);
});

test('previewing a saved week fetches its market charts\' rates first: a saved calendar has none, and a chart without them is dropped', async () => {
  const { reelFrameSvg } = await import('../src/instagram/reel');
  const post = buildReelPost('2026-W48', MONDAY, source(), script(scenes(marketChart({ vintage: '2026-11-30' }))));
  const scene = post.reel!.scenes[2];
  const drawn = await reelFrameSvg(post, scene, '');
  const saved = JSON.parse(calendarJson({ week: '2026-W48', theme: 't', generatedAt: '', posts: [post] })).posts[0];
  assert.notEqual(await reelFrameSvg(saved, saved.reel.scenes[2], ''), drawn, 'without its rates the scene renders with no chart');
  const src = fs.readFileSync('src/workflows/instagram-preview.ts', 'utf8');
  const fetch = src.indexOf('attachMarketData(post.reel.scenes');
  assert.ok(fetch > 0 && fetch < src.indexOf('await reelFrameSvg('), 'the preview fetches the rates before drawing the scenes');
});

test('a period ending inside FRED\'s publishing lag is refused, not given a vintage the next run resets', async () => {
  const today = new Date('2026-12-03T00:00:00Z');
  const recent = marketChart({ from: '2026-10-01', to: '2026-11-27', data: undefined });
  assert.match(chartInputIssues(recent, { now: today.getTime() }).join(), /ends 2026-11-27, too recent: FRED publishes rates about a week late, so end it by 2026-11-23/);
  assert.doesNotMatch(chartInputIssues(marketChart({ from: '2026-10-01', to: '2026-11-23', data: undefined }), { now: today.getTime() }).join(), /too recent/);
  const asked: string[] = [];
  const scenesWith = [{ chart: recent }];
  const problems = await attachMarketData(scenesWith, { key: 'k', fetchFn: fakeFred(fall, PUBLIC, asked), ...quick, today });
  assert.equal(rateCalls(asked), 0, 'nothing is fetched for it');
  assert.equal(recent.vintage, undefined, 'and no vintage is set');
  assert.match(problems.join(), /too recent/);
});

test("a slide's claim about a charted pair must match its rates too (discovery Reels write their own slides)", () => {
  const withSlide = (title: string, k = 4) => {
    const post = buildReelPost('2026-W48', MONDAY, source(), script(scenes(marketChart(), 'Look at how this period played out.')));
    post.slides[k].title = title;
    return reelIssues(post).filter((i) => /^slide /.test(i));
  };
  assert.match(withSlide('EUR/USD **climbed** all through early 2022').join(' | '), /slide 5 says EUR\/USD rose, but it fell from 1.1370 on 3 Jan 2022/);
  assert.match(withSlide('The pair went sideways in early 2022').join(' | '), /slide 5 says .*went nowhere, but it fell/);
  assert.deepEqual(withSlide('EUR/USD **slid** through early 2022'), []);
  // A slide no chart scene shows still can't contradict the charted pair it names.
  assert.match(withSlide('EUR/USD rallied hard in early 2022', 2).join(' | '), /slide 3 says EUR\/USD rose/);
  // No market chart: slides aren't read for pair claims at all.
  const plain = buildReelPost('2026-W48', MONDAY, source(), script(scenes({ ...marketChart(), kind: 'none', data: undefined }, 'Ten losses in a row at 1% risk cost about 9.6%.')));
  plain.slides[4].title = 'EUR/USD climbed all through early 2022';
  assert.deepEqual(reelIssues(plain).filter((i) => /^slide /.test(i)), []);
});

test("a vintage is FRED's own day (St. Louis), not UTC's: just after midnight UTC, FRED's today is still yesterday", async () => {
  const chart = marketChart({ data: undefined });
  const asked: string[] = [];
  // 02:00 UTC on 3 December is 20:00 on 2 December in St. Louis: FRED refuses a realtime_start of the 3rd.
  const problems = await attachMarketData([{ chart }], { key: 'k', fetchFn: fakeFred(fall, PUBLIC, asked), ...quick, today: new Date('2026-12-03T02:00:00Z') });
  assert.deepEqual(problems, []);
  assert.equal(chart.vintage, '2026-12-02');
  assert.ok(asked.some((u) => u.includes('realtime_start=2026-12-02')));
  // Once it's past midnight there too, it's the 3rd.
  const later = marketChart({ data: undefined });
  await attachMarketData([{ chart: later }], { key: 'k', fetchFn: fakeFred(), ...quick, today: new Date('2026-12-03T07:00:00Z') });
  assert.equal(later.vintage, '2026-12-03');
});
