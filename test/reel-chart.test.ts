import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadCalendar } from '../src/instagram/calendar';
import { reelIssues, slideFigures } from '../src/instagram/qa';
import { Motion, chartBeats, chartFor, endTops, reelFingerprint, reelLayoutIssues, reelMotionFrameSvg, reelSoundCues, type TimedScene } from '../src/instagram/reel';
import { chartInputIssues, chartView, figureValue } from '../src/instagram/reel-chart';
import { buildReelPost } from '../src/instagram/reel-script';
import type { CalendarPost, ReelChart, ReelScene, ReelScript } from '../src/instagram/types';

// Reels phase 3: animated charts worked out from the script's inputs and checked against the carousel's slides.

const MONDAY = new Date('2026-11-23T00:00:00Z');
const source = (): CalendarPost => ({ ...structuredClone(loadCalendar('2026-W48')!.posts.find((p) => p.id === '2026-W48-mon')!), status: 'scheduled' });
const none = { risks: [], trades: 0, losses: [], bars: [], winRate: 0, reward: 0, pair: '', from: '', to: '', trend: 'none' as const };
const chart = (o: Partial<ReelChart>): ReelChart => ({ kind: 'none', ...none, ...o });
const onSlides = () => slideFigures(source().slides);

const scenes = (extra: Partial<ReelScene> = {}): ReelScene[] => [
  { slide: 0, say: 'A 50% loss needs a 100% gain to recover. Here is why.', cards: [] },
  { slide: 1, say: "Lose 10%, and 10,000 becomes 9,000. That's 11.1% to get back.", cards: [] },
  { slide: 4, say: '10 losses in a row at 1% risk cost about 9.6%. At 5% risk, about 40%.', cards: [], chart: chart({ kind: 'streak', risks: [1, 5], trades: 10 }), ...extra },
  { slide: 5, say: 'Save this before your next drawdown. Educational, not financial advice.', cards: [] },
];
const script = (s: ReelScene[] = scenes()): ReelScript => ({
  scenes: s,
  caption: 'Your account does not climb back the way it fell.\n\nSave this for the next red week.\n\nEducational content, not financial advice.',
  hashtags: ['forextrading', 'riskmanagement', 'drawdown'],
});
const reel = (s?: ReelScene[]) => buildReelPost('2026-W48', MONDAY, source(), script(s));

test('a streak chart is the balance after each loss, ending on the slides\' figures at their precision', () => {
  const view = chartView(chart({ kind: 'streak', risks: [1, 5], trades: 10 }), onSlides());
  assert.equal(view?.kind, 'lines');
  if (view?.kind !== 'lines') return;
  assert.equal(view.lines[0].values.length, 11);
  assert.ok(Math.abs(view.lines[0].values[10] - Math.pow(0.99, 10)) < 1e-12);
  // 1 − 0.99^10 = 9.56% → the slide's "9.6"; 1 − 0.95^10 = 40.1% → the slide says "about −40%", so 40.
  assert.deepEqual(view.lines.map((l) => l.end), ['−9.6%', '−40%']);
  assert.deepEqual(view.lines.map((l) => l.label), ['1% risk', '5% risk']);
  assert.equal(view.axis, '10 losses in a row');
  assert.deepEqual(view.missing, []);
});

test('a recovery chart pairs each loss with the gain that gets it back', () => {
  const view = chartView(chart({ kind: 'recovery', losses: [10, 30, 50] }), onSlides());
  assert.equal(view?.kind, 'bars');
  if (view?.kind !== 'bars') return;
  assert.deepEqual(view.bars.map((b) => b.shown), ['−10%', '+11.1%', '−30%', '+42.9%', '−50%', '+100%']); // "double" on the slide stands for 100
  assert.deepEqual(view.bars.map((b) => b.group), [0, 0, 1, 1, 2, 2]);
  assert.deepEqual(view.missing, []);
  // A loss the slides never mention, and the recovery it needs, are both reported.
  assert.deepEqual(chartView(chart({ kind: 'recovery', losses: [20] }), onSlides())?.missing, ['20', '25']);
});

test('a compare chart draws the slide\'s own figures; an expectancy chart ends on the expectancy per trade', () => {
  const view = chartView(chart({ kind: 'compare', bars: [{ label: '10 losses at 1% risk', value: '−9.6%' }, { label: '10 losses at 5% risk', value: '−40%' }] }), onSlides());
  assert.ok(view?.kind === 'bars');
  if (view?.kind === 'bars') {
    assert.deepEqual(view.bars.map((b) => [b.value, b.shown, b.tone]), [[-9.6, '−9.6%', 'loss'], [-40, '−40%', 'loss']]);
    assert.deepEqual(view.missing, []);
  }
  assert.equal(figureValue('5,000'), 5000);
  assert.equal(figureValue('−9.6%'), -9.6);
  assert.ok(Number.isNaN(figureValue('none')));

  // 40% wins at 2R: 0.4 × 2 − 0.6 = +0.2R a trade. Wins fall on the same trades every time.
  const has = { has: (f: string) => ['1', '2', '40', '20', '0.2'].includes(f), about: () => false };
  const exp = chartView(chart({ kind: 'expectancy', risks: [1], winRate: 40, reward: 2, trades: 20 }), has);
  assert.ok(exp?.kind === 'lines');
  if (exp?.kind === 'lines') {
    assert.equal(exp.lines[0].end, '+0.2R a trade');
    assert.equal(exp.lines[0].label, '40% wins at 2R');
    const v = exp.lines[0].values;
    const wins = v.slice(1).filter((x, i) => x > v[i]).length;
    assert.equal(wins, 8); // 40% of 20
    assert.ok(Math.abs(v[20] - Math.pow(1.02, 8) * Math.pow(0.99, 12)) < 1e-12);
    assert.deepEqual(exp.missing, []);
    assert.deepEqual(chartView(chart({ kind: 'expectancy', risks: [1], winRate: 40, reward: 2, trades: 20 }), onSlides())?.missing.sort(), ['0.2', '2', '20']); // W48's slides have 1 and 40, not 2R, 20 trades or +0.2R ("double" isn't a 2)
  }
});

test('a rounded result counts only where the slides say it is approximate, never by matching another figure', () => {
  const slides = (body: string) => slideFigures([{ ...source().slides[4], title: 'Losses', body, items: [] }]);
  const streak = chart({ kind: 'streak', risks: [1], trades: 5 }); // 1 − 0.99^5 = 4.90%
  // "5" is on the slide, but as the 5 losses: −4.9% may not be shown as −5%.
  assert.deepEqual(chartView(streak, slides('5 losses at 1% risk.'))?.missing, ['4.9']);
  assert.equal((chartView(streak, slides('5 losses at 1% risk cost 4.9%.')) as { lines: { end: string }[] }).lines[0].end, '−4.9%');
  assert.equal((chartView(streak, slides('5 losses at 1% risk cost about 5%.')) as { lines: { end: string }[] }).lines[0].end, '−5%');
  // 40.1% shows as the slide's "about −40%"; without "about" it's missing.
  const five = chart({ kind: 'streak', risks: [5], trades: 10 });
  assert.deepEqual(chartView(five, slides('10 losses at 5% risk: about −40%.'))?.missing, []);
  assert.deepEqual(chartView(five, slides('10 losses at 5% risk: −40%.'))?.missing, ['40.1']);
  // Number words stand for the figure they mean: "double" is 100, not 2; "half" is 50.
  const words = slides('Lose half and you must double what is left.');
  assert.ok(words.has('100') && words.has('50'));
  assert.ok(!words.has('2'));
  // An expectancy that rounds to nothing shows 0, with no sign.
  const flat = chartView(chart({ kind: 'expectancy', risks: [1], winRate: 50, reward: 1, trades: 10 }), { has: () => true, about: () => false });
  assert.equal((flat as { lines: { end: string }[] }).lines[0].end, '0R a trade');
});

test('two streak lines are coloured by risk, whichever order they come in', () => {
  const tones = (risks: number[]) => (chartView(chart({ kind: 'streak', risks, trades: 10 }), onSlides()) as { lines: { label: string; tone: string }[] }).lines.map((l) => `${l.label}:${l.tone}`);
  assert.deepEqual(tones([1, 5]), ['1% risk:neutral', '5% risk:loss']);
  assert.deepEqual(tones([5, 1]), ['5% risk:loss', '1% risk:neutral']);
});

test('chart inputs are checked: sizes, counts, and something to draw', () => {
  assert.deepEqual(chartInputIssues(chart({ kind: 'streak', risks: [1, 5], trades: 10 })), []);
  assert.match(chartInputIssues(chart({ kind: 'streak', risks: [1, 2, 3], trades: 10 })).join(), /1-2 risk levels/);
  assert.match(chartInputIssues(chart({ kind: 'streak', risks: [1], trades: 500 })).join(), /2-50 losses/);
  assert.match(chartInputIssues(chart({ kind: 'recovery', losses: [100] })).join(), /at most 95%/);
  assert.match(chartInputIssues(chart({ kind: 'compare', bars: [{ label: 'A', value: '50' }] })).join(), /2-4 bars/);
  assert.match(chartInputIssues(chart({ kind: 'compare', bars: [{ label: 'A', value: 'lots' }, { label: 'B', value: '1' }] })).join(), /"A" has no figure/);
  assert.match(chartInputIssues(chart({ kind: 'expectancy', risks: [1], winRate: 140, reward: 2, trades: 20 })).join(), /win rate/);
  assert.match(chartInputIssues(chart({ kind: 'expectancy', risks: [1], winRate: 40, reward: 2, trades: 50 })).join(), /10-30 trades/);
  // The run drawn is exactly the win rate on its label.
  assert.match(chartInputIssues(chart({ kind: 'expectancy', risks: [1], winRate: 55, reward: 1, trades: 10 })).join(), /can't win exactly 55%/);
  assert.deepEqual(chartInputIssues(chart({ kind: 'expectancy', risks: [1], winRate: 55, reward: 1, trades: 20 })), []);
  assert.deepEqual(chartInputIssues(chart({ kind: 'none' })), []);
});

test('the Reel QA holds a chart the slides don\'t back, one on the hook, and one beside cards', () => {
  const issues = (s: ReelScene[]) => reelIssues(reel(s), { weekStart: MONDAY });
  assert.deepEqual(issues(scenes()), []);
  assert.match(issues(scenes({ chart: chart({ kind: 'streak', risks: [2], trades: 10 }) })).join(), /chart shows "2", "18.3", which no slide shows/);
  assert.match(issues(scenes({ cards: [{ label: '10 losses at 1% risk', value: '−9.6%' }] })).join(), /both cards and a chart/);
  const hook = scenes();
  hook[0] = { ...hook[0], chart: chart({ kind: 'recovery', losses: [50] }) };
  assert.match(issues(hook).join(), /scene 1 is the hook/);
  assert.match(issues(scenes({ chart: chart({ kind: 'streak', risks: [1], trades: 0 }) })).join(), /2-50 losses/);
  // Bars get a card's maths check: the right figures, wrongly paired, are held.
  const swapped = chart({ kind: 'compare', bars: [{ label: '10 losses at 1% risk', value: '−40%' }, { label: '10 losses at 5% risk', value: '−9.6%' }] });
  assert.match(issues(scenes({ chart: swapped })).join(), /chart bar/);
  // A hand edit that leaves out a field is reported, not a crash; an unknown kind is named.
  const partial = scenes();
  partial[2] = { ...partial[2], chart: { kind: 'streak', trades: 10 } as unknown as ReelChart };
  assert.match(issues(partial).join(), /1-2 risk levels/);
  // Bad inputs are reported and never drawn: the layout check doesn't trip over them.
  const negative = reel(scenes({ chart: chart({ kind: 'streak', risks: [1], trades: -2 }) }));
  assert.match(reelIssues(negative, { weekStart: MONDAY }).join(), /2-50 losses/);
  assert.equal(chartFor(negative, negative.reel!.scenes[2]), null);
  const odd = scenes();
  odd[2] = { ...odd[2], chart: { kind: 'pie' } as unknown as ReelChart };
  assert.match(issues(odd).join(), /no chart kind "pie"/);
  // Bar labels get the same word checks as everything else the Reel says.
  assert.ok(issues(scenes({ chart: chart({ kind: 'compare', bars: [{ label: 'Guaranteed profit', value: '−9.6%' }, { label: 'At 5% risk', value: '−40%' }] }) })).length > 0);
});

test('only a real chart is stored, so Reels without one keep their fingerprints', async () => {
  const plain = reel(scenes({ chart: chart({ kind: 'none' }) }));
  assert.ok(plain.reel!.scenes.every((s) => !('chart' in s)));
  const withChart = reel();
  assert.equal(withChart.reel!.scenes[2].chart?.kind, 'streak');
  assert.notEqual(await reelFingerprint(plain), await reelFingerprint(withChart));
  assert.deepEqual(await reelLayoutIssues(withChart), []);
  // Each chart kind fits under its slide, a stat slide included.
  for (const [slide, c] of [[3, chart({ kind: 'recovery', losses: [10, 30, 50] })], [4, chart({ kind: 'compare', bars: [{ label: 'At 1% risk', value: '−9.6%' }, { label: 'At 5% risk', value: '−40%' }] })]] as const) {
    assert.deepEqual(await reelLayoutIssues(reel(scenes({ slide, chart: c }))), [], `slide ${slide + 1}`);
  }
});

test('a chart draws itself in as its figures are said, and pops as each lands', async () => {
  const post = reel();
  const scene = post.reel!.scenes[2];
  const view = chartFor(post, scene)!;
  const words = scene.say.split(' ').map((_, i) => 0.2 + i * 0.25);
  const num = (w: string) => /\d[\d.]*\d|\d/.exec(w)?.[0];
  const said = (text: string) => { const i = scene.say.split(' ').findIndex((w) => num(w) !== undefined && num(w) === num(text)); return i < 0 ? undefined : words[i]; };
  const m = new Motion(0, 4.5, false, said);
  const beats = chartBeats(view, m);
  // "9.6%" is the 11th word, "40%" the 16th: each figure lands as it's said.
  assert.ok(Math.abs(beats[0] - (words[10] - 0.05)) < 1e-9 && Math.abs(beats[1] - (words[15] - 0.05)) < 1e-9, JSON.stringify(beats));
  // A figure said before the ones above it waits its turn: bars land top to bottom.
  const bars = chartFor(post, { ...scene, chart: chart({ kind: 'recovery', losses: [10, 30, 50] }) })!;
  const early50 = (text: string) => (/50/.test(text) ? 0.3 : undefined);
  const order = chartBeats(bars, new Motion(0, 4.5, false, early50));
  assert.ok(order.every((t, i) => i === 0 || t >= order[i - 1] + 0.25 - 1e-9), JSON.stringify(order));
  // On a short scene they still land before the cut.
  assert.ok(chartBeats(view, new Motion(0, 1.6, false, said)).every((t) => t <= 1.6 - 0.38 - 0.05 + 1e-9));
  // Early on the line is still drawing and the figures aren't up; at the end everything's there.
  const timed: TimedScene = { scene, len: 4.5, spoken: 4, chunks: [0], words };
  const early = await reelMotionFrameSvg(post, timed, 2, 1.0);
  const late = await reelMotionFrameSvg(post, timed, 2, 4.4);
  assert.notEqual(early, late);
  // The sound: a pop as each chart figure lands, and no card pops for this scene.
  const starts = [0, 3, 6, 10.5];
  const timedAll = post.reel!.scenes.map((s, i): TimedScene => ({ scene: s, len: i === 2 ? 4.5 : 3, spoken: 2.5, chunks: [0], words: s.say.split(' ').map((_, k) => (i === 2 ? words[k] : 0.2 + k * 0.2)) }));
  const pops = reelSoundCues(post, timedAll, starts).filter((c) => c.kind === 'pop' && c.at >= 6 && c.at < 10.5);
  assert.equal(pops.length, 2);
});

test('a chart with bad inputs holds the Reel with a message, not a failed layout check', async () => {
  const post = reel(scenes({ chart: chart({ kind: 'streak', risks: [1], trades: -2 }) }));
  assert.deepEqual(await reelLayoutIssues(post), []);
  assert.match(reelIssues(post, { weekStart: MONDAY }).join(), /2-50 losses/);
});

test('two line-end figures never overlap, even when both lines end at the bottom or top of the chart', () => {
  // Labels are 72px tall in a 330px plot; two must sit at least 76px apart and inside the plot.
  for (const ends of [[300, 310], [310, 300], [330, 330], [5, 15], [0, 0], [160, 170], [40, 290]]) {
    const tops = endTops(ends);
    assert.ok(Math.abs(tops[0] - tops[1]) >= 76 - 1e-9, `${ends} → ${tops}`);
    assert.ok(tops.every((t) => t >= 0 && t <= 330 - 72), `${ends} → ${tops}`);
    // The lower line keeps the lower label.
    if (ends[0] !== ends[1]) assert.equal(tops[0] < tops[1], ends[0] < ends[1], `${ends} → ${tops}`);
  }
});
