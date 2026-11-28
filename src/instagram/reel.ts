import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import satori from 'satori';
import { Resvg } from '@resvg/resvg-js';
import jpeg from 'jpeg-js';
import { env } from '../config/env';
import { storageService } from '../services/storage.service';
import { COLORS, HANDLE, Z_MARK_DATA_URI, loadFonts } from './brand';
import { drawableText, normalizeSlide } from './qa';
import type { CalendarPost, ReelScene, ReelVideo, Slide } from './types';

// ---------------------------------------------------------------------------
// Renders a Reel: each scene is one carousel slide laid out for 9:16, with the
// script spoken by an AI voice (OpenAI TTS) and burned-in captions timed to the
// words (Whisper word timestamps). ffmpeg assembles the MP4 to Instagram's
// Reels spec: H.264 High, yuv420p, 30 fps, AAC 48 kHz, moov atom first.
//
// Everything important sits between y≈240 and y≈1500: Instagram covers the
// top ~220px with its header and the bottom ~420px with the caption and buttons
// (the right edge too, where the like/comment/share column is).
//
// The voice is not deterministic: every take sounds a little different. So the
// approval flow fingerprints what *can* be reproduced (the script, the frames,
// the voice settings: reelFingerprint), renders the video once, and keeps that
// take (post.reel.video). Only a change to the fingerprint makes a new take,
// and that sends a fresh preview with the usual 3-hour hold.
// ---------------------------------------------------------------------------

const W = 1080;
const H = 1920;
const FPS = 30;
const FADE = 0.3; // crossfade between scenes, seconds

/** The owner's voice: "ash" (a brighter male voice), read lively. Chosen 28 Nov 2026 over "onyx" and "coral". */
export const REEL_VOICE = {
  model: 'gpt-4o-mini-tts',
  voice: 'ash',
  instructions:
    'An upbeat, energetic trading coach on a short social video. Bright, punchy and engaged, smiling while speaking, with real ' +
    'enthusiasm and a lift on the key numbers, as if sharing something genuinely surprising. Brisk pace, varied intonation, ' +
    'crisp emphasis on each percentage. Friendly and confident, never shouty or salesy. Read numbers naturally.',
  tempo: 1.06, // a touch faster, same pitch
  gap: 0.18, // pause after each scene's line, seconds
} as const;

// Bump when the look or the assembly changes, so existing Reels get a fresh preview.
const REEL_RENDERER = 'reel-v1 1080x1920 30fps push-in fade0.3 loudnorm-14';

// ---------------------------------------------------------------------------
// Captions
// ---------------------------------------------------------------------------

// About two lines in the caption box. reelLayoutIssues measures the rest.
const MAX_CAPTION_CHARS = 40;

/**
 * Caption chunks of up to 5 words (6 if that ends the sentence) and MAX_CAPTION_CHARS; sentence ends always
 * break, commas after 2+ words.
 */
export function captionChunks(text: string): Array<{ text: string; from: number }> {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const out: Array<{ text: string; from: number }> = [];
  let cur: string[] = [];
  let from = 0;
  words.forEach((w, i) => {
    if (cur.length && `${cur.join(' ')} ${w}`.length > MAX_CAPTION_CHARS) {
      out.push({ text: cur.join(' '), from });
      cur = [];
      from = i;
    }
    cur.push(w);
    const next = words[i + 1] ?? '';
    const full = cur.length >= 6 || (cur.length >= 5 && !/[.!?]$/.test(next));
    if (/[.!?]$/.test(w) || (/,$/.test(w) && cur.length >= 2) || full) {
      out.push({ text: cur.join(' '), from });
      cur = [];
      from = i + 1;
    }
  });
  if (cur.length) out.push({ text: cur.join(' '), from });
  return out;
}

/**
 * A word as comparable pieces: lower case, split at anything that isn't a letter or digit. Whisper writes "10,000"
 * as "10" "000", "11.1%" as "11" "1" and "%" as an empty word; splitting both sides the same way lines them up.
 */
export const pieces = (word: string) => word.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** A heard word piece and when it starts, in seconds. */
export interface Heard {
  text: string;
  start: number;
}

/**
 * When each caption chunk starts, in seconds from the start of the line: when its first word is heard, matched
 * piece by piece (a short look-ahead skips a word the voice or Whisper said differently). A chunk whose first
 * word can't be found is placed by its share of the characters.
 */
export function chunkStarts(text: string, spoken: number, heard: Heard[] | null): { starts: number[]; aligned: boolean; missed: string[] } {
  const parts = captionChunks(text);
  const words = text.trim().split(/\s+/).filter(Boolean);
  const chars = parts.reduce((sum, p) => sum + p.text.length, 0);
  // Fallback: each chunk's share of the characters.
  const byLength: number[] = [];
  let acc = 0;
  for (const p of parts) {
    byLength.push(acc);
    acc += (spoken * p.text.length) / chars;
  }
  if (!heard?.length) return { starts: byLength, aligned: false, missed: [] };

  // Time of each script word's first piece, where it was heard.
  const at: Array<number | undefined> = [];
  let j = 0;
  for (const w of words) {
    let first: number | undefined;
    for (const piece of pieces(w)) {
      const k = heard.slice(j, j + 4).findIndex((hp) => hp.text === piece);
      if (k < 0) continue;
      first ??= heard[j + k].start;
      j += k + 1;
    }
    at.push(first);
  }
  const missed: string[] = [];
  const starts = parts.map((p, i) => {
    if (!p.from) return 0;
    const t = at[p.from];
    if (t === undefined) missed.push(words[p.from]);
    return t === undefined ? byLength[i] : Math.max(0, t - 0.08); // a caption appears just before its first word
  });
  // Never out of order, never shorter than a moment, and the last caption shows for at least the line's last 0.4s.
  for (let i = 1; i < starts.length; i++) starts[i] = Math.max(starts[i], starts[i - 1] + 0.25);
  for (let i = starts.length - 1; i >= 1; i--) starts[i] = Math.min(starts[i], i === starts.length - 1 ? Math.max(0, spoken - 0.4) : starts[i + 1] - 0.25);
  for (let i = 1; i < starts.length; i++) starts[i] = Math.max(starts[i], starts[i - 1] + 0.04); // squeezed lines keep their order
  return { starts, aligned: missed.length === 0, missed };
}

// ---------------------------------------------------------------------------
// Frames
// ---------------------------------------------------------------------------

type Style = Record<string, string | number>;
interface El {
  type: string;
  props: Record<string, unknown>;
}
type Child = El | string | Array<El | string> | undefined;
const h = (type: string, style: Style, children?: Child, extra: Record<string, unknown> = {}): El => ({ type, props: { style, children, ...extra } });
const div = (style: Style, children?: Child) => h('div', { display: 'flex', ...style }, children);
const img = (src: string, size: number) => h('img', { width: size, height: size }, undefined, { src, width: size, height: size });

const sign = (w: string) => (/^[−-]/.test(w.trim()) ? COLORS.loss : COLORS.teal);
const plain = (s: string) => s.replace(/\*\*/g, '');

/** "**x**" → accent runs, as word-level flex items (satori has no mixed inline runs). */
function rich(text: string, accent: (word: string) => string, base: string = COLORS.text): Child {
  const tokens: Array<{ text: string; hl: boolean }> = [];
  for (const part of text.split(/(\*\*[^*]+\*\*)/g).filter(Boolean)) {
    const hl = part.startsWith('**') && part.endsWith('**');
    for (const w of (hl ? part.slice(2, -2) : part).split(/\s+/).filter(Boolean)) tokens.push({ text: w, hl });
  }
  return tokens.map((t) => h('span', { color: t.hl ? accent(t.text) : base, marginRight: '0.24em' }, t.text));
}

/** Font size that keeps a big figure like "+42.9%" inside `width` px (rough Jakarta 800 glyph widths, in em). */
export function figureSize(figure: string, width: number, max: number): number {
  const em = [...figure].reduce((n, c) => n + (c === '1' ? 0.5 : /\d/.test(c) ? 0.66 : c === '%' ? 0.9 : c === '.' || c === ',' ? 0.3 : 0.62), 0);
  return Math.max(40, Math.min(max, Math.floor(width / Math.max(em, 0.1))));
}

/** Shrinks type as text gets longer. */
function fit(text: string, sizes: Array<[number, number]>): number {
  const len = plain(text).length;
  for (const [maxChars, size] of sizes) if (len <= maxChars) return size;
  return sizes[sizes.length - 1][1];
}

const BIG_TITLE: Array<[number, number]> = [[28, 112], [48, 98], [70, 84], [999, 72]];
const TITLE: Array<[number, number]> = [[28, 96], [48, 84], [70, 74], [999, 64]];

function kicker(s: Slide): El | string {
  return s.kicker ? h('div', { fontSize: 34, fontWeight: 800, letterSpacing: 4, textTransform: 'uppercase', color: COLORS.orange, marginBottom: 28 }, s.kicker) : '';
}
const bar = () => div({ width: 140, height: 10, borderRadius: 5, marginTop: 44, backgroundImage: `linear-gradient(90deg, ${COLORS.teal}, ${COLORS.blue})` });
const title = (text: string, sizes: Array<[number, number]>, extra: Style = {}) =>
  div({ fontSize: fit(text, sizes), fontWeight: 800, letterSpacing: -2, lineHeight: 1.06, flexWrap: 'wrap', ...extra }, rich(text, sign));
const pill = (text: string, size = 36) =>
  div({ padding: '16px 34px', borderRadius: 999, border: `2px solid ${COLORS.surfaceBorder}`, backgroundColor: COLORS.surface, fontSize: size, fontWeight: 700 }, plain(text));

/** The slide's content, laid out for 9:16. The body is spoken, so most layouts leave it off the screen. */
function visual(s: Slide): El {
  switch (s.layout) {
    case 'stat':
      return div({ flexDirection: 'column' }, [
        h('div', { fontSize: figureSize(s.stat, 880, 290), fontWeight: 800, color: sign(s.stat), letterSpacing: -12, lineHeight: 1 }, s.stat),
        title(s.title, [[40, 70], [999, 58]], { marginTop: 30, letterSpacing: -1.5, lineHeight: 1.1 }),
      ]);
    case 'list':
      return div({ flexDirection: 'column' }, [
        kicker(s),
        title(s.title, TITLE),
        div({ flexDirection: 'column', marginTop: 44, gap: 22 }, s.items.slice(0, 6).map((item) =>
          div({ alignItems: 'center', gap: 22 }, [
            div({ width: 18, height: 18, borderRadius: 9, backgroundColor: COLORS.teal, flexShrink: 0 }),
            div({ fontSize: fit(item, [[30, 50], [999, 42]]), fontWeight: 700, flexWrap: 'wrap' }, rich(item, sign)),
          ]))),
      ]);
    case 'mythfact':
      return div({ flexDirection: 'column' }, [
        h('div', { fontSize: 34, fontWeight: 800, letterSpacing: 4, color: COLORS.loss, marginBottom: 18 }, 'MYTH'),
        title(s.title, [[40, 64], [999, 54]], { color: COLORS.muted }),
        h('div', { fontSize: 34, fontWeight: 800, letterSpacing: 4, color: COLORS.teal, marginTop: 56, marginBottom: 18 }, 'FACT'),
        title(s.body, [[60, 64], [120, 54], [999, 46]]),
      ]);
    case 'quote':
      return div({ flexDirection: 'column' }, [
        kicker(s),
        h('div', { fontSize: 200, fontWeight: 800, color: COLORS.teal, lineHeight: 0.8 }, '“'),
        title(s.title, BIG_TITLE),
      ]);
    case 'question':
      return div({ flexDirection: 'column' }, [
        kicker(s),
        title(s.title, TITLE),
        div({ flexDirection: 'column', marginTop: 44, gap: 20, alignItems: 'flex-start' }, s.items.slice(0, 4).map((item) => pill(item, 40))),
      ]);
    case 'cta':
      return div({ flexDirection: 'column' }, [
        img(Z_MARK_DATA_URI, 150),
        title(s.title, BIG_TITLE, { marginTop: 44 }),
        div({ marginTop: 48, gap: 20 }, ['Save', 'Share', 'Follow'].map((t) => pill(t))),
      ]);
    case 'cover':
      return div({ flexDirection: 'column' }, [kicker(s), title(s.title, BIG_TITLE, { letterSpacing: -3, lineHeight: 1.04 }), bar()]);
    default: // point, screen (screens never reach a Reel: product and founder posts aren't turned into Reels)
      return div({ flexDirection: 'column' }, [kicker(s), title(s.title, TITLE), bar()]);
  }
}

const numbersAccent = (text: string) => text.split(' ').map((w) => (/\d/.test(w) ? `**${w}**` : w)).join(' ');

// Where the slide and the caption sit in the frame (frameElement), and so how much room they have.
const BLOCK = { top: 340, height: 880, width: W - 180 };
const CAPTION_BOX = { top: 1250, height: 230, width: W - 70 - 150 };

/** The slide's content and its figure cards. A hand edit may drop "cards": that's none. */
function sceneBlock(slide: Slide, scene: ReelScene): Array<El | string> {
  const cards = (scene.cards ?? []).slice(0, 2);
  return [
    visual(slide),
    cards.length
      ? div({ marginTop: 56, gap: 28 }, cards.map((c) =>
          div({ flexDirection: 'column', flexGrow: 1, flexBasis: 0, padding: '28px 32px', borderRadius: 28, backgroundColor: COLORS.surface, border: `2px solid ${COLORS.surfaceBorder}` }, [
            h('div', { fontSize: 30, fontWeight: 700, color: COLORS.muted }, drawableText(c.label)),
            h('div', { fontSize: figureSize(c.value, cards.length > 1 ? 330 : 760, 104), fontWeight: 800, letterSpacing: -4, color: sign(c.value), lineHeight: 1.1 }, drawableText(c.value)),
          ])))
      : '',
  ];
}

const captionPill = (caption: string) =>
  div({ padding: '22px 34px', borderRadius: 26, backgroundColor: 'rgba(5,12,21,0.82)', border: `2px solid ${COLORS.surfaceBorder}`, fontSize: 58, fontWeight: 800, lineHeight: 1.2, flexWrap: 'wrap', justifyContent: 'center' },
    rich(numbersAccent(drawableText(caption)), () => COLORS.teal));

function frameElement(slide: Slide, scene: ReelScene, index: number, total: number, caption: string): El {
  return div(
    { width: W, height: H, position: 'relative', fontFamily: 'Jakarta', color: COLORS.text, backgroundImage: `linear-gradient(170deg, ${COLORS.bgTop} 0%, ${COLORS.bgBottom} 100%)` },
    [
      h('div', { position: 'absolute', top: -300, right: -320, width: 900, height: 900, borderRadius: 9999, backgroundImage: 'radial-gradient(circle, rgba(45,212,191,0.20) 0%, rgba(45,212,191,0) 70%)' }),
      h('div', { position: 'absolute', bottom: 120, left: -360, width: 900, height: 900, borderRadius: 9999, backgroundImage: 'radial-gradient(circle, rgba(31,111,184,0.20) 0%, rgba(31,111,184,0) 70%)' }),
      // Header, just under Instagram's top bar: brand and progress dots.
      div({ position: 'absolute', top: 240, left: 90, right: 90, alignItems: 'center', justifyContent: 'space-between' }, [
        div({ alignItems: 'center', gap: 16 }, [img(Z_MARK_DATA_URI, 52), h('div', { fontSize: 38, fontWeight: 800, letterSpacing: -0.5 }, 'zenlot')]),
        div({ gap: 10 }, Array.from({ length: total }, (_, i) =>
          div({ width: i === index ? 40 : 14, height: 14, borderRadius: 7, backgroundColor: i === index ? COLORS.teal : 'rgba(255,255,255,0.22)' }))),
      ]),
      // The slide, centred between the header and the caption.
      div({ position: 'absolute', top: BLOCK.top, height: BLOCK.height, left: 90, right: 90, flexDirection: 'column', justifyContent: 'center' }, sceneBlock(slide, scene)),
      // Caption: low, above Instagram's overlay, and narrower on the right where its buttons are.
      caption
        ? div({ position: 'absolute', top: CAPTION_BOX.top, left: 70, right: 150, height: CAPTION_BOX.height, alignItems: 'center', justifyContent: 'center' }, captionPill(caption))
        : '',
      h('div', { position: 'absolute', top: 1468, left: 90, fontSize: 26, fontWeight: 700, color: COLORS.muted }, `${HANDLE} · Education, not financial advice`),
    ],
  );
}

/** One frame as SVG: the scene's slide with one caption chunk ('' for the cover). */
export async function reelFrameSvg(post: Pick<CalendarPost, 'slides'>, scene: ReelScene, caption: string): Promise<string> {
  const slide = post.slides[scene.slide];
  if (!slide) throw new Error(`Reel scene points at slide ${scene.slide + 1}, which doesn't exist`);
  const el = frameElement(normalizeSlide(slide), scene, scene.slide, post.slides.length, caption);
  return satori(el as unknown as Parameters<typeof satori>[0], { width: W, height: H, fonts: loadFonts() });
}

/** The drawn size of an element laid out in a column `width` wide, from its pixels (satori never reports overflow). */
async function measure(children: Child, width: number): Promise<{ width: number; height: number }> {
  const canvas = { width: width + 300, height: 2400 };
  const root = div({ width: canvas.width, height: canvas.height, alignItems: 'flex-start', fontFamily: 'Jakarta', color: COLORS.text },
    div({ flexDirection: 'column', width, flexShrink: 0 }, children));
  const svg = await satori(root as unknown as Parameters<typeof satori>[0], { ...canvas, fonts: loadFonts() });
  const { pixels, width: pw, height: ph } = new Resvg(svg).render();
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < ph; y++) {
    for (let x = 0; x < pw; x++) {
      if (pixels[(y * pw + x) * 4 + 3] > 8) {
        if (x > maxX) maxX = x;
        maxY = y;
      }
    }
  }
  return { width: maxX + 1, height: maxY + 1 };
}

/**
 * Does every scene fit its 9:16 frame? The slide's content must fit the band between the header and the caption,
 * and each caption its box, or text runs under the caption or behind Instagram's buttons. Scenes pointing at a
 * slide that doesn't exist are left to reelIssues.
 */
export async function reelLayoutIssues(post: Pick<CalendarPost, 'slides' | 'reel'>): Promise<string[]> {
  const issues: string[] = [];
  const seen = new Set<string>();
  for (const [k, scene] of (post.reel?.scenes ?? []).entries()) {
    const slide = post.slides[scene.slide];
    if (!slide) continue;
    const where = `Reel scene ${k + 1}`;
    const key = JSON.stringify([scene.slide, scene.cards ?? []]);
    if (!seen.has(key)) {
      seen.add(key);
      const box = await measure(sceneBlock(normalizeSlide(slide), scene), BLOCK.width);
      if (box.height > BLOCK.height) issues.push(`${where}: slide ${scene.slide + 1} is ${box.height - BLOCK.height}px too tall for the Reel frame and would run under the caption; shorten it or drop a card`);
      if (box.width > BLOCK.width + 2) issues.push(`${where}: slide ${scene.slide + 1} runs ${box.width - BLOCK.width}px past the edge of the Reel frame`);
    }
    for (const chunk of captionChunks(scene.say)) {
      const box = await measure(captionPill(chunk.text), CAPTION_BOX.width);
      if (box.height > CAPTION_BOX.height || box.width > CAPTION_BOX.width + 2) issues.push(`${where}: the caption "${chunk.text}" doesn't fit its box (use shorter words)`);
    }
  }
  return [...new Set(issues)];
}

const pngOf = (svg: string) => Buffer.from(new Resvg(svg, { fitTo: { mode: 'width', value: W } }).render().asPng());

/** The cover: scene 1 without a caption, as a 1080x1920 JPEG. */
export async function reelCover(post: Pick<CalendarPost, 'slides' | 'reel'>): Promise<Buffer> {
  const scene = post.reel?.scenes[0];
  if (!scene) throw new Error('Reel has no scenes');
  const rendered = new Resvg(await reelFrameSvg(post, scene, ''), { fitTo: { mode: 'width', value: W } }).render();
  return jpeg.encode({ data: Buffer.from(rendered.pixels), width: rendered.width, height: rendered.height }, 92).data;
}

/**
 * Fingerprint of everything a Reel is made from that can be reproduced: the script, every frame and the voice
 * settings. Not the take itself (see the top of this file).
 */
export async function reelFingerprint(post: Pick<CalendarPost, 'slides' | 'reel'>): Promise<string> {
  if (!post.reel) throw new Error('not a Reel');
  const h = crypto.createHash('sha256');
  h.update(JSON.stringify([REEL_RENDERER, REEL_VOICE, post.reel.scenes]));
  for (const scene of post.reel.scenes) {
    for (const chunk of captionChunks(scene.say)) h.update(await reelFrameSvg(post, scene, chunk.text));
  }
  h.update(await reelFrameSvg(post, post.reel.scenes[0], ''));
  return h.digest('hex').slice(0, 16);
}

// ---------------------------------------------------------------------------
// Voice
// ---------------------------------------------------------------------------

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function openai(pathname: string, init: RequestInit): Promise<Response> {
  if (!env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is needed for the Reel voice');
  let last = '';
  for (const wait of [0, 4_000, 15_000]) {
    if (wait) await sleep(wait);
    let res: Response;
    try {
      res = await fetch(`https://api.openai.com/v1/${pathname}`, { ...init, headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}`, ...init.headers } });
    } catch (err) {
      last = err instanceof Error ? err.message : String(err); // network error: worth another try
      continue;
    }
    if (res.ok) return res;
    last = `${res.status}: ${(await res.text()).slice(0, 200)}`;
    if (res.status !== 429 && res.status < 500) break;
  }
  throw new Error(`OpenAI ${pathname} failed (${last})`);
}

/** One take of a line, as WAV. */
async function speak(text: string): Promise<Buffer> {
  const res = await openai('audio/speech', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: REEL_VOICE.model, voice: REEL_VOICE.voice, input: text, instructions: REEL_VOICE.instructions, response_format: 'wav' }),
  });
  return Buffer.from(await res.arrayBuffer());
}

/** What Whisper heard, as word pieces with their start times. Null if it couldn't be read. */
async function hear(wav: string): Promise<Heard[] | null> {
  try {
    const form = new FormData();
    form.append('file', new Blob([fs.readFileSync(wav)], { type: 'audio/wav' }), path.basename(wav));
    form.append('model', 'whisper-1');
    form.append('response_format', 'verbose_json');
    form.append('timestamp_granularities[]', 'word');
    const res = await openai('audio/transcriptions', { method: 'POST', body: form });
    const words = ((await res.json()) as { words?: Array<{ word: string; start: number }> }).words ?? [];
    return words.flatMap((w) => pieces(w.word).map((text) => ({ text, start: w.start })));
  } catch (err) {
    console.warn(`  [Reel] word timings unavailable, captions timed by length: ${err instanceof Error ? err.message : err}`);
    return null;
  }
}

/** Seconds of audio in a PCM WAV, from its header. */
export function wavSeconds(wav: Buffer): number {
  if (wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') throw new Error('not a WAV file');
  let byteRate = 0;
  for (let at = 12; at + 8 <= wav.length; ) {
    const id = wav.toString('ascii', at, at + 4);
    const size = wav.readUInt32LE(at + 4);
    if (id === 'fmt ') byteRate = wav.readUInt32LE(at + 16);
    if (id === 'data') {
      if (!byteRate) throw new Error('WAV has no format chunk before its data');
      return Math.min(size, wav.length - at - 8) / byteRate;
    }
    at += 8 + size + (size % 2);
  }
  throw new Error('WAV has no data');
}

// ---------------------------------------------------------------------------
// Assembly
// ---------------------------------------------------------------------------

const FFMPEG = () => env.FFMPEG_PATH || 'ffmpeg';

function ffmpeg(args: string[]): void {
  try {
    execFileSync(FFMPEG(), ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  } catch (err) {
    const e = err as { code?: string; stderr?: Buffer };
    if (e.code === 'ENOENT') throw new Error(`ffmpeg is not installed (or set FFMPEG_PATH); it's needed to make Reels`);
    throw new Error(`ffmpeg failed: ${e.stderr?.toString().trim().split('\n').slice(-3).join(' | ') ?? err}`);
  }
}

export interface RenderedReel {
  file: string;
  cover: Buffer;
  seconds: number;
}

/** Records the voice and assembles the Reel. Needs ffmpeg and OPENAI_API_KEY. Writes `<outDir>/<post id>.mp4`. */
export async function renderReel(post: Pick<CalendarPost, 'id' | 'slides' | 'reel'>, outDir: string): Promise<RenderedReel> {
  const scenes = post.reel?.scenes ?? [];
  if (!scenes.length) throw new Error('Reel has no scenes');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'zenlot-reel-'));
  try {
    const clips: string[] = [];
    const voices: string[] = [];
    const lengths: number[] = [];
    const unaligned: string[] = [];
    for (const [k, scene] of scenes.entries()) {
      // The take, then a cleaned-up copy: a touch faster at the same pitch, 48 kHz mono.
      const raw = path.join(work, `take-${k}.wav`);
      fs.writeFileSync(raw, await speak(scene.say));
      const wav = path.join(work, `voice-${k}.wav`);
      ffmpeg(['-i', raw, '-af', `atempo=${REEL_VOICE.tempo}`, '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', wav]);
      voices.push(wav);
      const spoken = wavSeconds(fs.readFileSync(wav));
      const len = spoken + REEL_VOICE.gap + (k ? FADE : 0) + (k === scenes.length - 1 ? 0.8 : 0);
      lengths.push(len);

      const parts = captionChunks(scene.say);
      const heard = await hear(wav);
      const { starts, missed } = chunkStarts(scene.say, spoken, heard);
      if (!heard) unaligned.push(`scene ${k + 1} (no word timings)`);
      else if (missed.length) unaligned.push(`scene ${k + 1} (didn't hear ${missed.map((m) => `"${m}"`).join(', ')})`);
      const list: string[] = [];
      for (const [j, part] of parts.entries()) {
        const frame = path.join(work, `f${k}-${j}.png`);
        fs.writeFileSync(frame, pngOf(await reelFrameSvg(post, scene, part.text)));
        const shown = (j === parts.length - 1 ? len : starts[j + 1]) - starts[j];
        list.push(`file '${frame}'\nduration ${Math.max(shown, 0.04).toFixed(3)}`);
      }
      list.push(`file '${path.join(work, `f${k}-${parts.length - 1}.png`)}'`); // the concat demuxer needs the last frame twice
      fs.writeFileSync(path.join(work, `scene${k}.txt`), list.join('\n'));

      // A slow push-in (100% to 102%) so the stills don't feel frozen.
      const frames = Math.round(len * FPS);
      const clip = path.join(work, `scene${k}.mp4`);
      ffmpeg(['-f', 'concat', '-safe', '0', '-i', path.join(work, `scene${k}.txt`),
        '-vf', `fps=${FPS},scale=${W * 2}:${H * 2},zoompan=z='1+0.02*on/${frames}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${W}x${H}:fps=${FPS},format=yuv420p`,
        '-frames:v', String(frames), '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', clip]);
      clips.push(clip);
    }
    if (unaligned.length) console.warn(`  [Reel] some captions are timed by length, not by the voice: ${unaligned.join('; ')}`);

    // Crossfade the scenes, and start each line where its scene starts.
    const starts: number[] = [];
    let total = 0;
    for (const [k, len] of lengths.entries()) {
      starts.push(k ? total + FADE : 0);
      total += len - (k < lengths.length - 1 ? FADE : 0);
    }
    const vf: string[] = [];
    let last = '[0:v]';
    let offset = 0;
    for (let k = 1; k < clips.length; k++) {
      offset += lengths[k - 1] - FADE;
      const out = k === clips.length - 1 ? '[v]' : `[x${k}]`;
      vf.push(`${last}[${k}:v]xfade=transition=fade:duration=${FADE}:offset=${offset.toFixed(3)}${out}`);
      last = out;
    }
    if (clips.length === 1) vf.push('[0:v]null[v]');
    // Voice polish (rumble cut, presence, gentle compression), then Reels loudness: about -14 LUFS, peaks under -1.5 dBTP.
    const af = voices.map((_, k) =>
      `[${clips.length + k}:a]highpass=f=80,equalizer=f=3200:t=q:w=1:g=3,acompressor=threshold=-20dB:ratio=3:attack=5:release=90:makeup=2,adelay=${Math.round(starts[k] * 1000)}:all=1[a${k}]`);
    af.push(`${voices.map((_, k) => `[a${k}]`).join('')}amix=inputs=${voices.length}:normalize=0,loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000,apad[a]`);

    fs.mkdirSync(outDir, { recursive: true });
    const file = path.join(outDir, `${post.id}.mp4`);
    ffmpeg([...clips.flatMap((c) => ['-i', c]), ...voices.flatMap((v) => ['-i', v]),
      '-filter_complex', [...vf, ...af].join(';'), '-map', '[v]', '-map', '[a]', '-t', total.toFixed(3), // apad is endless: cut at the video's length
      '-c:v', 'libx264', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-r', String(FPS), '-g', String(FPS * 2), '-maxrate', '20M', '-bufsize', '20M', '-crf', '19',
      '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2', '-movflags', '+faststart', file]);
    const cover = await reelCover(post);
    fs.writeFileSync(path.join(outDir, `${post.id}-cover.jpg`), cover);
    return { file, cover, seconds: Number(total.toFixed(1)) };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

/** Why a Reel can't publish with the video it has, or null. A take nobody has been sent never publishes. */
export function reelVideoMismatch(post: Pick<CalendarPost, 'reel'>, fingerprint: string): string | null {
  if (!post.reel) return null;
  const v = post.reel.video;
  if (!v || v.fingerprint !== fingerprint) return v ? 'its script or frames changed, so it needs a new video' : 'its video has not been made yet';
  if (!v.url) return 'its video was only made on a dry run and was never uploaded';
  return null;
}

/**
 * The Reel's video for its current fingerprint: the kept take if it still matches, otherwise a new one (recorded,
 * assembled and, on live runs, uploaded to R2). Saves the result on post.reel.video; callers save the calendar.
 */
export async function ensureReelVideo(week: string, post: CalendarPost, fingerprint: string): Promise<{ video: ReelVideo; cover: Buffer }> {
  if (!post.reel) throw new Error(`${post.id} is not a Reel`);
  const live = !env.DRY_RUN && storageService.configured;
  const kept = post.reel.video;
  if (kept?.fingerprint === fingerprint) {
    const cover = await reelCover(post);
    if (kept.url) return { video: kept, cover };
    // A take made earlier on this machine (a dry run) that nobody has had a link to: upload it rather than record again.
    if (kept.file && fs.existsSync(kept.file)) {
      if (live) await upload(week, post.id, kept, fs.readFileSync(kept.file), cover);
      return { video: kept, cover };
    }
  }

  console.log(`  🎬 Recording and assembling the Reel ${post.id}...`);
  const r = await renderReel(post, path.join('out', 'instagram', week));
  const video: ReelVideo = { fingerprint, file: path.relative(process.cwd(), r.file), seconds: r.seconds, renderedAt: new Date().toISOString() };
  if (live) await upload(week, post.id, video, fs.readFileSync(r.file), r.cover);
  post.reel.video = video;
  return { video, cover: r.cover };
}

/** Uploads a take and its cover to R2 under content-addressed keys, and records their URLs on `video`. */
async function upload(week: string, id: string, video: ReelVideo, data: Buffer, cover: Buffer): Promise<void> {
  const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex').slice(0, 12);
  video.url = await storageService.upload(`instagram/${week}/${id}/reel-${sha(data)}.mp4`, data, 'video/mp4');
  video.coverUrl = await storageService.upload(`instagram/${week}/${id}/reel-cover-${sha(cover)}.jpg`, cover, 'image/jpeg');
  console.log(`  Uploaded the Reel (${video.seconds}s, ${(data.length / 1e6).toFixed(1)} MB) to R2`);
}
