import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contentHash } from '../src/instagram/approval';
import { loadCalendar } from '../src/instagram/calendar';
import { reelIssues, spokenSeconds, spokenWords } from '../src/instagram/qa';
import { Motion, captionAt, captionChunks, chunkStarts, countTo, pieces, reelFingerprint, reelFrameSvg, reelLayoutIssues, reelMotionFrameSvg, reelVideoMismatch, wavSeconds, wordStarts, figureSize, type TimedScene } from '../src/instagram/reel';
import { performanceSummary } from '../src/instagram/strategist';
import { buildReelPost, pickReelSource, planReel, reelProblems } from '../src/instagram/reel-script';
import type { CalendarPost, ReelScript } from '../src/instagram/types';
import { instagramService } from '../src/services/social/instagram.service';

// The week's Reel (review item 5): a carousel retold as a 9:16 video with an AI voice. Nothing here records a voice,
// runs ffmpeg or reaches the network: those are checked by hand (docs/INSTAGRAM.md, "Reels").

const MONDAY = new Date('2026-11-23T00:00:00Z');
/** The real Monday carousel of W48, back on the schedule. */
const source = (): CalendarPost => ({ ...structuredClone(loadCalendar('2026-W48')!.posts.find((p) => p.id === '2026-W48-mon')!), status: 'scheduled' });

const script = (o: Partial<ReelScript> = {}): ReelScript => ({
  scenes: [
    { slide: 0, say: 'A 50% loss needs a 100% gain to recover. Here is why.', cards: [] },
    { slide: 1, say: "Lose 10%, and 10,000 becomes 9,000. That's 11.1% to get back.", cards: [] },
    { slide: 3, say: 'Lose half, and you have to double what is left. That is 100%.', cards: [] },
    {
      slide: 4,
      say: '10 losses in a row at 1% risk cost about 9.6%. At 5% risk, about 40%.',
      cards: [
        { label: '10 losses at 1% risk', value: '−9.6%' },
        { label: '10 losses at 5% risk', value: '−40%' },
      ],
    },
    { slide: 5, say: 'Save this before your next drawdown. Educational, not financial advice.', cards: [] },
  ],
  caption: 'Your account does not climb back the way it fell.\n\nEvery loss shrinks the base the next gain works on.\n\nSave this for the next red week.\n\nEducational content, not financial advice.',
  hashtags: ['#forextrading', 'risk management', 'drawdown'],
  ...o,
});

const reel = (o: Partial<ReelScript> = {}) => buildReelPost('2026-W48', MONDAY, source(), script(o));

test('captions break at sentence ends and stay short', () => {
  assert.deepEqual(
    captionChunks('Save this before your next drawdown. Educational, not financial advice.').map((c) => c.text),
    ['Save this before your next drawdown.', 'Educational, not financial advice.'], // a one-word clause doesn't stand alone
  );
  assert.ok(captionChunks('one two three four five six seven eight nine ten').every((c) => c.text.split(' ').length <= 6));
  // Long words break early, so a caption stays about two lines.
  const long = captionChunks('Extraordinarily disciplined position sizing compounds remarkably well over time.');
  assert.ok(long.every((c) => c.text.length <= 40), JSON.stringify(long));
  assert.equal(long.map((c) => c.text).join(' '), 'Extraordinarily disciplined position sizing compounds remarkably well over time.');
});

test('the last caption of a line stays on screen', () => {
  // Word times bunched at the very end would push the last caption past the line; it keeps its last 0.4 seconds.
  const text = 'Save it. Share it. Use it. Now.';
  const heard = ['save', 'it', 'share', 'it', 'use', 'it', 'now'].map((t, i) => ({ text: t, start: i < 2 ? i * 0.3 : 2.9 + i * 0.02 }));
  const { starts } = chunkStarts(text, 3.2, heard);
  assert.ok(starts[starts.length - 1] <= 2.8 + 1e-9, JSON.stringify(starts));
  assert.ok(starts.every((t, i) => i === 0 || t > starts[i - 1]));
});

test('captions start when their first word is heard, matched the way Whisper splits words', () => {
  const text = "Lose 10%, and 10,000 becomes 9,000. That's 11.1% to get back.";
  // Whisper: "10%" → "10" + an empty "%", "10,000" → "10" "000", "That's" stays one word, "11.1%" → "11" "1".
  const words: Array<[string, number]> = [['Lose', 0], ['10', 0.4], ['%', 0.7], ['and', 1.0], ['10', 1.3], ['000', 1.6], ['becomes', 1.8], ['9', 2.3], ['000', 2.6], ["That's", 3.4], ['11', 3.8], ['1', 4.1], ['to', 4.5], ['get', 4.6], ['back', 4.8]];
  const heard = words.flatMap(([w, start]) => pieces(w).map((t) => ({ text: t, start })));
  const r = chunkStarts(text, 5.2, heard);
  assert.equal(r.aligned, true);
  assert.deepEqual(captionChunks(text).map((c) => c.text), ['Lose 10%,', 'and 10,000 becomes 9,000.', "That's 11.1% to get back."]);
  assert.deepEqual(r.starts.map((s) => Number(s.toFixed(2))), [0, 0.92, 3.32]);

  // A word heard differently ("ten thousand") only moves its own chunk to the length estimate, and order holds.
  const odd = heard.map((h) => (h.start === 1.0 ? { ...h, text: 'an' } : h));
  const r2 = chunkStarts(text, 5.2, odd);
  assert.equal(r2.aligned, false);
  assert.deepEqual(r2.missed, ['and']);
  assert.ok(r2.starts[1] > 0 && r2.starts[2] > r2.starts[1]);
  // No word times at all: everything by length.
  assert.equal(chunkStarts(text, 5.2, null).aligned, false);
});

test('WAV length comes from the header', () => {
  const wav = Buffer.alloc(44 + 96000);
  wav.write('RIFF', 0, 'ascii');
  wav.writeUInt32LE(36 + 96000, 4);
  wav.write('WAVE', 8, 'ascii');
  wav.write('fmt ', 12, 'ascii');
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(48000, 24);
  wav.writeUInt32LE(96000, 28); // bytes per second: 48 kHz, 16-bit mono
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36, 'ascii');
  wav.writeUInt32LE(96000, 40);
  assert.equal(wavSeconds(wav), 1);
  // A streamed WAV can claim a huge data size; the file length wins.
  wav.writeUInt32LE(0xffffffff, 40);
  assert.equal(wavSeconds(wav), 1);
  assert.throws(() => wavSeconds(Buffer.from('not a wav file at all, honest')), /not a WAV/);
});

test('big figures shrink to fit their card', () => {
  assert.equal(figureSize('+11.1%', 880, 290), 265);
  assert.ok(figureSize('+42.9%', 880, 290) < 240);
  assert.ok(figureSize('−9.6%', 330, 104) <= 104);
});

test('the Reel is made from the first carousel that is going out, never the Zenlot post', () => {
  const week = loadCalendar('2026-W48')!.posts.map((p) => ({ ...structuredClone(p), status: 'scheduled' as const }));
  assert.equal(pickReelSource(week)?.id, '2026-W48-mon');
  const held = week.map((p) => (p.id === '2026-W48-mon' ? { ...p, held: ['maths'], status: 'skipped' as const } : p));
  // W48 predates the series rules: Wednesday is psychology, Saturday the product post. Tuesday and Thursday are singles.
  assert.equal(pickReelSource(held)?.id, '2026-W48-wed');
  assert.equal(pickReelSource(held.filter((p) => p.id !== '2026-W48-wed')), undefined);
  // Already published, or already a Reel: not again.
  assert.equal(pickReelSource(week.map((p) => (p.id === '2026-W48-mon' ? { ...p, status: 'published' as const } : p)))?.id, '2026-W48-wed');
});

test('a Reel is its own Friday post with its own caption', async () => {
  const post = reel();
  assert.equal(post.id, '2026-W48-fri');
  assert.equal(post.format, 'reel');
  assert.equal(post.scheduledAt, '2026-11-27T13:00:00.000Z');
  assert.deepEqual(post.hashtags, ['forextrading', 'riskmanagement', 'drawdown']);
  assert.equal(post.reel!.from, '2026-W48-mon');
  assert.deepEqual(await reelProblems(post, source(), MONDAY), []);

  // The live check finds posts by caption, so the Reel can't share the carousel's.
  const copy = reel({ caption: source().caption });
  assert.match((await reelProblems(copy, source(), MONDAY)).join(), /carousel's caption/);
  // A caption without the disclaimer gets it.
  assert.match(reel({ caption: 'A new hook.\n\nSave it.' }).caption, /not financial advice\.$/);
});

test('the script may only say numbers the slides show, and gets the slides\' checks', () => {
  const issues = (o: Partial<ReelScript>) => reelIssues(reel(o), { weekStart: MONDAY });
  assert.deepEqual(issues({}), []);
  const s = script().scenes;
  // A figure the carousel never showed.
  assert.match(issues({ scenes: [s[0], { ...s[1], say: 'Most traders, about 90%, lose 10% in their first year.' }, ...s.slice(2)] }).join(), /"90", which no slide shows/);
  // A card whose maths is wrong.
  const wrongCard = { ...s[3], cards: [{ label: '10 losses at 5% risk', value: '−20%' }] };
  assert.match(issues({ scenes: [...s.slice(0, 3), wrongCard, s[4]] }).join(), /maths/);
  // Opening off the cover, no disclaimer at the end, too few scenes, a slide that isn't there.
  assert.match(issues({ scenes: [s[1], s[0], s[2], s[4]] }).join(), /open on slide 1/);
  assert.match(issues({ scenes: [...s.slice(0, 4), { ...s[4], say: 'Save this before your next drawdown.' }] }).join(), /not financial advice/);
  assert.match(issues({ scenes: [s[0], s[4]] }).join(), /2 scenes/);
  assert.match(issues({ scenes: [...s.slice(0, 4), { ...s[4], slide: 9 }] }).join(), /slide 10, which doesn't exist/);
  // A number said in words still has to be on the slides; "half" and "double" are, as words.
  assert.match(issues({ scenes: [s[0], { ...s[1], say: 'Around ninety percent of traders lose 10% early.' }, ...s.slice(2)] }).join(), /"ninety"/);
  assert.deepEqual(issues({ scenes: [...s.slice(0, 2), { ...s[2], say: 'Lose half, and you must double what is left. That is 100%.' }, ...s.slice(3)] }), []);
  // Brand rules apply to what is spoken.
  assert.ok(issues({ scenes: [s[0], { ...s[1], say: 'This setup is guaranteed profit, 10% every week.' }, ...s.slice(2)] }).length > 0);
});

test('a script is timed as it is spoken: figures count as the words they are read out as', () => {
  assert.equal(spokenWords('Size from the stop.'), 4);
  assert.equal(spokenWords('0.125 lots'), 6); // zero point one two five, lots
  assert.equal(spokenWords('A 1% risk costs 1.3%.'), 9); // a, one percent, risk, costs, one point three percent
  assert.equal(spokenWords('5,000 account'), 3);
  assert.equal(spokenWords('125'), 3); // one hundred twenty-five
  assert.equal(spokenWords('3x, 1:2, $50'), 7); // three times, one to two, fifty dollars
  assert.equal(spokenWords('Your 20-pip stop'), 4);
  // The first live Reel: 144 written words, 77s recorded. Counted as spoken, it's flagged.
  const dense = [
    'Say your 20-pip stop fills 6 pips worse. That\'s 1% times 26 over 20. You lose 1.3%, not 1%.',
    'Size from the stop. 5,000 account, 1% risk is 50. 50 over 20 pips times 10 gives 0.25 lots.',
    'Fill 6 pips worse: 0.25 times 26 times 10 is 65. That\'s 1.3%, or 1.3 times your plan.',
    'Same slip at 0.5% risk? That\'s 0.125 lots, and the loss is 0.65%. Half the size, half the damage.',
  ];
  assert.ok(spokenSeconds(dense) > 40, `${spokenSeconds(dense)}`);
  const s = script().scenes;
  const long = [s[0], ...dense.map((say) => ({ ...s[1], say })), ...dense.slice(0, 2).map((say) => ({ ...s[2], say })), s[4]];
  assert.match(reelIssues(reel({ scenes: long }), { weekStart: MONDAY }).join(), /takes about \d+s to say; keep it under 60s/);
  assert.ok(spokenSeconds(script().scenes.map((sc) => sc.say)) < 60);
});

test('every Reel frame is measured: text that would run under the caption is held', async () => {
  const post = reel();
  assert.deepEqual(await reelLayoutIssues(post), []);
  // A list slide with six long items is fine on a 4:5 carousel but too tall for the band above the caption.
  post.slides[4] = {
    ...post.slides[4],
    layout: 'list',
    title: 'Six checks before you size up after a losing streak',
    items: Array.from({ length: 6 }, (_, i) => `Check ${i + 1}: write down the exact reason you want a bigger position today`),
  };
  assert.match((await reelLayoutIssues(post)).join(), /scene 4: slide 5 is \d+px too tall/);
  // A hand edit that drops "cards" is none, not a crash.
  const edited = reel();
  delete (edited.reel!.scenes[3] as { cards?: unknown }).cards;
  assert.deepEqual(await reelLayoutIssues(edited), []);
  assert.ok(await reelFingerprint(edited));
});

test('planning a Reel retries once, holds what is still wrong, and never throws', async () => {
  const week = [source()];
  let calls = 0;
  const bad = script({ scenes: [script().scenes[1], ...script().scenes] }); // opens off the cover
  const fixedOnRetry = await planReel('2026-W48', MONDAY, week, async () => (++calls === 1 ? bad : script()));
  assert.equal(calls, 2);
  assert.equal(fixedOnRetry.post?.status, 'scheduled');

  const stillBad = await planReel('2026-W48', MONDAY, week, async () => bad);
  assert.equal(stillBad.post?.status, 'skipped');
  assert.match(stillBad.post!.held!.join(), /open on slide 1/);

  const down = await planReel('2026-W48', MONDAY, week, async () => {
    throw new Error('overloaded');
  });
  assert.equal(down.post, undefined);
  assert.match(down.warnings.join(), /could not be written \(overloaded\)/);
  assert.match((await planReel('2026-W48', MONDAY, [], async () => script())).warnings.join(), /no carousel/);
});

test('the script is part of the reviewed text; the video record is not', async () => {
  const feed = source();
  // Feed posts hash exactly as before Reels existed.
  const before = (p: CalendarPost) =>
    require('crypto').createHash('sha256').update(JSON.stringify({ slides: p.slides, caption: p.caption, hashtags: p.hashtags, altText: p.altText })).digest('hex').slice(0, 16);
  assert.equal(contentHash(feed), before(feed));

  const post = reel();
  const hash = contentHash(post);
  const fp = await reelFingerprint(post);
  post.reel!.video = { fingerprint: fp, url: 'https://x/r.mp4', seconds: 50, renderedAt: '2026-11-22T16:30:00Z' };
  assert.equal(contentHash(post), hash);
  assert.equal(await reelFingerprint(post), fp);

  const edited = reel({ scenes: script().scenes.map((s, i) => (i === 2 ? { ...s, say: 'Lose half, and you must double what is left: 100%.' } : s)) });
  assert.notEqual(contentHash(edited), hash);
  assert.notEqual(await reelFingerprint(edited), fp);
});

test('a Reel only publishes the take that was made from its current script and uploaded', async () => {
  const post = reel();
  const fp = await reelFingerprint(post);
  assert.match(reelVideoMismatch(post, fp)!, /not been made/);
  post.reel!.video = { fingerprint: fp, file: 'out/x.mp4', seconds: 50, renderedAt: '2026-11-22T16:30:00Z' };
  assert.match(reelVideoMismatch(post, fp)!, /dry run/);
  post.reel!.video.url = 'https://social.zenlot.net/r.mp4';
  assert.equal(reelVideoMismatch(post, fp), null);
  assert.match(reelVideoMismatch(post, 'other')!, /needs a new video/);
  assert.equal(reelVideoMismatch(source(), 'anything'), null);
});

test('Reels publish as REELS with a cover, in the feed, labelled as AI', async () => {
  const real = globalThis.fetch;
  const sent: Array<{ path: string; params: URLSearchParams }> = [];
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const params = init?.body ? new URLSearchParams(String(init.body)) : url.searchParams;
    sent.push({ path: url.pathname, params });
    if (url.pathname.endsWith('/1/media')) return new Response(JSON.stringify({ id: 'c1' }));
    if (url.pathname.endsWith('/c1')) return new Response(JSON.stringify({ status_code: 'FINISHED' }));
    if (url.pathname.endsWith('/media_publish')) return new Response(JSON.stringify({ id: 'm1' }));
    return new Response(JSON.stringify({ permalink: 'https://www.instagram.com/reel/x/' }));
  }) as unknown as typeof fetch;
  try {
    const r = await instagramService.publishReel('https://social.zenlot.net/r.mp4', 'caption', 'https://social.zenlot.net/c.jpg');
    assert.deepEqual(r, { mediaId: 'm1', permalink: 'https://www.instagram.com/reel/x/' });
    const create = sent[0].params;
    assert.equal(create.get('media_type'), 'REELS');
    assert.equal(create.get('video_url'), 'https://social.zenlot.net/r.mp4');
    assert.equal(create.get('cover_url'), 'https://social.zenlot.net/c.jpg');
    assert.equal(create.get('share_to_feed'), 'true');
    assert.equal(create.get('is_ai_generated'), 'true');
    assert.equal(create.get('alt_text'), null); // Reels can't carry alt text
  } finally {
    globalThis.fetch = real;
  }
});

test('Reel insights are read one metric at a time, so one Meta refuses does not blank the rest', async () => {
  const real = globalThis.fetch;
  const realWarn = console.warn;
  const warned: string[] = [];
  console.warn = (m: string) => void warned.push(m);
  globalThis.fetch = (async (input: string) => {
    const metric = new URL(input).searchParams.get('metric');
    if (metric === 'views') return new Response(JSON.stringify({ error: { message: 'unsupported' } }), { status: 400 });
    const value = { reach: 120, ig_reels_avg_watch_time: 6400, ig_reels_video_view_total_time: 900000 }[metric!] ?? 3;
    return new Response(JSON.stringify({ data: [{ name: metric, values: [{ value }] }] }));
  }) as unknown as typeof fetch;
  try {
    const i = await instagramService.getInsights('9', 'reel');
    assert.equal(i.reach, 120);
    assert.equal(i.avgWatchMs, 6400);
    assert.equal(i.totalWatchMs, 900000);
    assert.equal(i.saved, 3);
    assert.equal(i.views, undefined);
    assert.equal(i.follows, undefined);
    assert.match(warned.join(), /views/);
  } finally {
    globalThis.fetch = real;
    console.warn = realWarn;
  }
});

test('Reels stay out of the follow rankings and are listed on their own', () => {
  const snap = (reach: number, follows?: number) => ({ '7d': { fetchedAt: '2026-11-30T00:00:00Z', reach, saved: 4, shares: 2, likes: 10, comments: 1, ...(follows === undefined ? {} : { follows }) } });
  const feed = Array.from({ length: 10 }, (_, i) => ({ ...source(), id: `2026-W40-p${i}`, status: 'published' as const, hookType: 'stat' as const, insightSnapshots: snap(100, 2) }));
  const r = { ...reel(), status: 'published' as const, insightSnapshots: { '7d': { ...snap(5000)['7d'], avgWatchMs: 7300 } } };
  const text = performanceSummary([...feed, r]);
  // The Reel's 5,000 reach and missing follows don't enter the totals or the per-hook follow rate.
  assert.match(text, /10 published post\(s\); 10 measured at 7 days, reaching 1000 accounts with 20 follow\(s\)/);
  assert.match(text, /by hook: stat 20\.0\/1k/);
  assert.match(text, /Reels \(the weekly carousel retold/);
  assert.match(text, /fri from 2026-W48-mon, .*reach 5000.*avg watch 7\.3s/);
});

// ---------------------------------------------------------------------------
// Motion (reel-v2): every frame is drawn from the scene's timeline.
// ---------------------------------------------------------------------------

test('figures count up keeping their sign, symbols, decimals and commas', () => {
  assert.equal(countTo('+11.1%', 0), '+0.0%');
  assert.equal(countTo('+12.4%', 0.5), '+6.2%');
  assert.equal(countTo('−40%', 0.5), '−20%');
  assert.equal(countTo('10,000', 0.5), '5,000');
  assert.equal(countTo('+42.9%', 1), '+42.9%');
  assert.equal(countTo('2:1', 0.5), '2:1'); // two numbers: shown as they are
  assert.equal(countTo('1 in 3', 0.5), '1 in 3');
});

test('every word gets a time: heard where heard, placed between neighbours where not', () => {
  const heard = [{ text: 'lose', start: 0.1 }, { text: '10', start: 0.5 }, { text: 'gone', start: 2.0 }];
  const at = wordStarts('Lose 10% and then gone', 2.5, heard);
  assert.deepEqual(at.slice(0, 2), [0.1, 0.5]);
  assert.equal(at[4], 2.0);
  assert.ok(at[2] > 0.5 && at[3] > at[2] && at[3] < 2.0, JSON.stringify(at));
  // Nothing heard: spread by length, in order, inside the line.
  const blind = wordStarts('one two three four', 2, null);
  assert.equal(blind[0], 0);
  assert.ok(blind.every((t, i) => t < 2 && (i === 0 || t > blind[i - 1])));
});

test('the caption lights the word being said, and goes dark after the line', () => {
  const say = 'Lose 10%, and 10,000 becomes 9,000.';
  const timed: TimedScene = { scene: { slide: 1, say, cards: [] }, len: 3, spoken: 2.6, chunks: [0, 1.0], words: [0, 0.4, 1.0, 1.3, 1.8, 2.2] };
  assert.deepEqual(captionAt(timed, 0.5), { text: 'Lose 10%,', active: 1, pop: 1 });
  assert.equal(captionAt(timed, 1.9)?.text, 'and 10,000 becomes 9,000.');
  assert.equal(captionAt(timed, 1.9)?.active, 2);
  assert.equal(captionAt(timed, 2.95)?.active, -1);
});

test('the hook starts complete; later scenes enter', () => {
  assert.deepEqual(new Motion(0, 3, true).rise(0), {});
  assert.equal(new Motion(0, 3, false).rise(0).opacity, 0);
  assert.deepEqual(Motion.settled.pop(5), {});
  // A figure lands when the voice says it.
  const m = new Motion(0, 4, false, (text) => (text === '+11.1%' ? 3.1 : undefined));
  assert.ok(Math.abs(m.statLands('+11.1%') - 3.05) < 1e-9);
  assert.equal(m.statLands('+42.9%'), 0.8);
});

test('on a very short scene every staggered item and late entrance has finished before the cut', () => {
  // A 1.08 s scene, a four-word list title (items would start at 0.6 s), six items: unpacked, item 6 starts at 1.6 s.
  const len = 1.08;
  const from = 0.12 + 4 * 0.045 + 0.3;
  const atCut = new Motion(len - 0.04, len);
  const starts = Array.from({ length: 6 }, (_, i) => atCut.stagger(i, 6, from));
  assert.ok(starts.every((t, i) => i === 0 || t > starts[i - 1]), `still in order: ${starts}`);
  for (const t of starts) {
    assert.deepEqual(atCut.slide(t), {}, `item starting at ${t} isn't fully in at the cut`);
    assert.deepEqual(atCut.pop(t), {}, `pill starting at ${t} isn't fully in at the cut`);
  }
  // Anything else scheduled after the cut (a long title's last word, a CTA pill) still completes before it.
  assert.deepEqual(atCut.rise(2.5), {});
  assert.equal(atCut.p(3, 0.45), 1);
  // A long scene keeps its pacing.
  const long = new Motion(0, 8);
  assert.deepEqual([0, 1, 2].map((i) => +long.stagger(i, 3, 0.6).toFixed(6)), [0.6, 1.15, 1.7]);
  assert.equal(new Motion(0.9, 8).p(0.6, 0.3), 1);
  assert.ok(Math.abs(new Motion(0.75, 8).p(0.6, 0.3) - 0.5) < 1e-9);
});

test('motion frames draw, and the finished frame shows the figure in full', async () => {
  const post = reel();
  const scene = post.reel!.scenes[1];
  const timed: TimedScene = { scene, len: 4, spoken: 3.6, chunks: chunkStarts(scene.say, 3.6, null).starts, words: wordStarts(scene.say, 3.6, null) };
  const early = await reelMotionFrameSvg(post, timed, 1, 0.3);
  const done = await reelMotionFrameSvg(post, timed, 1, 3.9);
  assert.notEqual(early, done);
  assert.match(await reelFrameSvg(post, scene, ''), /<svg/);
  // A backdrop image (where generated scene images will go) is drawn behind everything.
  const dot = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkaGj4DwAEhAI/0Ce6dwAAAABJRU5ErkJggg==';
  const withImage = await reelFrameSvg(post, scene, '', dot);
  const images = (svg: string) => (svg.match(/<image/g) ?? []).length;
  assert.equal(images(withImage), images(await reelFrameSvg(post, scene, '')) + 1);
});
