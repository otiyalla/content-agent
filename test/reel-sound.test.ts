import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { WHOOSH_PEAK, loadKit, pickTrack, soundMix, soundSignature } from '../src/instagram/reel-sound';
import { SFX_LIBRARY, makeSfx } from '../src/instagram/reel-sfx';
import { BEDS, MUSIC_MODEL, audioFrom, makeMusic, musicRequest, seconds } from '../src/instagram/reel-music';
import { Motion, countTicks, countTo, encode, reelSoundCues, wordStarts, chunkStarts, type TimedScene } from '../src/instagram/reel';
import type { CalendarPost } from '../src/instagram/types';

// Phase 2 (sound): the music bed and effects come from a fixed kit in assets/reel-audio. Only the effects
// generator test runs ffmpeg, and it's skipped where ffmpeg isn't installed.

function hasFfmpeg(): boolean {
  try {
    execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function kitDir(files: Record<string, string> = { 'music/a.mp3': 'A', 'music/b.mp3': 'B', 'sfx/whoosh.wav': 'W', 'sfx/pop.wav': 'P', 'sfx/hit.wav': 'H' }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reel-kit-'));
  for (const [f, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), body);
  }
  fs.writeFileSync(path.join(dir, 'kit.json'), JSON.stringify({
    music: [{ id: 'a', file: 'music/a.mp3' }, { id: 'b', file: 'music/b.mp3' }],
    sfx: { whoosh: 'sfx/whoosh.wav', pop: 'sfx/pop.wav', hit: 'sfx/hit.wav' },
  }));
  return dir;
}

test('no kit means voice only; a kit naming a missing file is an error', () => {
  assert.equal(loadKit(fs.mkdtempSync(path.join(os.tmpdir(), 'no-kit-'))), null);
  const none = soundMix({ kit: null, seed: 'x', voice: '[voice]', first: 3, total: 10, cues: [{ kind: 'pop', at: 1 }] });
  assert.deepEqual(none, { inputs: [], filters: ['[voice]anull[mix]'], out: '[mix]' });
  assert.equal(soundSignature(null, 'x'), null);
  const broken = kitDir({ 'music/a.mp3': 'A' });
  assert.throws(() => loadKit(broken), /missing/);
});

test('a Reel always gets the same track, and tracks are shared out', () => {
  const kit = loadKit(kitDir())!;
  assert.equal(pickTrack(kit, '2026-W48-mon')!.id, pickTrack(kit, '2026-W48-mon')!.id);
  const picked = new Set(Array.from({ length: 20 }, (_, i) => pickTrack(kit, `post-${i}`)!.id));
  assert.equal(picked.size, 2);
});

test('the mix ducks the bed under the voice and places each effect', () => {
  const kit = loadKit(kitDir())!;
  const m = soundMix({ kit, seed: 'x', voice: '[voice]', first: 6, total: 30, cues: [{ kind: 'whoosh', at: 4.88 }, { kind: 'hit', at: 7.2 }, { kind: 'whoosh', at: 9.5 }, { kind: 'pop', at: 29.99 }] });
  // The bed and one input per kind used (whoosh, hit); the pop is past the end.
  assert.equal(m.inputs.filter((a) => a === '-i').length, 3);
  assert.ok(m.inputs.includes('-stream_loop'));
  const graph = m.filters.join(';');
  assert.match(graph, /\[6:a\].*loudnorm=I=-27/); // the bed is the first new input
  assert.match(graph, /\[music\]\[key\]sidechaincompress/);
  assert.match(graph, /\[7:a\].*volume=-13dB,asplit=2\[whoosh0\]\[whoosh1\]/); // one whoosh, split per cue
  assert.match(graph, /\[whoosh0\]adelay=4880:all=1/);
  assert.match(graph, /\[whoosh1\]adelay=9500:all=1/);
  assert.match(graph, /\[8:a\].*volume=-11dB\[hit0\]/);
  assert.match(graph, /\[hit0\]adelay=7200:all=1/);
  assert.match(graph, /amix=inputs=5:normalize=0:duration=longest\[mix\]$/);
});

test('a change to a kit file changes the signature (and so the fingerprint)', () => {
  const dir = kitDir();
  const before = JSON.stringify(soundSignature(loadKit(dir), 'x'));
  const track = pickTrack(loadKit(dir)!, 'x')!;
  fs.writeFileSync(path.join(dir, track.file), 'remastered');
  // File hashes are cached per path for the life of the process, so read the change through a fresh copy.
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'reel-kit-copy-'));
  fs.cpSync(dir, copy, { recursive: true });
  assert.notEqual(JSON.stringify(soundSignature(loadKit(copy), 'x')), before);
});

test('effects land on the picture: a whoosh per cut, a pop per card, a hit per big number, none on the hook', () => {
  const slides = [
    { layout: 'cover', kicker: 'Risk math', title: 'A **50%** loss', stat: '', body: '', items: [] },
    { layout: 'stat', kicker: '', title: 'To recover from a 10% loss', stat: '+11.1%', body: '', items: [] },
    { layout: 'point', kicker: '', title: 'Same 10 losses', stat: '', body: '', items: [] },
  ] as unknown as CalendarPost['slides'];
  const scenes = [
    { slide: 0, say: 'A 50% loss needs a 100% gain.', cards: [{ label: 'x', value: '50%' }] },
    { slide: 1, say: "Lose 10%, and that's 11.1% to get back.", cards: [] },
    { slide: 2, say: 'At 1% risk about 9.6%. At 5% risk about 40%.', cards: [{ label: '1%', value: '−9.6%' }, { label: '5%', value: '−40%' }] },
  ];
  const timed: TimedScene[] = scenes.map((scene) => {
    const spoken = scene.say.split(' ').length * 0.35;
    return { scene, len: spoken + 0.2, spoken, chunks: chunkStarts(scene.say, spoken, null).starts, words: wordStarts(scene.say, spoken, null) };
  });
  const starts = [0, timed[0].len, timed[0].len + timed[1].len];
  const cues = reelSoundCues({ slides }, timed, starts);
  assert.deepEqual(cues.filter((c) => c.kind !== 'tick').map((c) => c.kind).sort(), ['hit', 'pop', 'pop', 'whoosh', 'whoosh']);
  assert.ok(cues.every((c, i) => i === 0 || c.at >= cues[i - 1].at));
  const hit = cues.find((c) => c.kind === 'hit')!;
  assert.ok(hit.at > starts[1] && hit.at < starts[2]);
  // The stat counts up in scene 2, so its ticks come before its hit; the hook's figure doesn't tick.
  const ticks = cues.filter((c) => c.kind === 'tick');
  assert.ok(ticks.length >= 3, `${ticks.length} ticks`);
  assert.ok(ticks.every((c) => c.at > starts[1] && c.at < hit.at));
  // Each whoosh starts early by its own rise, so it peaks on the cut.
  const whooshes = cues.filter((c) => c.kind === 'whoosh').map((c) => +(c.at + WHOOSH_PEAK).toFixed(6));
  assert.deepEqual(whooshes, [+starts[1].toFixed(6), +starts[2].toFixed(6)]);
});

test('the effects are made by ffmpeg, listed in kit.json beside any music, and come out the same every time', { skip: !hasFfmpeg() && 'needs ffmpeg' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reel-sfx-'));
  fs.writeFileSync(path.join(dir, 'kit.json'), JSON.stringify({ music: [{ id: 'bed', file: 'bed.mp3' }] }));
  fs.writeFileSync(path.join(dir, 'bed.mp3'), 'B');
  makeSfx(dir);
  const kit = loadKit(dir)!;
  assert.deepEqual(kit.music.map((t) => t.id), ['bed']);
  assert.deepEqual(Object.keys(kit.sfx).sort(), ['hit', 'pop', 'tick', 'whoosh']);
  const sig = JSON.stringify(soundSignature(kit, 'x'));
  for (const file of Object.values(kit.sfx)) assert.ok(fs.statSync(path.join(dir, file!)).size > 10_000);
  // The library is made too, listed apart from the effects in use, and every sound is there.
  const lib = JSON.parse(fs.readFileSync(path.join(dir, 'kit.json'), 'utf8')).sfxLibrary as { id: string; file: string }[];
  assert.deepEqual(lib.map((t) => t.id).sort(), Object.keys(SFX_LIBRARY).sort());
  for (const t of lib) assert.ok(fs.statSync(path.join(dir, t.file)).size > 2_000, t.id);
  // A library file whose recipe is gone is removed on the next run.
  fs.writeFileSync(path.join(dir, 'sfx-library', 'old-name.wav'), 'x');
  const again = fs.mkdtempSync(path.join(os.tmpdir(), 'reel-sfx-'));
  fs.cpSync(dir, again, { recursive: true });
  makeSfx(again);
  assert.equal(JSON.stringify(soundSignature(loadKit(again), 'x')), sig);
  assert.equal(fs.existsSync(path.join(again, 'sfx-library', 'old-name.wav')), false);
});

test('music beds: the request carries the bed rules, audio comes out of the response, and a bed already in the kit is skipped', async () => {
  const req = musicRequest(BEDS[0]);
  assert.equal(req.model, MUSIC_MODEL);
  assert.match(req.input, /Instrumental only, no vocals/);
  assert.match(req.input, /92 BPM/);

  const mp3 = Buffer.from('ID3fake-audio');
  const response = { steps: [{ type: 'thought', content: [] }, { type: 'model_output', content: [{ type: 'text', text: 'Intro' }, { type: 'audio', mime_type: 'audio/mpeg', data: mp3.toString('base64') }] }] };
  assert.deepEqual(audioFrom(response).data, mp3);
  assert.throws(() => audioFrom({ steps: [{ type: 'model_output', content: [{ type: 'text', text: 'blocked' }] }] }), /no audio: blocked/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reel-music-'));
  fs.writeFileSync(path.join(dir, 'kit.json'), JSON.stringify({ music: [], sfx: { pop: 'sfx-pop.wav' } }));
  fs.writeFileSync(path.join(dir, 'sfx-pop.wav'), 'P');
  const calls: string[] = [];
  const fetchFn = (async (_url: string, init: { body: string; headers: Record<string, string> }) => {
    calls.push(JSON.parse(init.body).input);
    assert.equal(init.headers['x-goog-api-key'], 'k');
    return { ok: true, status: 200, json: async () => response };
  }) as unknown as typeof fetch;
  const made = await makeMusic({ key: 'k', dir, fetchFn });
  assert.deepEqual(made.map((t) => t.id), BEDS.map((b) => b.id));
  const kit = loadKit(dir)!;
  assert.deepEqual(kit.sfx, { pop: 'sfx-pop.wav' });
  assert.equal(kit.music.length, BEDS.length);
  assert.ok(kit.music.every((t) => t.file.endsWith('.mp3') && t.source?.includes(MUSIC_MODEL)));
  const library = BEDS.filter((b) => b.active === false).map((b) => b.id).sort();
  assert.ok(library.length > 0);
  assert.deepEqual(kit.music.filter((t) => t.active === false).map((t) => t.id).sort(), library);

  assert.deepEqual(await makeMusic({ key: 'k', dir, fetchFn }), []);
  assert.deepEqual((await makeMusic({ key: 'k', dir, fetchFn, force: ['drive'] })).map((t) => t.id), ['drive']);
  assert.equal(calls.length, BEDS.length + 1);
  assert.equal(loadKit(dir)!.music.length, BEDS.length);
});

test('library beds never get picked, so adding them leaves every Reel on the bed it had', () => {
  const dir = kitDir();
  const before = loadKit(dir)!;
  const seeds = Array.from({ length: 40 }, (_, i) => `2026-W${i}-mon`);
  const picks = seeds.map((s) => pickTrack(before, s)?.id);
  const withLibrary = { ...before, music: [...before.music, { id: 'calm', file: 'music/a.mp3', active: false }, { id: 'grit', file: 'music/b.mp3', active: false }] };
  assert.deepEqual(seeds.map((s) => pickTrack(withLibrary, s)?.id), picks);
  assert.equal(pickTrack({ ...before, music: [{ id: 'calm', file: 'music/a.mp3', active: false }] }, 'x'), undefined);
});

// Review fixes.

const fakeLyria = (calls: string[] = []) =>
  (async (_url: string, init: { body: string }) => {
    calls.push(JSON.parse(init.body).input);
    return { ok: true, status: 200, json: async () => ({ steps: [{ type: 'model_output', content: [{ type: 'audio', mime_type: 'audio/mpeg', data: Buffer.from('ID3x').toString('base64') }] }] }) };
  }) as unknown as typeof fetch;

test('regenerating a bed keeps it in rotation if it was switched on by hand, and an unknown bed name is refused', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reel-music-'));
  await makeMusic({ key: 'k', dir, fetchFn: fakeLyria() });
  const manifest = path.join(dir, 'kit.json');
  const kit = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  kit.music.find((t: { id: string }) => t.id === 'calm').active = true;
  fs.writeFileSync(manifest, JSON.stringify(kit));
  await makeMusic({ key: 'k', dir, fetchFn: fakeLyria(), force: ['calm'] });
  assert.notEqual(loadKit(dir)!.music.find((t) => t.id === 'calm')!.active, false);
  // A library bed that was never switched on stays in the library.
  await makeMusic({ key: 'k', dir, fetchFn: fakeLyria(), force: ['grit'] });
  assert.equal(loadKit(dir)!.music.find((t) => t.id === 'grit')!.active, false);

  const calls: string[] = [];
  await assert.rejects(makeMusic({ key: 'k', dir, fetchFn: fakeLyria(calls), force: ['fcous'] }), /No bed called fcous\. The beds are: focus/);
  assert.equal(calls.length, 0);
});

test('a missing library bed is left out with a warning; a missing bed in rotation still stops the Reel', () => {
  const dir = kitDir();
  const manifest = path.join(dir, 'kit.json');
  const kit = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  kit.music.push({ id: 'gone', file: 'music/gone.mp3', active: false });
  fs.writeFileSync(manifest, JSON.stringify(kit));
  const warn = console.warn;
  const warned: string[] = [];
  console.warn = (m: string) => warned.push(m);
  try {
    assert.deepEqual(loadKit(dir)!.music.map((t) => t.id), ['a', 'b']);
  } finally {
    console.warn = warn;
  }
  assert.match(warned.join(' '), /library bed gone/);
  kit.music.push({ id: 'gone2', file: 'music/gone2.mp3' });
  fs.writeFileSync(manifest, JSON.stringify(kit));
  assert.throws(() => loadKit(dir), /gone2\.mp3 is listed in kit\.json but missing/);
});

test('on a very short scene every card still lands before the cut, and its pop plays with it', () => {
  const slides = [
    { layout: 'cover', kicker: '', title: 'Hook', stat: '', body: '', items: [] },
    { layout: 'stat', kicker: '', title: 'x', stat: '+11.1%', body: '', items: [] },
    { layout: 'point', kicker: '', title: 'y', stat: '', body: '', items: [] },
  ] as unknown as CalendarPost['slides'];
  // Scene 2 is the shortest QA allows and never says its card values: their fixed beats (0.6 s, 1.1 s) would
  // put the second card after the 1.08 s scene has cut away.
  const scenes = [
    { slide: 0, say: 'Hook line here.', cards: [] },
    { slide: 1, say: 'Lose ten percent.', cards: [{ label: 'a', value: '−9.6%' }, { label: 'b', value: '−40%' }] },
    { slide: 2, say: 'The end of it all.', cards: [] },
  ];
  const lens = [1.5, 1.08, 2];
  const timed: TimedScene[] = scenes.map((scene, i) => ({ scene, len: lens[i], spoken: lens[i] - 0.18, chunks: chunkStarts(scene.say, lens[i] - 0.18, null).starts, words: wordStarts(scene.say, lens[i] - 0.18, null) }));
  const m = new Motion(0, lens[1]);
  const at = [m.cardAt('−9.6%', 0), m.cardAt('−40%', 1)];
  assert.ok(at[0] < at[1] && at[1] < lens[1] - 0.3, `cards at ${at}`);
  // A long scene keeps the fixed beats.
  assert.deepEqual([new Motion(0, 6).cardAt('x', 0), new Motion(0, 6).cardAt('x', 1)], [0.6, 1.1]);

  const starts = [0, 1.5, 2.58];
  const cues = reelSoundCues({ slides }, timed, starts);
  assert.deepEqual(cues.filter((c) => c.kind !== 'tick').map((c) => c.kind).sort(), ['hit', 'pop', 'pop', 'whoosh', 'whoosh']);
  assert.ok(cues.filter((c) => c.kind !== 'whoosh').every((c) => c.at < starts[2]));
});

test('a missing library bed warns once a run, not once a Reel', () => {
  const dir = kitDir();
  const manifest = path.join(dir, 'kit.json');
  const kit = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  kit.music.push({ id: 'gone', file: 'music/gone.mp3', active: false });
  fs.writeFileSync(manifest, JSON.stringify(kit));
  const warn = console.warn;
  const warned: string[] = [];
  console.warn = (msg: string) => warned.push(msg);
  try {
    for (let i = 0; i < 3; i++) loadKit(dir);
  } finally {
    console.warn = warn;
  }
  assert.equal(warned.length, 1);
});

test('a Lyria answer cut off by the timeout says it timed out, not "no audio"', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reel-music-'));
  const fetchFn = (async () => ({
    ok: true,
    status: 200,
    json: async () => {
      throw Object.assign(new Error('aborted'), { name: 'TimeoutError' });
    },
  })) as unknown as typeof fetch;
  await assert.rejects(makeMusic({ key: 'k', dir, fetchFn }), /took more than 180s on "focus"/);
});

test('encode fails with ffmpeg\'s error instead of hanging when ffmpeg dies, and removes the cut-short file', { skip: !hasFfmpeg() && 'needs ffmpeg', timeout: 20_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reel-encode-'));
  const out = path.join(dir, 'x.mp4');
  const frame = Buffer.alloc(1080 * 1920 * 4);
  async function* many() {
    for (let i = 0; i < 300; i++) yield frame;
  }
  // A filter graph ffmpeg rejects at startup, while the first 8 MB frame is still waiting on the pipe.
  await assert.rejects(encode(['-filter_complex', 'nosuchfilter[x]', '-map', '[x]', out], many(), out), /ffmpeg failed/);
  assert.equal(fs.existsSync(out), false);

  // A frame that can't be drawn stops ffmpeg and leaves no file behind.
  async function* broken() {
    yield frame;
    yield frame;
    throw new Error('satori broke');
  }
  await assert.rejects(encode(['-c:v', 'libx264', '-pix_fmt', 'yuv420p', out], broken(), out), /satori broke/);
  assert.equal(fs.existsSync(out), false);
});

test('a bed\'s length is read with ffmpeg alone', { skip: !hasFfmpeg() && 'needs ffmpeg' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reel-len-'));
  const file = path.join(dir, 'tone.wav');
  execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=d=2.5', file]);
  assert.equal(seconds(file), 2.5);
  assert.equal(seconds(path.join(dir, 'none.wav')), undefined);
});

test('a counting figure ticks as the number on screen steps up, slowing into the landing', () => {
  const said = (x: string) => (x === '+11.1%' ? 3.1 : undefined);
  const ticks = countTicks('+11.1%', new Motion(0, 4, false, said));
  const lands = new Motion(0, 4, false, said).statLands('+11.1%');
  assert.ok(ticks.length >= 8 && ticks.length <= 12, `${ticks.length} ticks`);
  assert.ok(ticks.every((t) => t > 0 && t < lands - 0.05), 'all before the hit');
  // Gaps grow: quick at the start, spread out near the landing.
  const gaps = ticks.slice(1).map((t, i) => t - ticks[i]);
  assert.ok(gaps[gaps.length - 1] > gaps[0] * 1.5, `gaps ${gaps.map((g) => g.toFixed(2))}`);
  assert.ok(gaps.every((g) => g >= 0.06 - 1e-9), 'never a buzz');
  // Every tick is on a frame where the number shown has changed since the tick before.
  const shownAt = (t: number) => countTo('+11.1%', new Motion(t, 4, false, said).counting('+11.1%'));
  assert.ok(ticks.every((t, i) => i === 0 || shownAt(t) !== shownAt(ticks[i - 1])));
  // A small whole number ticks once per value; a figure that doesn't count doesn't tick.
  assert.equal(countTicks('3x', new Motion(0, 3, false, () => 1.5)).length, 3);
  assert.deepEqual(countTicks('2:1', new Motion(0, 3)), []);
  // A quick roll still keeps its ticks apart.
  const quick = countTicks('+42.9%', new Motion(0, 3));
  assert.ok(quick.slice(1).every((t, i) => t - quick[i] >= 0.06 - 1e-9));
});

test('the count-up the ticks follow is the one drawn: done in the hook, rolling elsewhere', () => {
  assert.equal(new Motion(0, 4, true).counting('+11.1%'), 1);
  const m = new Motion(0.5, 4, false, (x) => (x === '+11.1%' ? 3.1 : undefined));
  assert.ok(m.counting('+11.1%') > 0 && m.counting('+11.1%') < 1);
  assert.equal(new Motion(3.2, 4, false, (x) => (x === '+11.1%' ? 3.1 : undefined)).counting('+11.1%'), 1);
});

test('a figure said right at the cut still rolls up, and its ticks, picture and hit land together', () => {
  const said = (x: string) => (x === '+11.1%' ? 0.08 : undefined);
  const scene = new Motion(0, 3, false, said);
  const lands = scene.statLands('+11.1%');
  assert.ok(lands >= 0.47 - 1e-9, `lands at ${lands}`);
  assert.equal(scene.at(lands).counting('+11.1%'), 1);
  assert.ok(scene.at(lands - 0.05).counting('+11.1%') < 1, 'still rolling just before the hit');
  const ticks = countTicks('+11.1%', scene);
  assert.ok(ticks.length >= 3 && ticks.every((t) => t < lands), `${ticks}`);
  assert.deepEqual(countTicks('+11.1%', new Motion(0, 3, true, said)), [], 'the hook has landed already');
});
