import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync, spawn } from 'child_process';
import { Worker } from 'worker_threads';
import { drawSvg } from './draw';
import { Resvg } from '@resvg/resvg-js';
import jpeg from 'jpeg-js';
import { env } from '../config/env';
import { storageService } from '../services/storage.service';
import { COLORS, HANDLE, Z_MARK_DATA_URI, loadFonts } from './brand';
import { drawableText, normalizeSlide, slideFigures } from './qa';
import { ART_MODEL, ART_ROLES, artPrompt, backdropFor, reelBackdrops, type ReelBackdrops } from './reel-art';
import { scenesForHash } from './market-rules';
import { chartInputIssues, chartView, sceneChart, type ChartBar, type ChartLine, type ChartView } from './reel-chart';
import { WHOOSH_PEAK, loadKit, soundMix, soundSignature, type SoundCue } from './reel-sound';
import { richWords, type Run } from './rich-text';
import type { CalendarPost, ReelScene, ReelVideo, Slide } from './types';

// ---------------------------------------------------------------------------
// Renders a Reel: each scene is one carousel slide laid out for 9:16, with the
// script spoken by an AI voice (OpenAI Realtime) and burned-in captions timed to the
// words (word timestamps from Gemini speech to text). Every frame is drawn from a timeline (Motion):
// titles rise in word by word, figures count up and land as they're said, cards
// pop, the caption lights the word being spoken, scenes cut hard. The hook scene
// starts complete. ffmpeg assembles the MP4 to Instagram's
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

/** The owner's voice: "ash" (a brighter male voice), read lively. Chosen 28 Nov 2026 over "onyx" and "coral". */
export const REEL_VOICE = {
  model: 'gpt-realtime-2.1-mini',
  voice: 'ash',
  instructions:
    'An upbeat, energetic trading coach on a short social video. Bright, punchy and engaged, smiling while speaking, with real ' +
    'enthusiasm and a lift on the key numbers, as if sharing something genuinely surprising. Brisk pace, varied intonation, ' +
    'crisp emphasis on each percentage. Friendly and confident, never shouty or salesy. Read numbers naturally.',
  tempo: 1.06, // a touch faster, same pitch
  gap: 0.18, // pause after each scene's line, seconds
} as const;

// Bump when the look or the assembly changes, so existing Reels get a fresh preview.
const REEL_RENDERER = 'reel-v2 1080x1920 30fps motion word-captions hard-cuts loudnorm-14';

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
 * A word as comparable pieces: lower case, split at anything that isn't a letter or digit, so
 * "10,000" is "10" "000" and "11.1%" is "11" "1" however the speech to text writes them.
 */
export const pieces = (word: string) => word.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** A heard word piece and when it starts, in seconds. */
export interface Heard {
  text: string;
  start: number;
}

/**
 * When each script word's first piece was heard, matched piece by piece with a short look-ahead; undefined if never.
 * A piece written differently ("Zenlot" comes back as "Zenbot") still counts when the piece after it matches the
 * one after that: takes are checked against the script, so what's between them is the same word.
 */
function heardAt(words: string[], heard: Heard[]): Array<number | undefined> {
  const script = words.flatMap((w, i) => pieces(w).map((text) => ({ text, word: i })));
  const at: Array<number | undefined> = words.map(() => undefined);
  let j = 0;
  script.forEach(({ text, word }, i) => {
    let k = heard.slice(j, j + 4).findIndex((h) => h.text === text);
    if (k < 0 && i + 1 < script.length && heard[j + 1]?.text === script[i + 1].text) k = 0;
    if (k < 0) return;
    at[word] ??= heard[j + k].start;
    j += k + 1;
  });
  return at;
}

/**
 * When each word of the line is spoken, in seconds: as heard where it was heard, otherwise placed between the
 * nearest heard words by its share of the characters (the whole line by length if nothing was heard). Never goes
 * backwards. Drives the word-by-word captions and the moments things land on screen.
 */
export function wordStarts(text: string, spoken: number, heard: Heard[] | null): number[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const pos: number[] = [];
  let chars = 0;
  for (const w of words) {
    pos.push(chars);
    chars += w.length + 1;
  }
  const at = heard?.length ? heardAt(words, heard) : words.map(() => undefined);
  const anchors = [{ pos: 0, t: 0 }];
  at.forEach((t, i) => t !== undefined && anchors.push({ pos: pos[i], t }));
  anchors.push({ pos: chars, t: spoken });
  let last = 0;
  return words.map((_, i) => {
    let t = at[i];
    if (t === undefined) {
      const after = anchors.findIndex((a) => a.pos > pos[i]);
      const b = anchors[after < 0 ? anchors.length - 1 : after];
      const a = anchors[Math.max(0, (after < 0 ? anchors.length : after) - 1)];
      t = b.pos === a.pos ? a.t : a.t + ((b.t - a.t) * (pos[i] - a.pos)) / (b.pos - a.pos);
    }
    last = Math.max(last, t);
    return last;
  });
}

/**
 * When each caption chunk starts, in seconds from the start of the line: when its first word is heard, matched
 * piece by piece (a short look-ahead skips a word the voice or the speech to text wrote differently). A chunk whose first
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

  const at = heardAt(words, heard);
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

/** The share of a line's words that must be heard for its captions to count as following the voice. */
const MIN_HEARD = 0.8;

/**
 * Why a line's captions don't properly follow the voice, or null if they do: no word times, a caption whose first
 * word wasn't heard, or too few words heard overall (the caption highlight guesses the rest).
 */
export function timingProblem(text: string, spoken: number, heard: Heard[] | null): string | null {
  if (!heard?.length) return 'no word timings';
  const words = text.trim().split(/\s+/).filter((w) => pieces(w).length);
  const found = heardAt(words, heard).filter((t) => t !== undefined).length;
  if (found < words.length * MIN_HEARD) return `heard only ${found} of ${words.length} words`;
  const { missed } = chunkStarts(text, spoken, heard);
  return missed.length ? `didn't hear ${missed.map((m) => `"${m}"`).join(', ')}` : null;
}

type Style = Record<string, string | number>;
interface El {
  type: string;
  props: Record<string, unknown>;
}
type Child = El | string | Array<El | string> | undefined;
const h = (type: string, style: Style, children?: Child, extra: Record<string, unknown> = {}): El => ({ type, props: { style, children, ...extra } });
const div = (style: Style, children?: Child) => h('div', { display: 'flex', ...style }, children);
const img = (src: string, size: number, style: Style = {}) => h('img', { width: size, height: size, ...style }, undefined, { src, width: size, height: size });

const sign = (w: string) => (/^[−-]/.test(w.trim()) ? COLORS.loss : COLORS.teal);
const plain = (s: string) => s.replace(/\*\*/g, '');
/** "#RRGGBB" at an opacity. */
const alpha = (hex: string, a: number) => `rgba(${parseInt(hex.slice(1, 3), 16)},${parseInt(hex.slice(3, 5), 16)},${parseInt(hex.slice(5, 7), 16)},${a})`;

// ---------------------------------------------------------------------------
// Motion
// ---------------------------------------------------------------------------

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const easeOut = (p: number) => 1 - Math.pow(1 - p, 3);
/** Eases out past the end and settles back: for things that pop in. */
const easeBack = (p: number) => 1 + 2.4 * Math.pow(p - 1, 3) + 1.4 * Math.pow(p - 1, 2);
const n4 = (x: number) => Number(x.toFixed(4));
/** How long before a cut an entrance must have finished, and the longest entrance (pop), in seconds. */
const CUT_MARGIN = 0.05;
const ENTRANCE = 0.38;
/** When a big figure starts counting up, seconds into its scene. */
const COUNT_FROM = 0.12;
/** The shortest count-up, in seconds: a figure said right at the cut still rolls, and lands (with its hit) after. */
const COUNT_MIN = 0.35;

/**
 * Where a scene is in its animation: `t` seconds in. Everything on screen asks it how far along it is.
 * Things land when the voice says them (`said`, from the word timings) where that can be matched, and on a
 * fixed beat otherwise. Motion.settled (t = ∞) is the finished frame: the cover, the layout check and the
 * fingerprint all use it. The hook scene (the first) enters with nothing hidden, so its very first frame is
 * already complete: a viewer deciding whether to scroll sees the whole hook.
 */
export class Motion {
  constructor(
    readonly t: number,
    readonly len = 0,
    readonly hook = false,
    private readonly said: (text: string) => number | undefined = () => undefined,
  ) {}

  static readonly settled = new Motion(Infinity, 0, true);

  /** The same scene, `t` seconds in. */
  at(t: number): Motion {
    return new Motion(t, this.len, this.hook, this.said);
  }

  get still(): boolean {
    return this.t === Infinity;
  }

  /**
   * 0 → 1 between start and start + dur. An entrance that wouldn't finish before the scene cuts away starts
   * early enough that it does, so nothing scheduled late on a short scene goes unseen.
   */
  p(start: number, dur: number): number {
    const s = this.len > 0 ? Math.min(start, Math.max(0, this.len - dur - CUT_MARGIN)) : start;
    return clamp01((this.t - s) / dur);
  }

  /** Like p, but already 1 in the hook scene. */
  enter(start: number, dur: number): number {
    return this.hook ? 1 : this.p(start, dur);
  }

  /** When the voice says `text` (a word or a figure), or `fallback`. */
  cue(text: string, fallback: number): number {
    const at = this.said(text);
    return at === undefined ? fallback : Math.max(0, at - 0.05);
  }

  /** Fades in while rising `dy` px. */
  rise(start: number, dy = 28, dur = 0.3): Style {
    const p = easeOut(this.enter(start, dur));
    return p >= 1 ? {} : { opacity: n4(p), transform: `translateY(${n4((1 - p) * dy)}px)` };
  }

  /** Slides in from the left. */
  slide(start: number, dx = -40, dur = 0.3): Style {
    const p = easeOut(this.enter(start, dur));
    return p >= 1 ? {} : { opacity: n4(p), transform: `translateX(${n4((1 - p) * dx)}px)` };
  }

  /** Pops in from 80% with a small overshoot. */
  pop(start: number, dur = 0.38): Style {
    const p = this.enter(start, dur);
    return p >= 1 ? {} : { opacity: n4(clamp01(p * 3)), transform: `scale(${n4(0.8 + 0.2 * easeBack(p))})` };
  }

  /**
   * When the i-th of n items appears: spread over the first part of the line. On a short scene they're packed
   * closer (and start sooner if need be) so the last one has finished entering before the cut.
   */
  stagger(i: number, n: number, from = 0.45): number {
    let spread = Math.min(0.55, Math.max(0.2, (this.len * 0.6) / Math.max(n, 1)));
    if (this.len > 0) {
      const lastBy = this.len - ENTRANCE - CUT_MARGIN; // when the last item must start
      const start = Math.min(from, Math.max(0, lastBy - 0.08 * (n - 1)));
      if (n > 1) spread = Math.min(spread, Math.max(0, (lastBy - start) / (n - 1)));
      return start + i * spread;
    }
    return from + i * spread;
  }

  /**
   * When a slide's big figure lands: as it's said, else early, but never before it has had COUNT_MIN to roll up.
   * The picture, the ticks and the hit all land here.
   */
  statLands(stat: string): number {
    return Math.min(Math.max(this.cue(stat, 0.8), COUNT_FROM + COUNT_MIN), Math.max(0.5, this.len - 0.4));
  }

  /**
   * How far a big figure has counted up (0 → 1): it rolls from just after the scene starts, fast then slowing,
   * and lands as the voice says it. Already done in the hook. The picture (countTo) and the ticks both use it.
   */
  counting(stat: string): number {
    if (this.hook) return 1;
    const lands = this.statLands(stat);
    return 1 - Math.pow(1 - this.p(COUNT_FROM, Math.max(COUNT_MIN, lands - COUNT_FROM)), 2);
  }

  /**
   * When figure card i pops in: as its value is said, else on a beat. Either way it lands before the scene cuts
   * away (cards a beat apart), so a short scene still shows every card. Like statLands, the cap needs the length.
   */
  cardAt(value: string, i: number): number {
    const at = this.cue(value, 0.6 + i * 0.5);
    // The last card has finished popping in before the cut, the one before it a beat earlier.
    return this.len > 0 ? Math.min(at, Math.max(0.1 + i * 0.15, this.len - ENTRANCE - CUT_MARGIN - (1 - i) * 0.2)) : at;
  }
}

/** The figure counting up from 0 at progress p, keeping its sign, symbols, decimals and thousands commas. */
export function countTo(stat: string, p: number): string {
  const m = /^(\D*?)(\d[\d,]*(?:\.\d+)?)(\D*)$/.exec(stat);
  if (!m || p >= 1) return stat; // not a single figure ("2:1", "1 in 3"): shown as it is
  const [, pre, num, post] = m;
  const decimals = num.split('.')[1]?.length ?? 0;
  const value = Number(num.replace(/,/g, '')) * clamp01(p);
  const shown = num.includes(',')
    ? value.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
    : value.toFixed(decimals);
  return pre + shown + post;
}

/** A short scale bump that decays: the "punch" when a figure lands. */
const bump = (dt: number) => (dt < 0 ? 0 : dt < 0.08 ? dt / 0.08 : Math.exp(-(dt - 0.08) / 0.18));

// ---------------------------------------------------------------------------
// Frames
// ---------------------------------------------------------------------------

/**
 * "**x**" → accent runs, as word-level flex items (satori has no mixed inline runs). A word keeps any punctuation
 * written against it ("**level**,"), so that can't wrap alone. With motion, the words rise in one after another
 * from `from`, and each highlighted run gets a marker stroke drawn in behind it as it's said.
 */
function rich(text: string, accent: (word: string) => string, base: string = COLORS.text, m?: Motion, from = 0): Child {
  const words = richWords(text);
  const landed = from + words.length * 0.045 + 0.3;
  const run = (r: Run, style: Style = {}): El => {
    const color = r.hl ? accent(r.text) : base;
    if (!m || !r.hl) return h('span', { color, ...style }, r.text);
    const sweep = easeOut(m.p(m.cue(r.text, landed + 0.15), 0.35));
    return div({ color, ...style, position: 'relative' }, [
      div({ position: 'absolute', left: '-0.06em', bottom: '0.06em', height: '0.36em', width: `${n4(sweep * 100 + (sweep > 0 ? 12 : 0))}%`, borderRadius: 8, backgroundColor: alpha(color, 0.28) }),
      h('span', {}, r.text),
    ]);
  };
  return words.map((w, i) => {
    const style = { marginRight: '0.24em', ...(m ? m.rise(from + i * 0.045, 24, 0.28) : {}) };
    return w.runs.length > 1 ? div(style, w.runs.map((r) => run(r))) : run(w.runs[0], style);
  });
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

function kicker(s: Slide, m: Motion): El | string {
  return s.kicker ? h('div', { fontSize: 34, fontWeight: 800, letterSpacing: 4, textTransform: 'uppercase', color: COLORS.orange, marginBottom: 28, ...m.slide(0) }, s.kicker) : '';
}
const bar = (m: Motion, at: number) =>
  div({ width: n4(140 * easeOut(m.enter(at, 0.45))), height: 10, borderRadius: 5, marginTop: 44, backgroundImage: `linear-gradient(90deg, ${COLORS.teal}, ${COLORS.blue})` });
const title = (text: string, sizes: Array<[number, number]>, m: Motion, from: number, extra: Style = {}) =>
  div({ fontSize: fit(text, sizes), fontWeight: 800, letterSpacing: -2, lineHeight: 1.06, flexWrap: 'wrap', ...extra }, rich(text, sign, COLORS.text, m, from));
const pill = (text: string, size = 36, style: Style = {}) =>
  div({ padding: '16px 34px', borderRadius: 999, border: `2px solid ${COLORS.surfaceBorder}`, backgroundColor: COLORS.surface, fontSize: size, fontWeight: 700, ...style }, plain(text));

/** The slide's content, laid out for 9:16. The body is spoken, so most layouts leave it off the screen. */
function visual(s: Slide, m: Motion, compact = false): El {
  const after = (text: string) => 0.12 + plain(text).split(/\s+/).length * 0.045 + 0.3; // when a title has risen in
  switch (s.layout) {
    case 'stat': {
      const counting = m.counting(s.stat);
      return div({ flexDirection: 'column' }, [
        h('div', { fontSize: figureSize(s.stat, 880, compact ? 170 : 290), fontWeight: 800, color: sign(s.stat), letterSpacing: -12, lineHeight: 1, ...m.rise(0, 40) }, countTo(s.stat, counting)),
        title(s.title, [[40, 70], [999, 58]], m, 0.25, { marginTop: 30, letterSpacing: -1.5, lineHeight: 1.1 }),
      ]);
    }
    case 'list':
      return div({ flexDirection: 'column' }, [
        kicker(s, m),
        title(s.title, TITLE, m, 0.1),
        div({ flexDirection: 'column', marginTop: 44, gap: 22 }, s.items.slice(0, 6).map((item, i, all) =>
          div({ alignItems: 'center', gap: 22, ...m.slide(m.stagger(i, all.length, after(s.title))) }, [
            div({ width: 18, height: 18, borderRadius: 9, backgroundColor: COLORS.teal, flexShrink: 0 }),
            div({ fontSize: fit(item, [[30, 50], [999, 42]]), fontWeight: 700, flexWrap: 'wrap' }, rich(item, sign)),
          ]))),
      ]);
    case 'mythfact': {
      const fact = m.cue('fact', Math.max(0.8, m.len * 0.45));
      return div({ flexDirection: 'column' }, [
        h('div', { fontSize: 34, fontWeight: 800, letterSpacing: 4, color: COLORS.loss, marginBottom: 18, ...m.slide(0) }, 'MYTH'),
        title(s.title, [[40, 64], [999, 54]], m, 0.1, { color: COLORS.muted }),
        h('div', { fontSize: 34, fontWeight: 800, letterSpacing: 4, color: COLORS.teal, marginTop: 56, marginBottom: 18, ...m.slide(fact) }, 'FACT'),
        title(s.body, [[60, 64], [120, 54], [999, 46]], m, fact + 0.1),
      ]);
    }
    case 'quote':
      return div({ flexDirection: 'column' }, [
        kicker(s, m),
        h('div', { fontSize: 200, fontWeight: 800, color: COLORS.teal, lineHeight: 0.8, ...m.pop(0.05) }, '“'),
        title(s.title, BIG_TITLE, m, 0.2),
      ]);
    case 'question':
      return div({ flexDirection: 'column' }, [
        kicker(s, m),
        title(s.title, TITLE, m, 0.1),
        div({ flexDirection: 'column', marginTop: 44, gap: 20, alignItems: 'flex-start' }, s.items.slice(0, 4).map((item, i, all) =>
          pill(item, 40, m.pop(m.stagger(i, all.length, after(s.title)))))),
      ]);
    case 'cta':
      return div({ flexDirection: 'column' }, [
        img(Z_MARK_DATA_URI, 150, m.pop(0)),
        title(s.title, BIG_TITLE, m, 0.15, { marginTop: 44 }),
        div({ marginTop: 48, gap: 20 }, ['Save', 'Share', 'Follow'].map((t, i) => pill(t, 36, m.pop(after(s.title) + i * 0.15)))),
      ]);
    case 'cover':
      return div({ flexDirection: 'column' }, [kicker(s, m), title(s.title, BIG_TITLE, m, 0.1, { letterSpacing: -3, lineHeight: 1.04 }), bar(m, after(s.title))]);
    default: // point, screen (screens never reach a Reel: product and founder posts aren't turned into Reels)
      return div({ flexDirection: 'column' }, [kicker(s, m), title(s.title, TITLE, m, 0.1), bar(m, after(s.title))]);
  }
}

// Where the slide and the caption sit in the frame (frameElement), and so how much room they have.
const BLOCK = { top: 340, height: 880, width: W - 180 };
const CAPTION_BOX = { top: 1250, height: 230, width: W - 70 - 150 };

/** The scene's chart, worked out against the post's slides (so it shows figures as the slides write them), or null. */
export function chartFor(post: Pick<CalendarPost, 'slides'>, scene: ReelScene): ChartView | null {
  // Every frame asks, so it's worked out once per scene and set of slides (a new slides array, or an edited chart, misses).
  const hit = chartCache.get(scene);
  if (hit && hit.slides === post.slides && hit.chart === scene.chart) return hit.view;
  const chart = sceneChart(scene);
  // A chart with bad inputs is never drawn: reelIssues holds the Reel and says what's wrong with it.
  const view = chart && !chartInputIssues(chart).length ? chartView(chart, slideFigures(post.slides)) : null;
  chartCache.set(scene, { slides: post.slides, chart: scene.chart, view });
  return view;
}
const chartCache = new WeakMap<ReelScene, { slides: Slide[]; chart: ReelScene['chart']; view: ChartView | null }>();

/** When a chart starts drawing, seconds into its scene: once the slide's title has risen in. */
const CHART_FROM = 0.7;
const CHART = { width: BLOCK.width, plot: 330, gutter: 250 };
const TONE: Record<ChartLine['tone'] | ChartBar['tone'], string> = { gain: COLORS.gain, loss: COLORS.loss, neutral: COLORS.teal, accent: COLORS.orange };

/**
 * When each figure on a chart appears, seconds into the scene: as the voice says it, else on a beat. Lines draw
 * until their end figure lands; bars grow into theirs. Like cardAt, each lands before the scene cuts away.
 */
export function chartBeats(view: ChartView, m: Motion): number[] {
  const n = view.kind === 'lines' ? view.lines.length : view.bars.length;
  const step = view.kind === 'lines' ? 0.5 : 0.45;
  let prev = -Infinity;
  return Array.from({ length: n }, (_, i) => {
    const text = view.kind === 'lines' ? view.lines[i].end : view.bars[i].shown;
    // In order, a beat apart: a figure said before the ones above it ("Lose 50%..." opening the line) waits its turn.
    const at = Math.max(m.cue(text, CHART_FROM + (view.kind === 'lines' ? 1.4 : 0.6) + i * step), CHART_FROM + 0.4, prev + 0.25);
    prev = at;
    return m.len > 0 ? Math.min(at, Math.max(CHART_FROM, m.len - ENTRANCE - CUT_MARGIN - (n - 1 - i) * 0.15)) : at;
  });
}

/** A line chart as an SVG picture (no text: the labels are laid out around it), drawn up to `p` of the way along. */
function linesSvg(lines: ChartLine[], progress: number[]): string {
  const all = lines.flatMap((l) => l.values).concat(1);
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const pad = (hi - lo || 1) * 0.1;
  const y = (v: number) => n4(CHART.plot - 10 - ((v - (lo - pad)) / (hi - lo + 2 * pad)) * (CHART.plot - 20));
  const x = (k: number, n: number) => n4(10 + (k / n) * (CHART.width - CHART.gutter - 30));
  const paths = lines.map((l, i) => {
    const n = l.values.length - 1;
    const upTo = clamp01(progress[i]) * n;
    const pts: string[] = [];
    for (let k = 0; k <= Math.floor(upTo); k++) pts.push(`${x(k, n)},${y(l.values[k])}`);
    const frac = upTo - Math.floor(upTo);
    if (frac > 0 && Math.floor(upTo) < n) {
      const a = l.values[Math.floor(upTo)];
      const b = l.values[Math.floor(upTo) + 1];
      pts.push(`${x(upTo, n)},${y(a + (b - a) * frac)}`);
    }
    if (progress[i] <= 0) return '';
    const [hx, hy] = pts[pts.length - 1].split(',');
    const color = TONE[l.tone];
    return `<polyline points="${pts.join(' ')}" fill="none" stroke="${color}" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>` +
      `<circle cx="${hx}" cy="${hy}" r="13" fill="${color}"/>`;
  });
  const base = y(1);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${CHART.width}" height="${CHART.plot}" viewBox="0 0 ${CHART.width} ${CHART.plot}">` +
    `<line x1="10" y1="${base}" x2="${CHART.width - CHART.gutter - 20}" y2="${base}" stroke="${COLORS.muted}" stroke-opacity="0.45" stroke-width="3" stroke-dasharray="10 12"/>` +
    paths.join('') + '</svg>';
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

/** Where each line's end figure sits (72px tall, centred on the line's end), nudged apart so two never overlap. */
export function endTops(ends: number[]): number[] {
  const tops = ends.map((y) => Math.max(0, Math.min(CHART.plot - 72, y - 36)));
  if (tops.length === 2 && Math.abs(tops[0] - tops[1]) < 76) {
    const [a, b] = ends[0] <= ends[1] ? [0, 1] : [1, 0]; // by where the lines end: clamping can make the tops equal
    // Spread them about their midpoint, then slide the pair (not one label) back inside the plot.
    const mid = (tops[a] + tops[b]) / 2;
    const top = Math.max(0, Math.min(CHART.plot - 72 - 76, mid - 38));
    tops[a] = top;
    tops[b] = top + 76;
  }
  return tops;
}

/** The chart under a slide: lines that draw themselves across, or bars that grow, each figure popping in as it's said. */
function chartElement(view: ChartView, m: Motion): El {
  const beats = chartBeats(view, m);
  if (view.kind === 'lines') {
    const progress = beats.map((at) => easeOut(m.enter(CHART_FROM, Math.max(0.6, at - CHART_FROM))));
    const all = view.lines.flatMap((l) => l.values).concat(1);
    const lo = Math.min(...all);
    const hi = Math.max(...all);
    const pad = (hi - lo || 1) * 0.1;
    const yOf = (v: number) => CHART.plot - 10 - ((v - (lo - pad)) / (hi - lo + 2 * pad)) * (CHART.plot - 20);
    return div({ flexDirection: 'column', marginTop: 48, ...m.rise(CHART_FROM - 0.2) }, [
      div({ gap: 36, marginBottom: 18 }, view.lines.map((l) =>
        div({ alignItems: 'center', gap: 12, fontSize: 32, fontWeight: 700, color: COLORS.muted }, [div({ width: 22, height: 22, borderRadius: 11, backgroundColor: TONE[l.tone] }), drawableText(l.label)]))),
      div({ position: 'relative', width: CHART.width, height: CHART.plot }, [
        h('img', { width: CHART.width, height: CHART.plot }, undefined, { src: linesSvg(view.lines, progress), width: CHART.width, height: CHART.plot }),
        // Each line's figure in the gutter to its right, level with where it ends (kept apart if two end close).
        ...endTops(view.lines.map((l) => yOf(l.values[l.values.length - 1]))).map((top, i) =>
          div({ position: 'absolute', left: CHART.width - CHART.gutter, width: CHART.gutter, top: n4(top), height: 72, alignItems: 'center', ...m.pop(beats[i]) }, [
            h('div', { fontSize: view.lines[i].end.length > 7 ? 40 : 60, fontWeight: 800, letterSpacing: -1.5, color: TONE[view.lines[i].tone] }, drawableText(view.lines[i].end)),
          ])),
      ]),
      div({ fontSize: 28, fontWeight: 600, color: COLORS.muted, marginTop: 14 }, drawableText(view.axis)),
      // Real rates carry their source on the chart itself, as well as in the caption.
      ...(view.source ? [div({ fontSize: 22, fontWeight: 600, color: COLORS.muted, opacity: 0.8, marginTop: 6 }, drawableText(view.source))] : []),
    ]);
  }
  const max = Math.max(...view.bars.map((b) => Math.abs(b.value)), 1e-9);
  const paired = view.bars.length > new Set(view.bars.map((b) => b.group)).size; // a loss and its recovery, pair by pair
  const track = CHART.width - 210 - 260;
  return div({ flexDirection: 'column', marginTop: 44, gap: paired ? 10 : 16 }, view.bars.map((b, i) => {
    const grow = easeOut(m.enter(beats[i] - 0.5, 0.5));
    const gap = paired && i > 0 && view.bars[i - 1].group !== b.group ? 18 : 0;
    return div({ alignItems: 'center', marginTop: gap, ...m.slide(Math.max(0, beats[i] - 0.6)) }, [
      div({ width: 210, fontSize: 32, fontWeight: 700, color: COLORS.muted }, drawableText(b.label)),
      div({ width: n4(Math.max(8, (Math.abs(b.value) / max) * track * grow)), height: paired ? 42 : 52, borderRadius: 12, backgroundColor: TONE[b.tone] }),
      div({ marginLeft: 20, fontSize: paired ? 44 : 52, fontWeight: 800, letterSpacing: -1.5, color: TONE[b.tone], ...m.pop(beats[i]) }, drawableText(b.shown)),
    ]);
  }));
}

/** The slide's content and, under it, its chart or its figure cards. A hand edit may drop "cards": that's none. */
function sceneBlock(slide: Slide, scene: ReelScene, m: Motion = Motion.settled, chart: ChartView | null = null): Array<El | string> {
  const cards = (scene.cards ?? []).slice(0, 2);
  return [
    visual(slide, m, !!chart), // a big figure makes room for a chart under it
    chart
      ? chartElement(chart, m)
      : cards.length
      ? div({ marginTop: 56, gap: 28 }, cards.map((c, i) =>
          div({ flexDirection: 'column', flexGrow: 1, flexBasis: 0, padding: '28px 32px', borderRadius: 28, backgroundColor: COLORS.surface, border: `2px solid ${COLORS.surfaceBorder}`, ...m.pop(m.cardAt(c.value, i)) }, [
            h('div', { fontSize: 30, fontWeight: 700, color: COLORS.muted }, drawableText(c.label)),
            h('div', { fontSize: figureSize(c.value, cards.length > 1 ? 330 : 760, 104), fontWeight: 800, letterSpacing: -4, color: sign(c.value), lineHeight: 1.1 }, drawableText(c.value)),
          ])))
      : '',
  ];
}

/** When the slide punches (a quick scale bump): as its big figure lands, and as each card or chart figure pops in. */
function punches(slide: Slide, scene: ReelScene, m: Motion, chart: ChartView | null = null): number[] {
  const at = chart ? chartBeats(chart, m).map((t) => t + 0.1) : (scene.cards ?? []).slice(0, 2).map((c, i) => m.cardAt(c.value, i) + 0.1);
  if (slide.layout === 'stat' && !m.hook) at.push(m.statLands(slide.stat));
  return at;
}

/** The slide's scale: a settle-in on a new scene, a slow push-in across it, and the punches. */
function blockMotion(slide: Slide, scene: ReelScene, m: Motion, chart: ChartView | null = null): Style {
  if (m.still) return {};
  const settle = 1.045 - 0.045 * easeOut(m.enter(0, 0.4));
  const push = 1 + 0.02 * clamp01(m.t / Math.max(m.len, 1));
  const punch = 1 + 0.035 * Math.max(0, ...punches(slide, scene, m, chart).map((at) => bump(m.t - at)));
  return { transform: `scale(${n4(settle * push * punch)})` };
}

/**
 * A caption chunk as a pill of words. `active` is the word being spoken (-1 for none): it's drawn on a teal
 * block. Every word carries the same padding whether active or not, so the line never reflows as the
 * highlight moves.
 */
function captionPill(caption: string, active = -1, style: Style = {}): El {
  const words = drawableText(caption).split(/\s+/).filter(Boolean);
  return div({ padding: '20px 26px', borderRadius: 26, backgroundColor: 'rgba(5,12,21,0.82)', border: `2px solid ${COLORS.surfaceBorder}`, fontSize: 58, fontWeight: 800, lineHeight: 1.2, flexWrap: 'wrap', justifyContent: 'center', ...style },
    words.map((w, i) => h('span', {
      padding: '0 9px', margin: '1px 1px', borderRadius: 12,
      color: i === active ? COLORS.bgBottom : /\d/.test(w) ? COLORS.teal : COLORS.text,
      backgroundColor: i === active ? COLORS.teal : 'rgba(0,0,0,0)',
    }, w)));
}

/** What the caption shows: a chunk, the word being spoken in it, and how far the chunk has popped in. */
export interface CaptionState {
  text: string;
  active: number;
  pop: number;
}

/**
 * The background: the brand gradient with two soft glows that drift slowly, or a generated photo (reel-art.ts)
 * full-bleed with a slow zoom under a dark scrim so the type stays readable. The hook's photo is meant to be seen;
 * the one behind every other scene sits under figures and charts, so its scrim is darker.
 */
function backdrop(m: Motion, image?: string): El[] {
  const drift = m.still ? 0 : Math.sin((m.t / Math.max(m.len, 1)) * Math.PI) * 40;
  const glows = [
    h('div', { position: 'absolute', top: n4(-300 + drift), right: n4(-320 + drift), width: 900, height: 900, borderRadius: 9999, backgroundImage: 'radial-gradient(circle, rgba(45,212,191,0.20) 0%, rgba(45,212,191,0) 70%)' }),
    h('div', { position: 'absolute', bottom: n4(120 + drift), left: n4(-360 - drift), width: 900, height: 900, borderRadius: 9999, backgroundImage: 'radial-gradient(circle, rgba(31,111,184,0.20) 0%, rgba(31,111,184,0) 70%)' }),
  ];
  if (!image) return glows;
  const zoom = m.still ? 1.04 : 1.04 + 0.05 * clamp01(m.t / Math.max(m.len, 1));
  const scrim = m.hook ? [0.72, 0.55, 0.9] : [0.84, 0.78, 0.94];
  return [
    h('img', { position: 'absolute', top: 0, left: 0, width: W, height: H, objectFit: 'cover', transform: `scale(${n4(zoom)})` }, undefined, { src: image, width: W, height: H }),
    h('div', { position: 'absolute', top: 0, left: 0, width: W, height: H, backgroundImage: `linear-gradient(180deg, ${scrim.map((a, i) => `${alpha(COLORS.bgBottom, a)} ${[0, 45, 100][i]}%`).join(', ')})` }),
  ];
}

function frameElement(
  slide: Slide,
  scene: ReelScene,
  index: number,
  total: number,
  caption: CaptionState | null,
  m: Motion = Motion.settled,
  image?: string,
  chart: ChartView | null = null,
): El {
  const dot = 14 + 26 * easeOut(m.enter(0, 0.3));
  return div(
    { width: W, height: H, position: 'relative', fontFamily: 'Jakarta', color: COLORS.text, backgroundImage: `linear-gradient(170deg, ${COLORS.bgTop} 0%, ${COLORS.bgBottom} 100%)` },
    [
      ...backdrop(m, image),
      // Header, just under Instagram's top bar: brand and progress dots.
      div({ position: 'absolute', top: 240, left: 90, right: 90, alignItems: 'center', justifyContent: 'space-between' }, [
        div({ alignItems: 'center', gap: 16 }, [img(Z_MARK_DATA_URI, 52), h('div', { fontSize: 38, fontWeight: 800, letterSpacing: -0.5 }, 'zenlot')]),
        div({ gap: 10 }, Array.from({ length: total }, (_, i) =>
          div({ width: i === index ? n4(dot) : 14, height: 14, borderRadius: 7, backgroundColor: i === index ? COLORS.teal : 'rgba(255,255,255,0.22)' }))),
      ]),
      // The slide, centred between the header and the caption.
      div({ position: 'absolute', top: BLOCK.top, height: BLOCK.height, left: 90, right: 90, flexDirection: 'column', justifyContent: 'center', ...blockMotion(slide, scene, m, chart) }, sceneBlock(slide, scene, m, chart)),
      // Caption: low, above Instagram's overlay, and narrower on the right where its buttons are.
      caption?.text
        ? div({ position: 'absolute', top: CAPTION_BOX.top, left: 70, right: 150, height: CAPTION_BOX.height, alignItems: 'center', justifyContent: 'center' },
            captionPill(caption.text, caption.active, caption.pop >= 1 ? {} : { transform: `scale(${n4(0.9 + 0.1 * easeBack(caption.pop))})` }))
        : '',
      h('div', { position: 'absolute', top: 1468, left: 90, fontSize: 26, fontWeight: 700, color: COLORS.muted }, `${HANDLE} · Education, not financial advice`),
    ],
  );
}

const svgOf = (el: El) => drawSvg(el, { width: W, height: H, fonts: loadFonts() });

function slideFor(post: Pick<CalendarPost, 'slides'>, scene: ReelScene): Slide {
  const slide = post.slides[scene.slide];
  if (!slide) throw new Error(`Reel scene points at slide ${scene.slide + 1}, which doesn't exist`);
  return normalizeSlide(slide);
}

/** One finished frame as SVG: the scene's slide with every animation done and one caption chunk ('' for the cover). */
export async function reelFrameSvg(post: Pick<CalendarPost, 'slides'>, scene: ReelScene, caption: string, image?: string): Promise<string> {
  return svgOf(frameElement(slideFor(post, scene), scene, scene.slide, post.slides.length, { text: caption, active: -1, pop: 1 }, Motion.settled, image, chartFor(post, scene)));
}

/** A scene's voice line and its timings, once recorded: everything a frame at any moment needs. */
export interface TimedScene {
  scene: ReelScene;
  /** Seconds on screen. */
  len: number;
  /** Seconds of speech. */
  spoken: number;
  /** When each caption chunk starts (chunkStarts). */
  chunks: number[];
  /** When each word is said (wordStarts). */
  words: number[];
}

/** Who says what when, as a lookup for Motion: the first word whose pieces contain the text's pieces. */
function saidIn(say: string, words: number[]): (text: string) => number | undefined {
  const spoken = say.trim().split(/\s+/).filter(Boolean).map(pieces);
  return (text) => {
    const want = pieces(text);
    if (!want.length) return undefined;
    const i = spoken.findIndex((ps) => ps.some((_, k) => want.every((w, j) => ps[k + j] === w)));
    return i < 0 ? undefined : words[i];
  };
}

/** The caption at `t` seconds into a scene: its chunk, the word being said, and the chunk's pop-in. */
export function captionAt(timed: TimedScene, t: number): CaptionState | null {
  const parts = captionChunks(timed.scene.say);
  let j = -1;
  for (let i = 0; i < parts.length; i++) if (timed.chunks[i] <= t) j = i;
  if (j < 0) j = 0;
  const end = j + 1 < parts.length ? parts[j + 1].from : timed.words.length;
  let active = -1;
  if (t <= timed.spoken + 0.25) for (let w = parts[j].from; w < end; w++) if (timed.words[w] - 0.04 <= t) active = w - parts[j].from;
  return { text: parts[j].text, active, pop: clamp01((t - timed.chunks[j]) / 0.14) };
}

/** A count-up ticks on this many even steps of the roll (fewer if the figure has fewer values to show). */
const TICK_STEPS = 12;
/** No ticks this close to the landing (the hit covers it), and none closer together: a quick roll patters, not buzzes. */
const TICK_GAP = 0.06;

/**
 * When a counting figure ticks, in seconds into its scene, on frames as the viewer sees them. It ticks as the roll
 * passes each of TICK_STEPS even steps, and only if the number on screen has changed since the last tick (so "3x"
 * ticks three times, not twelve). The roll is fast then slows, so the ticks start quick and spread out into the
 * landing. None for a figure that doesn't count ("2:1").
 */
export function countTicks(stat: string, scene: Motion): number[] {
  if (scene.hook || countTo(stat, 0) === stat) return []; // already landed, or shown as it is: nothing rolls
  const lands = scene.statLands(stat);
  const ticks: number[] = [];
  let step = 0;
  let shown = countTo(stat, 0);
  for (let f = 1; f / FPS < lands - TICK_GAP; f++) {
    const t = f / FPS;
    const c = scene.at(t).counting(stat);
    const now = countTo(stat, c);
    const reached = Math.floor(c * TICK_STEPS);
    if (reached > step && now !== shown && (!ticks.length || t - ticks[ticks.length - 1] >= TICK_GAP)) {
      ticks.push(Number(t.toFixed(4)));
      shown = now;
    }
    step = Math.max(step, reached);
  }
  return ticks;
}

/**
 * The sound effects, on the beats the picture already has: a whoosh into each new scene, a pop as each figure card
 * appears, ticks as a big number counts up and a hit as it lands. The hook has none: it's on screen from the first
 * frame.
 */
export function reelSoundCues(post: Pick<CalendarPost, 'slides'>, timed: TimedScene[], starts: number[]): SoundCue[] {
  const cues: SoundCue[] = [];
  timed.forEach((t, k) => {
    if (!k) return;
    const m = new Motion(0, t.len, false, saidIn(t.scene.say, t.words));
    const slide = slideFor(post, t.scene);
    cues.push({ kind: 'whoosh', at: Math.max(0, starts[k] - WHOOSH_PEAK) }); // so it peaks on the cut
    // A beat that would fall after the scene has cut away isn't seen, so it isn't heard either.
    const inScene = (at: number) => at < t.len - 0.1;
    const chart = chartFor(post, t.scene);
    const pops = chart ? chartBeats(chart, m) : (t.scene.cards ?? []).slice(0, 2).map((c, i) => m.cardAt(c.value, i));
    for (const at of pops) if (inScene(at)) cues.push({ kind: 'pop', at: starts[k] + at });
    if (slide.layout === 'stat' && inScene(m.statLands(slide.stat))) {
      cues.push({ kind: 'hit', at: starts[k] + m.statLands(slide.stat) });
      for (const at of countTicks(slide.stat, m)) cues.push({ kind: 'tick', at: starts[k] + at });
    }
  });
  return cues.sort((a, b) => a.at - b.at);
}

/** One frame of scene `index` at `t` seconds into it. */
export async function reelMotionFrameSvg(post: Pick<CalendarPost, 'slides'>, timed: TimedScene, index: number, t: number, image?: string): Promise<string> {
  const { scene } = timed;
  const m = new Motion(t, timed.len, index === 0, saidIn(scene.say, timed.words));
  return svgOf(frameElement(slideFor(post, scene), scene, scene.slide, post.slides.length, captionAt(timed, t), m, image, chartFor(post, scene)));
}

/** The drawn size of an element laid out in a column `width` wide, from its pixels (satori never reports overflow). */
async function measure(children: Child, width: number): Promise<{ width: number; height: number }> {
  const canvas = { width: width + 300, height: 2400 };
  const root = div({ width: canvas.width, height: canvas.height, alignItems: 'flex-start', fontFamily: 'Jakarta', color: COLORS.text },
    div({ flexDirection: 'column', width, flexShrink: 0 }, children));
  const svg = await drawSvg(root, { ...canvas, fonts: loadFonts() });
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
    const key = JSON.stringify([scene.slide, scene.cards ?? [], scene.chart ?? null]);
    if (!seen.has(key)) {
      seen.add(key);
      const box = await measure(sceneBlock(normalizeSlide(slide), scene, Motion.settled, chartFor(post, scene)), BLOCK.width);
      if (box.height > BLOCK.height) issues.push(`${where}: slide ${scene.slide + 1} is ${box.height - BLOCK.height}px too tall for the Reel frame and would run under the caption; shorten it, drop a card or the chart`);
      if (box.width > BLOCK.width + 2) issues.push(`${where}: slide ${scene.slide + 1} runs ${box.width - BLOCK.width}px past the edge of the Reel frame`);
    }
    for (const chunk of captionChunks(scene.say)) {
      const box = await measure(captionPill(chunk.text), CAPTION_BOX.width);
      if (box.height > CAPTION_BOX.height || box.width > CAPTION_BOX.width + 2) issues.push(`${where}: the caption "${chunk.text}" doesn't fit its box (use shorter words)`);
    }
  }
  return [...new Set(issues)];
}

/** The cover: scene 1 without a caption (on the hook's background, if it has one), as a 1080x1920 JPEG. */
export async function reelCover(post: Pick<CalendarPost, 'slides' | 'reel'>, image?: string): Promise<Buffer> {
  const scene = post.reel?.scenes[0];
  if (!scene) throw new Error('Reel has no scenes');
  const rendered = new Resvg(await reelFrameSvg(post, scene, '', image), { fitTo: { mode: 'width', value: W } }).render();
  return jpeg.encode({ data: Buffer.from(rendered.pixels), width: rendered.width, height: rendered.height }, 92).data;
}

/**
 * Fingerprint of everything a Reel is made from that can be reproduced: the script, every frame and the voice
 * settings. Not the take itself (see the top of this file).
 */
export async function reelFingerprint(post: Pick<CalendarPost, 'slides' | 'reel'>): Promise<string> {
  if (!post.reel) throw new Error('not a Reel');
  const h = crypto.createHash('sha256');
  // A market chart's rates count (the chart draws them), but not the day they were fetched: that changes every run.
  h.update(JSON.stringify([REEL_RENDERER, REEL_VOICE, scenesForHash(post.reel.scenes, 'keep')]));
  const sound = soundSignature(loadKit(), post.reel.from);
  if (sound) h.update(JSON.stringify(sound)); // left out with no kit, so voice-only Reels keep their fingerprints
  for (const scene of post.reel.scenes) {
    for (const chunk of captionChunks(scene.say)) h.update(await reelFrameSvg(post, scene, chunk.text));
  }
  h.update(await reelFrameSvg(post, post.reel.scenes[0], ''));
  // The backgrounds as asked for (the images themselves are made once, like the voice). Left out with none, so
  // Reels without them keep their fingerprints.
  const art = post.reel.art;
  if (art) h.update(JSON.stringify([ART_MODEL, ...ART_ROLES.map((role) => (art[role]?.prompt.trim() ? artPrompt(art[role].prompt, role) : ''))]));
  return h.digest('hex').slice(0, 16);
}

// ---------------------------------------------------------------------------
// Voice
// ---------------------------------------------------------------------------

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const SPEECH_RATE = 24_000;
const SPEECH_TIMEOUT_MS = 90_000;

/** 16-bit mono PCM with a WAV header. */
export function pcmToWav(pcm: Buffer, rate = SPEECH_RATE): Buffer {
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + pcm.length, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); // PCM
  head.writeUInt16LE(1, 22); // mono
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}

/**
 * One take over a Realtime socket. The model is a conversational one, so it is told to read the line and nothing
 * else; `said` is its own transcript of what it spoke, for the caller to check.
 */
function realtimeTake(text: string): Promise<{ wav: Buffer; said: string }> {
  if (!env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is needed for the Reel voice');
  return new Promise((resolve, reject) => {
    // Node's WebSocket takes headers here; the DOM type only knows about subprotocols.
    const options = { headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}` } } as unknown as string[];
    const ws = new WebSocket(`wss://api.openai.com/v1/realtime?model=${REEL_VOICE.model}`, options);
    const audio: Buffer[] = [];
    let said = '';
    let settled = false;
    const finish = (err: Error | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ws.close();
      if (err) reject(err);
      else resolve({ wav: pcmToWav(Buffer.concat(audio)), said });
    };
    const timer = setTimeout(() => finish(new Error('timed out')), SPEECH_TIMEOUT_MS);
    const send = (event: object) => ws.send(JSON.stringify(event));
    ws.addEventListener('open', () => {
      send({
        type: 'session.update',
        session: {
          type: 'realtime',
          output_modalities: ['audio'],
          instructions:
            'You are a voiceover artist. Read the script you are given aloud exactly as written, word for word. Never answer it, ' +
            `add to it, skip or reword anything. Delivery: ${REEL_VOICE.instructions}`,
          audio: { output: { format: { type: 'audio/pcm', rate: SPEECH_RATE }, voice: REEL_VOICE.voice } },
        },
      });
      send({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `Script:\n${text}` }] } });
      send({ type: 'response.create' });
    });
    ws.addEventListener('message', (message) => {
      const event = JSON.parse(String(message.data));
      if (event.type === 'response.output_audio.delta') audio.push(Buffer.from(event.delta, 'base64'));
      else if (event.type === 'response.output_audio_transcript.done') said += `${event.transcript} `;
      else if (event.type === 'error') finish(new Error(event.error?.message ?? 'Realtime error'));
      else if (event.type === 'response.done') {
        const status = event.response?.status;
        if (status !== 'completed' || !audio.length) finish(new Error(`response ${status}: ${JSON.stringify(event.response?.status_details ?? null)}`));
        else finish(null);
      }
    });
    ws.addEventListener('error', () => finish(new Error('connection failed')));
    ws.addEventListener('close', (e) => finish(new Error(`connection closed (${e.code} ${e.reason})`)));
  });
}

/**
 * Did the voice say the line and nothing else? Punctuation, case and spacing don't count, but numbers must match:
 * decimal points and signs stay, and two numbers side by side never run together.
 */
export function readVerbatim(script: string, said: string): boolean {
  const flat = (s: string) => {
    const spelled = s
      .toLowerCase()
      .replace(/%/g, ' percent ')
      .replace(/(\d),(?=\d{3})/g, '$1')
      .replace(/(^|[^a-z0-9])[-−–](?=[$€£]?\.?\d)/g, '$1 minus ') // a sign, not the dash in "4-8"
      .replace(/\+(?=[$€£]?\.?\d)/g, ' plus ')
      .replace(/(^|[^\d])\.(?=\d)/g, '$10.');
    const tokens = spelled.match(/\d+(?:\.\d+)*|[a-z]+/g) ?? [];
    return tokens.map((t, i) => (/^\d/.test(t) && /^\d/.test(tokens[i - 1] ?? '') ? `|${t}` : t)).join('');
  };
  return flat(script) === flat(said);
}

/** One take of a line, as WAV. A take that strays from the script is thrown away and recorded again. */
export async function speak(text: string): Promise<Buffer> {
  let last = '';
  for (const wait of [0, 4_000, 15_000]) {
    if (wait) await sleep(wait);
    try {
      const take = await realtimeTake(text);
      if (readVerbatim(text, take.said)) return take.wav;
      last = `the voice said "${take.said.trim()}" instead of "${text}"`;
    } catch (err) {
      last = err instanceof Error ? err.message : String(err);
    }
    console.warn(`  [Reel] voice take rejected: ${last}`);
  }
  throw new Error(`OpenAI Realtime voice failed (${last})`);
}

/**
 * What times the words of a take: Gemini speech to text (it replaced OpenAI's whisper-1, which shuts down on
 * 26 Feb 2027 and whose own successors don't time words).
 */
const WORD_TIMER = {
  url: 'https://generativelanguage.googleapis.com/v1beta/interactions',
  revision: '2026-05-20',
  model: 'gemini-3.5-transcribe',
  timeoutMs: 60_000,
};

/** The words in a transcription answer, with their start times ("0.400s") in seconds: NaN if missing or not exactly that. */
export function wordsFrom(response: unknown): Heard[] {
  const steps = (response as { steps?: Array<{ content?: Array<{ annotations?: Array<{ type?: string; text?: string; start_offset?: unknown }> }> }> })?.steps ?? [];
  return steps
    .flatMap((step) => step.content ?? [])
    .flatMap((block) => block.annotations ?? [])
    .filter((a) => a.type === 'word_info' && pieces(a.text ?? '').length)
    .map((a) => ({ text: a.text!, start: Number(/^(\d+(?:\.\d+)?)s$/.exec(String(a.start_offset))?.[1] ?? NaN) }));
}

/** How far a time may stray past the take's end or behind the latest one before it: times come rounded to 0.1s. */
const TIME_SLACK = 0.15;

/**
 * The words with rounding jitter smoothed out (in order, inside the take), or null if their times can't be trusted:
 * one is unreadable, outside the take or well behind an earlier one, or half the words or more share another's time.
 */
export function trustedTimes(words: Heard[], seconds: number): Heard[] | null {
  let latest = 0;
  const out: Heard[] = [];
  for (const { text, start } of words) {
    if (!(start >= latest - TIME_SLACK && start <= seconds + TIME_SLACK)) return null; // NaN fails too
    latest = Math.min(seconds, Math.max(latest, start));
    out.push({ text, start: latest });
  }
  const distinct = new Set(out.map((w) => w.start)).size;
  return out.length > 1 && distinct * 2 <= out.length ? null : out;
}

/** When each word of a take was heard, as word pieces with their start times. Null if it couldn't be read. */
export async function hear(wav: Buffer, waits: readonly number[] = [0, 4_000, 15_000]): Promise<Heard[] | null> {
  const key = env.GEMINI_API_KEY;
  let last = 'GEMINI_API_KEY is not set';
  for (const wait of key ? waits : []) {
    if (wait) await sleep(wait);
    try {
      const res = await fetch(WORD_TIMER.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Api-Revision': WORD_TIMER.revision, 'x-goog-api-key': key! },
        body: JSON.stringify({
          model: WORD_TIMER.model,
          input: [{ type: 'audio', data: wav.toString('base64'), mime_type: 'audio/wav' }],
          generation_config: { transcription_config: { language_codes: ['en-US'], mode: { type: 'verbatim', timestamp_granularities: ['word'] } } },
        }),
        signal: AbortSignal.timeout(WORD_TIMER.timeoutMs),
      });
      if (res.ok) {
        const words = wordsFrom(await res.json());
        const timed = trustedTimes(words, wavSeconds(wav));
        if (timed?.length) return timed.flatMap((w) => pieces(w.text).map((text) => ({ text, start: w.start })));
        last = words.length ? 'the word times are missing, out of order, bunched up or outside the recording' : 'no words heard';
        break;
      }
      last = `${res.status}: ${(await res.text()).slice(0, 200)}`;
      if (res.status !== 429 && res.status < 500) break;
    } catch (err) {
      last = err instanceof Error ? err.message : String(err); // network error: worth another try
    }
  }
  console.warn(`  [Reel] word timings unavailable, captions timed by length: ${last}`);
  return null;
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

/**
 * Worker threads that turn frame SVGs into raw RGBA pixels. resvg is single-threaded and does nearly all of a
 * frame's work (a few hundred ms at 1080x1920), so frames are rasterized on every core but one.
 */
function rasterPool(): { size: number; render: (svg: string) => Promise<Buffer>; close: () => Promise<void> } {
  const size = Math.max(1, Math.min(8, (os.availableParallelism?.() ?? os.cpus().length) - 1));
  const code = `
    const { parentPort, workerData } = require('worker_threads');
    const { Resvg } = require(workerData.resvg);
    parentPort.on('message', ({ id, svg }) => {
      // resvg's buffer is native memory, which can't be transferred: copy it into one that can.
      const pixels = new Uint8Array(new Resvg(svg, { fitTo: { mode: 'width', value: workerData.width } }).render().pixels);
      parentPort.postMessage({ id, pixels }, [pixels.buffer]);
    });`;
  const pending = new Map<number, { resolve: (b: Buffer) => void; reject: (e: Error) => void }>();
  const workers = Array.from({ length: size }, () => {
    const w = new Worker(code, { eval: true, workerData: { resvg: require.resolve('@resvg/resvg-js'), width: W } });
    w.on('message', ({ id, pixels }: { id: number; pixels: Uint8Array }) => {
      pending.get(id)?.resolve(Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength));
      pending.delete(id);
    });
    w.on('error', (err) => {
      for (const p of pending.values()) p.reject(err);
      pending.clear();
    });
    return w;
  });
  let next = 0;
  return {
    size,
    render: (svg) =>
      new Promise((resolve, reject) => {
        const id = next++;
        pending.set(id, { resolve, reject });
        workers[id % size].postMessage({ id, svg });
      }),
    close: async () => {
      await Promise.all(workers.map((w) => w.terminate()));
    },
  };
}

/**
 * Encodes frames piped in as raw RGBA (input 0, `-i pipe:0`), with whatever other inputs and options `args` adds.
 * Waits for ffmpeg to drain before writing more, so only a frame or two is ever held in memory. If ffmpeg dies,
 * it fails with ffmpeg's error rather than waiting; if a frame can't be drawn, it stops ffmpeg. Either way the
 * cut-short `output` file is removed.
 */
export async function encode(args: string[], frames: AsyncIterable<Buffer>, output?: string): Promise<void> {
  const proc = spawn(FFMPEG(), ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-r', String(FPS), '-i', 'pipe:0', ...args], { stdio: ['pipe', 'ignore', 'pipe'] });
  let stderr = '';
  proc.stderr.on('data', (d: Buffer) => (stderr = (stderr + d.toString()).slice(-4000)));
  const done = new Promise<number>((resolve, reject) => {
    proc.on('error', (err: NodeJS.ErrnoException) =>
      reject(err.code === 'ENOENT' ? new Error(`ffmpeg is not installed (or set FFMPEG_PATH); it's needed to make Reels`) : err));
    proc.on('close', (code) => resolve(code ?? 1));
  });
  done.catch(() => undefined); // awaited below; this only stops a spawn failure being "unhandled" while frames are drawn
  // Settles once ffmpeg has gone: a closed pipe never emits 'drain', so every wait for it races this.
  const gone = new Promise<void>((resolve) => {
    proc.once('close', () => resolve());
    proc.once('error', () => resolve());
    proc.stdin.once('close', () => resolve());
  });
  proc.stdin.on('error', () => undefined); // ffmpeg quit early: its exit code and stderr say why
  try {
    for await (const frame of frames) {
      if (proc.exitCode !== null || proc.stdin.destroyed) break;
      if (!proc.stdin.write(frame)) await Promise.race([new Promise((r) => proc.stdin.once('drain', r)), gone]);
    }
  } catch (err) {
    // A frame couldn't be drawn: stop ffmpeg rather than let it finish a cut-short video at the real path.
    proc.kill('SIGKILL');
    await done.catch(() => undefined);
    if (output) fs.rmSync(output, { force: true });
    throw err;
  } finally {
    proc.stdin.end();
  }
  const code = await done;
  if (code !== 0) {
    if (output) fs.rmSync(output, { force: true });
    throw new Error(`ffmpeg failed: ${stderr.trim().split('\n').slice(-3).join(' | ')}`);
  }
}

/**
 * Records the voice and assembles the Reel. Needs ffmpeg and OPENAI_API_KEY (and GEMINI_API_KEY, or
 * captions are timed by length). Writes `<outDir>/<post id>.mp4`.
 *
 * Every frame is drawn (30 a second) from the scene's timeline: what has entered, what's counting, which caption
 * word is being said. Scenes cut hard into each other; a frame identical to the one before isn't drawn twice.
 */
export async function renderReel(post: Pick<CalendarPost, 'id' | 'slides' | 'reel'>, outDir: string, backdrops: ReelBackdrops = {}): Promise<RenderedReel> {
  const scenes = post.reel?.scenes ?? [];
  if (!scenes.length) throw new Error('Reel has no scenes');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'zenlot-reel-'));
  try {
    const voices: string[] = [];
    const timed: TimedScene[] = [];
    const unaligned: string[] = [];
    for (const [k, scene] of scenes.entries()) {
      // The take, then a cleaned-up copy: a touch faster at the same pitch, 48 kHz mono.
      const raw = path.join(work, `take-${k}.wav`);
      fs.writeFileSync(raw, await speak(scene.say));
      const wav = path.join(work, `voice-${k}.wav`);
      ffmpeg(['-i', raw, '-af', `atempo=${REEL_VOICE.tempo}`, '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', wav]);
      voices.push(wav);
      const take = fs.readFileSync(wav);
      const spoken = wavSeconds(take);
      const heard = await hear(take);
      const { starts } = chunkStarts(scene.say, spoken, heard);
      const problem = timingProblem(scene.say, spoken, heard);
      if (problem) unaligned.push(`scene ${k + 1} (${problem})`);
      const len = spoken + REEL_VOICE.gap + (k === scenes.length - 1 ? 0.8 : 0);
      timed.push({ scene, len, spoken, chunks: starts, words: wordStarts(scene.say, spoken, heard) });
    }
    if (unaligned.length) console.warn(`  [Reel] some captions are timed by length, not by the voice: ${unaligned.join('; ')}`);

    // Each line starts where its scene starts.
    const starts: number[] = [];
    let total = 0;
    for (const t of timed) {
      starts.push(total);
      total += t.len;
    }
    const count = Math.round(total * FPS);
    const pool = rasterPool();
    async function* frames(): AsyncGenerator<Buffer> {
      // Lays frames out (satori, quick) in order and rasterizes them (resvg, slow) in parallel, a few ahead.
      const ahead: Array<Promise<Buffer>> = [];
      let lastSvg = '';
      let last: Promise<Buffer> = Promise.resolve(Buffer.alloc(0));
      let k = 0;
      let f = 0;
      while (f < count || ahead.length) {
        while (f < count && ahead.length < pool.size * 2) {
          const t = f / FPS;
          while (k + 1 < timed.length && t >= starts[k + 1]) k++;
          const svg = await reelMotionFrameSvg(post, timed[k], k, t - starts[k], backdropFor(backdrops, k));
          if (svg !== lastSvg) {
            last = pool.render(svg);
            last.catch(() => undefined); // awaited in order below; this only stops an early failure being "unhandled"
            lastSvg = svg;
          }
          ahead.push(last);
          f++;
        }
        yield await ahead.shift()!;
      }
    }

    // Voice polish (rumble cut, presence, gentle compression), then Reels loudness: about -14 LUFS, peaks under -1.5 dBTP.
    const af = voices.map((_, k) =>
      `[${k + 1}:a]highpass=f=80,equalizer=f=3200:t=q:w=1:g=3,acompressor=threshold=-20dB:ratio=3:attack=5:release=90:makeup=2,adelay=${Math.round(starts[k] * 1000)}:all=1[a${k}]`);
    af.push(`${voices.map((_, k) => `[a${k}]`).join('')}amix=inputs=${voices.length}:normalize=0[voice]`);
    // The music bed and the effects (reel-sound.ts), if there's a kit.
    const sound = soundMix({ kit: loadKit(), seed: post.reel!.from, voice: '[voice]', first: voices.length + 1, total, cues: reelSoundCues(post, timed, starts) });
    af.push(...sound.filters, `${sound.out}loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000,apad[a]`);

    fs.mkdirSync(outDir, { recursive: true });
    const file = path.join(outDir, `${post.id}.mp4`);
    await encode([...voices.flatMap((v) => ['-i', v]), ...sound.inputs,
      '-filter_complex', af.join(';'), '-map', '0:v', '-map', '[a]', '-t', total.toFixed(3), // apad is endless: cut at the video's length
      '-c:v', 'libx264', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-r', String(FPS), '-g', String(FPS * 2), '-maxrate', '20M', '-bufsize', '20M', '-crf', '19',
      '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2', '-movflags', '+faststart', file], frames(), file).finally(() => pool.close());
    const cover = await reelCover(post, backdrops.hook);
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
    // The backgrounds this take was made with (kept ones only: nothing is made for a take that's already recorded).
    // On live runs a background kept from a dry run is uploaded here too, like the take itself below.
    const cover = await reelCover(post, (await reelBackdrops(week, post, { make: false, live })).hook);
    if (kept.url) return { video: kept, cover };
    // A take made earlier on this machine (a dry run) that nobody has had a link to: upload it rather than record again.
    if (kept.file && fs.existsSync(kept.file)) {
      if (live) await upload(week, post.id, kept, fs.readFileSync(kept.file), cover);
      return { video: kept, cover };
    }
  }

  console.log(`  🎬 Recording and assembling the Reel ${post.id}...`);
  const backdrops = await reelBackdrops(week, post, { make: true, live });
  const r = await renderReel(post, path.join('out', 'instagram', week), backdrops);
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
