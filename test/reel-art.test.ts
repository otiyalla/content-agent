import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import jpeg from 'jpeg-js';
import { loadCalendar } from '../src/instagram/calendar';
import { reelIssues } from '../src/instagram/qa';
import { reelFingerprint, reelFrameSvg, reelMotionFrameSvg, type TimedScene } from '../src/instagram/reel';
import { ART_MODEL, artIssues, artPrompt, backdropFor, imageFrom, makeImage, reelBackdrops } from '../src/instagram/reel-art';
import { buildReelPost } from '../src/instagram/reel-script';
import { storageService } from '../src/services/storage.service';
import type { CalendarPost, ReelScene, ReelScript } from '../src/instagram/types';

// Reels' generated photo backgrounds (Nano Banana). No test reaches the network: the API is a stubbed fetch.

const MONDAY = new Date('2026-11-23T00:00:00Z');
const WEEK = 'TEST-reel-art';
const source = (): CalendarPost => ({ ...structuredClone(loadCalendar('2026-W48')!.posts.find((p) => p.id === '2026-W48-mon')!), status: 'scheduled' });
const scenes: ReelScene[] = [
  { slide: 0, say: 'A 50% loss needs a 100% gain to recover. Here is why.', cards: [] },
  { slide: 1, say: "Lose 10%, and 10,000 becomes 9,000. That's 11.1% to get back.", cards: [] },
  { slide: 5, say: 'Save this before your next drawdown. Educational, not financial advice.', cards: [] },
];
const HOOK = "a lone trader's desk by a rain-streaked window at night";
const REST = 'a quiet city skyline at dusk, far away';
const script = (art?: ReelScript['art']): ReelScript => ({
  scenes,
  caption: 'Your account does not climb back the way it fell.\n\nSave this for the next red week.\n\nEducational content, not financial advice.',
  hashtags: ['forextrading', 'riskmanagement'],
  ...(art ? { art } : {}),
});
const reel = (art?: ReelScript['art']) => buildReelPost('2026-W48', MONDAY, source(), script(art));

const hasFfmpeg = () => {
  try {
    execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};
/** A tiny real JPEG, as the API would send (the real ones are 1536x2752). */
const photo = () => Buffer.from(jpeg.encode({ data: Buffer.alloc(18 * 32 * 4, 90), width: 18, height: 32 }, 80).data);
const answer = (data: Buffer) => ({
  steps: [
    { type: 'thought', content: [{ type: 'image', data: Buffer.from('draft').toString('base64') }] },
    { type: 'model_output', content: [{ type: 'image', data: data.toString('base64') }] },
  ],
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

test('a background description must ask for a place or a moment, never text, numbers, charts or screens', () => {
  assert.deepEqual(artIssues({ hook: HOOK, rest: REST }), []);
  assert.deepEqual(artIssues({ hook: '', rest: '' }), [], 'none asked for is fine: the brand background stays');
  assert.deepEqual(artIssues(undefined), []);
  for (const bad of ['a trading screen showing a chart', 'a desk with 3 monitors', 'a sign that says "HOLD"', 'a candlestick pattern on glass', 'a 50% drop']) {
    assert.equal(artIssues({ hook: bad, rest: REST }).length, 1, bad);
  }
  assert.match(artIssues({ hook: HOOK, rest: 'a calm sea '.repeat(40) })[0], /under 300 characters/);
});

test('reelIssues holds a Reel whose background asks for text', () => {
  const post = reel({ hook: 'a whiteboard covered in numbers', rest: REST });
  assert.ok(reelIssues(post).some((i) => /hook background asks for "numbers"/.test(i)));
  assert.ok(!reelIssues(reel({ hook: HOOK, rest: REST })).some((i) => /background/.test(i)));
});

test('the script\'s backgrounds are stored only when it asked for one, so older Reels read and fingerprint as before', async () => {
  const plain = reel();
  assert.equal(plain.reel?.art, undefined);
  assert.equal(reel({ hook: ' ', rest: '' }).reel?.art, undefined);
  const art = reel({ hook: ` ${HOOK} `, rest: REST });
  assert.deepEqual(art.reel?.art, { hook: { prompt: HOOK }, rest: { prompt: REST } });

  // The descriptions are in the fingerprint (the images aren't reproducible, like the voice); without them it's unchanged.
  const before = await reelFingerprint(plain);
  assert.notEqual(await reelFingerprint(art), before);
  const other = reel({ hook: HOOK, rest: 'an empty harbour at dawn' });
  assert.notEqual(await reelFingerprint(other), await reelFingerprint(art));
  // What the image was made from is bookkeeping, not part of the script.
  const made = structuredClone(art);
  Object.assign(made.reel!.art!.hook, { madeFrom: HOOK, url: 'https://x/y.jpg', file: 'out/a.jpg' });
  assert.equal(await reelFingerprint(made), await reelFingerprint(art));
});

test('the request asks Nano Banana for a 9:16 photo with the house look, and the image comes from the output, not a thought', async () => {
  let sent: { url: string; init: RequestInit } | undefined;
  const fetchFn = (async (url: string, init: RequestInit) => {
    sent = { url, init };
    return json(answer(photo()));
  }) as unknown as typeof fetch;
  const data = await makeImage(HOOK, 'hook', 'k', fetchFn);
  assert.deepEqual(data, photo());
  assert.match(sent!.url, /\/v1beta\/interactions$/);
  const headers = sent!.init.headers as Record<string, string>;
  assert.equal(headers['x-goog-api-key'], 'k');
  const body = JSON.parse(String(sent!.init.body));
  assert.equal(body.model, ART_MODEL);
  assert.equal(body.input, artPrompt(HOOK, 'hook'));
  assert.match(body.input, /^a lone trader's desk by a rain-streaked window at night\. Cinematic/);
  assert.match(body.input, /no text, letters, numbers/);
  assert.deepEqual(body.response_format, { type: 'image', aspect_ratio: '9:16', image_size: '2K', mime_type: 'image/jpeg' });
  assert.match(artPrompt(REST, 'rest'), /uncluttered/);
  assert.doesNotMatch(artPrompt(HOOK, 'hook'), /uncluttered/);

  assert.throws(() => imageFrom({ steps: [{ type: 'model_output', content: [{ type: 'text', text: 'I cannot draw that.' }] }] }), /no image: I cannot draw that/);
  await assert.rejects(makeImage(HOOK, 'hook', 'k', (async () => json({ error: { message: 'quota' } }, 429)) as unknown as typeof fetch), /failed \(429\).*quota/);
});

test('with no key, or when making one fails, the Reel keeps the brand background and says why', async () => {
  const post = reel({ hook: HOOK, rest: REST });
  assert.deepEqual(await reelBackdrops(WEEK, post, { make: true }), {});
  assert.match(post.reel!.art!.hook.note!, /no GEMINI_API_KEY/);

  const failing = reel({ hook: HOOK, rest: REST });
  const out = await reelBackdrops(WEEK, failing, { make: true, key: 'k', fetchFn: (async () => json({ error: 'down' }, 500)) as unknown as typeof fetch });
  assert.deepEqual(out, {});
  assert.match(failing.reel!.art!.rest.note!, /couldn't be made \(Nano Banana failed \(500\)/);
  assert.equal(failing.reel!.art!.rest.madeFrom, undefined);
});

test('an image is made once and kept: a later take reuses it until its description changes', { skip: !hasFfmpeg() && 'needs ffmpeg' }, async () => {
  const dir = path.join('out', 'instagram', WEEK);
  try {
    const post = reel({ hook: HOOK, rest: REST });
    let calls = 0;
    const fetchFn = (async () => {
      calls++;
      return json(answer(photo()));
    }) as unknown as typeof fetch;
    const made = await reelBackdrops(WEEK, post, { make: true, key: 'k', fetchFn });
    assert.equal(calls, 2);
    assert.match(made.hook!, /^data:image\/jpeg;base64,/);
    const hook = post.reel!.art!.hook;
    assert.equal(hook.madeFrom, HOOK);
    assert.equal(hook.note, undefined);
    // Cropped to the Reel's frame.
    const fitted = jpeg.decode(fs.readFileSync(hook.file!));
    assert.deepEqual([fitted.width, fitted.height], [1080, 1920]);

    // A later take (or the cover of a kept one) uses the kept images and makes nothing.
    const again = await reelBackdrops(WEEK, post, { make: true, key: 'k', fetchFn });
    assert.equal(calls, 2);
    assert.equal(again.hook, made.hook);
    assert.equal(backdropFor(again, 0), again.hook);
    assert.equal(backdropFor(again, 3), again.rest);

    // A changed description makes a new image, only for that one; without `make` it's left out.
    post.reel!.art!.rest.prompt = 'an empty harbour at dawn';
    assert.deepEqual(Object.keys(await reelBackdrops(WEEK, post, { make: false, fetchFn })), ['hook']);
    await reelBackdrops(WEEK, post, { make: true, key: 'k', fetchFn });
    assert.equal(calls, 3);
    assert.equal(post.reel!.art!.rest.madeFrom, 'an empty harbour at dawn');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a frame with a background draws it under the slide, darker behind every scene but the hook', async () => {
  const post = reel();
  const dot = `data:image/jpeg;base64,${photo().toString('base64')}`;
  const photos = (svg: string) => svg.split('data:image/jpeg').length - 1;
  assert.equal(photos(await reelFrameSvg(post, scenes[0], '', dot)), 1);
  assert.equal(photos(await reelFrameSvg(post, scenes[0], '')), 0);
  const timed = (scene: ReelScene): TimedScene => ({ scene, len: 4, spoken: 3.5, chunks: [0], words: [] });
  const scrimTop = (svg: string) => /stop-color="rgba\(5,12,21,(0\.\d+)\)"/.exec(svg)?.[1];
  const hook = await reelMotionFrameSvg(post, timed(scenes[0]), 0, 1, dot);
  const rest = await reelMotionFrameSvg(post, timed(scenes[1]), 1, 1, dot);
  assert.equal(scrimTop(hook), '0.72');
  assert.equal(scrimTop(rest), '0.84');
});

test('a kept background whose download breaks halfway is left out, not a failed preview', async () => {
  const post = reel({ hook: HOOK, rest: REST });
  Object.assign(post.reel!.art!.hook, { madeFrom: HOOK, url: 'https://r2.example/hook.jpg' });
  const fetchFn = (async () => ({ ok: true, arrayBuffer: () => Promise.reject(new Error('socket hang up')) })) as unknown as typeof fetch;
  assert.deepEqual(await reelBackdrops(WEEK, post, { make: false, fetchFn }), {});
});

test('a background whose upload fails is not kept, so the next take makes and uploads it again', { skip: !hasFfmpeg() && 'needs ffmpeg' }, async (t) => {
  const dir = path.join('out', 'instagram', WEEK);
  t.mock.method(storageService, 'upload', async () => {
    throw new Error('R2 down');
  });
  try {
    const post = reel({ hook: HOOK, rest: REST });
    const fetchFn = (async () => json(answer(photo()))) as unknown as typeof fetch;
    assert.deepEqual(await reelBackdrops(WEEK, post, { make: true, live: true, key: 'k', fetchFn }), {});
    const hook = post.reel!.art!.hook;
    assert.equal(hook.madeFrom, undefined);
    assert.equal(hook.file, undefined);
    assert.match(hook.note!, /R2 down/);
    // The take was recorded on the plain background, so its cover must be too.
    assert.deepEqual(await reelBackdrops(WEEK, post, { make: false, fetchFn }), {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a background made on a dry run is uploaded when a live run uses it, so later runs can find it', { skip: !hasFfmpeg() && 'needs ffmpeg' }, async (t) => {
  const dir = path.join('out', 'instagram', WEEK);
  const uploads: string[] = [];
  t.mock.method(storageService, 'upload', async (key: string) => {
    uploads.push(key);
    return `https://r2.example/${key}`;
  });
  try {
    const post = reel({ hook: HOOK, rest: REST });
    const fetchFn = (async () => json(answer(photo()))) as unknown as typeof fetch;
    await reelBackdrops(WEEK, post, { make: true, live: false, key: 'k', fetchFn });
    assert.equal(post.reel!.art!.hook.url, undefined);
    assert.equal(uploads.length, 0);
    // A live run reuses it (nothing is made again), and puts it on R2 on the way: for a new take or a kept dry-run take.
    const live = await reelBackdrops(WEEK, post, { make: false, live: true, fetchFn });
    assert.deepEqual(Object.keys(live), ['hook', 'rest']);
    assert.equal(uploads.length, 2);
    assert.match(post.reel!.art!.hook.url!, /^https:\/\/r2\.example\/instagram\/TEST-reel-art\/2026-W48-fri\/reel-art-hook-/);
    await reelBackdrops(WEEK, post, { make: true, live: true, fetchFn });
    assert.equal(uploads.length, 2, 'already on R2: not uploaded again');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the background rules QA uses load without configuration, so credential-free commands (ig:reshare) still run', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/instagram/reel-art-rules.ts'), 'utf8');
  assert.deepEqual(src.match(/^import .*$/gm) ?? [], []);
  const qa = fs.readFileSync(path.join(__dirname, '../src/instagram/qa.ts'), 'utf8');
  assert.doesNotMatch(qa, /from '\.\/reel-art'/);
});

test('a kept take whose background can\'t be uploaded stops going live (to retry), and keeps its image', { skip: !hasFfmpeg() && 'needs ffmpeg' }, async (t) => {
  const dir = path.join('out', 'instagram', WEEK);
  try {
    const post = reel({ hook: HOOK, rest: REST });
    const fetchFn = (async () => json(answer(photo()))) as unknown as typeof fetch;
    await reelBackdrops(WEEK, post, { make: true, live: false, key: 'k', fetchFn });
    const upload = t.mock.method(storageService, 'upload', async () => {
      throw new Error('R2 down');
    });
    // The take was recorded with the photo, so its cover can't quietly go plain.
    await assert.rejects(reelBackdrops(WEEK, post, { make: false, live: true, fetchFn }), /couldn't upload the Reel's hook background.*R2 down/);
    assert.equal(post.reel!.art!.hook.madeFrom, HOOK);
    upload.mock.restore();
    t.mock.method(storageService, 'upload', async (key: string) => `https://r2.example/${key}`);
    assert.deepEqual(Object.keys(await reelBackdrops(WEEK, post, { make: false, live: true, fetchFn })), ['hook', 'rest']);
    assert.ok(post.reel!.art!.hook.url);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a new take recorded without a kept background forgets it, so a later cover can\'t use it', async () => {
  const post = reel({ hook: HOOK, rest: REST });
  Object.assign(post.reel!.art!.hook, { madeFrom: HOOK, url: 'https://r2.example/hook.jpg' });
  const down = (async () => new Response('', { status: 503 })) as unknown as typeof fetch;
  assert.deepEqual(await reelBackdrops(WEEK, post, { make: true, fetchFn: down }), {}); // no key, image unreachable
  assert.equal(post.reel!.art!.hook.madeFrom, undefined);
  assert.equal(post.reel!.art!.hook.url, undefined);
  // R2 answers again later: the unchanged take's cover stays plain, like its video.
  const up = (async () => new Response(photo())) as unknown as typeof fetch;
  assert.deepEqual(await reelBackdrops(WEEK, post, { make: false, fetchFn: up }), {});
});

test('an edit the fingerprint ignores (a full stop, spaces) keeps the background, as it keeps the take', async () => {
  const dir = path.join('out', 'instagram', WEEK);
  try {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'kept-hook.jpg');
    fs.writeFileSync(file, photo());
    const post = reel({ hook: HOOK, rest: REST });
    Object.assign(post.reel!.art!.hook, { madeFrom: HOOK, file });
    const before = await reelFingerprint(post);
    post.reel!.art!.hook.prompt = `  ${HOOK}.  `;
    assert.equal(await reelFingerprint(post), before);
    assert.deepEqual(Object.keys(await reelBackdrops(WEEK, post, { make: false })), ['hook']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
