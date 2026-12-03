import zlib from 'zlib';
import { lintCopy } from '../content/brand-guard';
import { loadFonts } from './brand';
import { mondayOf } from './calendar';
import { eventIssues, postFields } from './events';
import { layoutIssues } from './layout-check';
import { seriesMatches } from './market-rules';
import { mathIssues, textMathIssues } from './math-check';
import { artIssues } from './reel-art-rules';
import { chartInputIssues, chartView, marketSayIssue, sceneChart, type OnSlides } from './reel-chart';
import { SCREENS } from './screens';
import type { Ask } from './templates';
import type { ReelChart, ReelPlan, Slide } from './types';

// ---------------------------------------------------------------------------
// Slide QA: runs before a post is planned, previewed or published.
//
// 1. Glyph check. Satori draws a character the font doesn't have as an empty
//    box (2026-W48-wed-3 shipped "0.6□ □ 7.8%"). We read the real character
//    table (cmap) out of the WOFF files the renderer loads, swap common maths
//    symbols for plain-text versions, and block anything still missing, plus
//    code notation ("0.6^5", "~"): maths on slides is written in words.
// 2. Brand check: the same rules X and Reddit use (src/content/brand-guard.ts).
// 3. Layout check: text that would overflow the slide (layout-check.ts).
// 4. Maths check: sums, recovery and streak figures recomputed (math-check.ts).
// 5. Screen figures: a worked example must match the app screen it sits next
//    to, or the screen slide must say what the screen's figures are.
// 6. Market events: no wrong dates or market views beside a named event (events.ts).
// 7. Reels: the spoken script gets the same checks, and may only say numbers
//    that are on the slides (reelIssues).
// ---------------------------------------------------------------------------

/** Reads the set of code points a WOFF font can draw. */
function woffCodepoints(woff: Buffer): Set<number> {
  if (woff.toString('ascii', 0, 4) !== 'wOFF') throw new Error('not a WOFF font');
  const numTables = woff.readUInt16BE(12);
  let cmap: Buffer | null = null;
  for (let i = 0; i < numTables; i++) {
    const e = 44 + i * 20;
    if (woff.toString('ascii', e, e + 4) !== 'cmap') continue;
    const offset = woff.readUInt32BE(e + 4);
    const compLength = woff.readUInt32BE(e + 8);
    const origLength = woff.readUInt32BE(e + 12);
    const raw = woff.subarray(offset, offset + compLength);
    cmap = compLength < origLength ? zlib.inflateSync(raw) : raw;
  }
  if (!cmap) throw new Error('font has no cmap table');

  // Prefer the full-Unicode subtable (format 12), else the BMP one (format 4).
  const subtables: Array<{ format: number; at: number }> = [];
  for (let i = 0; i < cmap.readUInt16BE(2); i++) {
    const at = cmap.readUInt32BE(4 + i * 8 + 4);
    subtables.push({ format: cmap.readUInt16BE(at), at });
  }
  const pick = subtables.find((s) => s.format === 12) ?? subtables.find((s) => s.format === 4);
  if (!pick) throw new Error('font has no usable cmap subtable');

  const out = new Set<number>();
  const t = pick.at;
  if (pick.format === 12) {
    const groups = cmap.readUInt32BE(t + 12);
    for (let g = 0; g < groups; g++) {
      const start = cmap.readUInt32BE(t + 16 + g * 12);
      const end = cmap.readUInt32BE(t + 20 + g * 12);
      for (let c = start; c <= end; c++) out.add(c);
    }
    return out;
  }

  const segCount = cmap.readUInt16BE(t + 6) / 2;
  const endAt = t + 14;
  const startAt = endAt + segCount * 2 + 2;
  const deltaAt = startAt + segCount * 2;
  const rangeAt = deltaAt + segCount * 2;
  for (let s = 0; s < segCount; s++) {
    const end = cmap.readUInt16BE(endAt + s * 2);
    const start = cmap.readUInt16BE(startAt + s * 2);
    const delta = cmap.readInt16BE(deltaAt + s * 2);
    const rangeOffset = cmap.readUInt16BE(rangeAt + s * 2);
    for (let c = start; c <= end && c !== 0xffff; c++) {
      let glyph: number;
      if (rangeOffset === 0) glyph = (c + delta) & 0xffff;
      else {
        glyph = cmap.readUInt16BE(rangeAt + s * 2 + rangeOffset + (c - start) * 2);
        if (glyph !== 0) glyph = (glyph + delta) & 0xffff;
      }
      if (glyph !== 0) out.add(c);
    }
  }
  return out;
}

let coverage: { body: Set<number>; mono: Set<number> } | null = null;

/** Characters every loaded weight can draw (body text), and the subset Mono can also draw (kickers). */
function fontCoverage() {
  if (coverage) return coverage;
  const sets = loadFonts().map((f) => ({ name: f.name, cps: woffCodepoints(f.data) }));
  const intersect = (list: Set<number>[]) => new Set([...list[0]].filter((c) => list.every((s) => s.has(c))));
  const body = intersect(sets.filter((s) => s.name !== 'Mono').map((s) => s.cps));
  const mono = intersect([body, ...sets.filter((s) => s.name === 'Mono').map((s) => s.cps)]);
  coverage = { body, mono };
  return coverage;
}

// Plain-text stand-ins for symbols the model likes to use in maths.
const REPLACEMENTS: Record<string, string> = {
  '→': '->', '←': '<-', '⇒': '=>', '≤': '<=', '≥': '>=', '≠': '!=',
  '…': '...', '✓': '', '✔': '', '✗': 'x', '✘': 'x', '•': '-', '·': '-', '√': 'sqrt ', '∞': 'infinity',
};

/** Swaps characters the font can't draw for plain-text versions. Returns the new text and what changed. */
export function plainText(text: string, supported: Set<number>): { text: string; changes: string[] } {
  const changes: string[] = [];
  // "~$10 a pip" reads fine as "about $10 a pip". Between two figures ("25 pips ~ $250") it stands for "=", so that is left to be blocked.
  let out = text.replace(/(^|\(|(?<!\d[\s-]?)\b[A-Za-z]{2,}[,:]?\s)\s*([~≈≃∼])\s?(?=[$€£]?\d)/g, (_, before: string, sign: string) => {
    const word = /^(?:about|around|roughly|nearly|almost|approximately)\s$/i.test(before) ? '' : 'about ';
    changes.push(`"${sign}" -> "${word.trim()}"`);
    return before + word;
  });
  out = [...out]
    .map((ch) => {
      const rep = REPLACEMENTS[ch];
      if (rep === undefined || supported.has(ch.codePointAt(0)!)) return ch;
      changes.push(`"${ch}" -> "${rep}"`);
      return rep;
    })
    .join('');
  return { text: out, changes };
}

function missingGlyphs(text: string, supported: Set<number>): string[] {
  const missing = new Set<string>();
  for (const ch of text) {
    if (ch === '\n') continue;
    if (!supported.has(ch.codePointAt(0)!)) missing.add(ch);
  }
  return [...missing];
}

/** Text as the slide font will draw it, maths symbols swapped for plain text. Used for Reel captions. */
export function drawableText(text: string): string {
  return plainText(text, fontCoverage().body).text;
}

type TextField = 'kicker' | 'title' | 'body' | 'stat';
const TEXT_FIELDS: TextField[] = ['kicker', 'title', 'body', 'stat'];

/** Returns a copy of the slide with unsupported symbols replaced. Used by the renderer. */
export function normalizeSlide(slide: Slide): Slide {
  const { body, mono } = fontCoverage();
  const copy: Slide = { ...slide, items: slide.items.map((i) => plainText(i, body).text) };
  for (const f of TEXT_FIELDS) copy[f] = plainText(slide[f], f === 'kicker' ? mono : body).text;
  return copy;
}

// ---------------------------------------------------------------------------
// Screen figures
// ---------------------------------------------------------------------------

const MONEY = String.raw`(?:[$€£]\s?|\b(?:USD|CAD|EUR|GBP|AUD)\s?)(\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?\s*(k\b)?`;
const BALANCE_RE = new RegExp(String.raw`${MONEY}\s+account|account\s+(?:of|balance\s+of|size\s+of|balance:?)\s+${MONEY}`, 'gi');
const RISK_RE = /(\d+(?:\.\d+)?)%\s+risk\b|\brisk(?:ing)?\s+(\d+(?:\.\d+)?)%/gi;

function slideText(s: Slide): string {
  return [s.kicker, s.title, s.body, s.stat, ...s.items].join(' ').replace(/\*\*/g, '');
}

function screenFigureIssues(slides: Slide[]): string[] {
  const issues: string[] = [];
  slides.forEach((screenSlide, i) => {
    if (screenSlide.layout !== 'screen' || !screenSlide.screen) return;
    const f = SCREENS[screenSlide.screen].figures;
    if (!f) return;

    const conflicts: string[] = [];
    slides.forEach((other, j) => {
      if (j === i) return;
      const text = slideText(other);
      if (f.accountBalance !== undefined) {
        for (const m of text.matchAll(BALANCE_RE)) {
          const raw = m[1] ?? m[3];
          const value = Number(raw.replace(/,/g, '')) * ((m[2] ?? m[4]) ? 1000 : 1);
          if (Math.abs(value - f.accountBalance) >= 1) conflicts.push(`slide ${j + 1} uses a "${m[0].trim()}"`);
        }
      }
      if (f.riskPerTradePct !== undefined) {
        for (const m of text.matchAll(RISK_RE)) {
          if (Number(m[1] ?? m[2]) !== f.riskPerTradePct) conflicts.push(`slide ${j + 1} uses "${m[0].trim()}"`);
        }
      }
    });
    if (!conflicts.length) return;

    // Different numbers are fine if the screen slide says what the screen shows.
    const own = slideText(screenSlide);
    const balance = f.accountBalance !== undefined ? Math.floor(f.accountBalance) : undefined;
    const quotesBalance = balance === undefined || own.replace(/,/g, '').includes(String(balance));
    const quotesRisk = f.riskPerTradePct === undefined || new RegExp(String.raw`\b${f.riskPerTradePct}%`).test(own);
    if (quotesBalance && quotesRisk) return;

    const shown = [
      balance !== undefined ? `${f.accountCurrency ?? ''} ${balance.toLocaleString('en-US')}`.trim() : '',
      f.riskPerTradePct !== undefined ? `${f.riskPerTradePct}% risk` : '',
    ].filter(Boolean).join(' at ');
    issues.push(
      `slide ${i + 1} shows the ${screenSlide.screen} screen (${shown}) but ${[...new Set(conflicts)].join(', ')}. ` +
        `Use the screen's figures, or say them on slide ${i + 1} (e.g. "Example account: ${shown}")`,
    );
  });
  return issues;
}

// ---------------------------------------------------------------------------
// Reel script
// ---------------------------------------------------------------------------

const MAX_SCENE_WORDS = 40;
const MAX_REEL_WORDS = 170; // about 70 seconds at the Reel's pace
const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;
const numbersIn = (s: string) => (s.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((n) => n.replace(/,/g, ''));

// Numbers said as words, and the figure each stands for. Left out because they're mostly not numbers: "one"
// ("the one who"), "second", "third" and "twice" ("think twice").
const NUMBER_WORDS: Record<string, string[]> = {
  two: ['2'], three: ['3'], four: ['4'], five: ['5'], six: ['6'], seven: ['7'], eight: ['8'], nine: ['9'], ten: ['10'],
  eleven: ['11'], twelve: ['12'], thirteen: ['13'], fourteen: ['14'], fifteen: ['15'], sixteen: ['16'], seventeen: ['17'],
  eighteen: ['18'], nineteen: ['19'], twenty: ['20'], thirty: ['30'], forty: ['40'], fifty: ['50'], sixty: ['60'],
  seventy: ['70'], eighty: ['80'], ninety: ['90'], hundred: ['100'], thousand: ['1000'], million: ['1000000'], billion: ['1000000000'],
  half: ['50', '2'], quarter: ['25', '4'], double: ['100', '2'], triple: ['200', '3'],
};

/**
 * The figures on these slides, for the Reel's charts ("9.6", "5000": digits, no sign or commas). Written as digits,
 * or as a word that means that figure itself: "double" is 100 (a 100% gain), never the 2 of "times two". `about`
 * holds the ones the slides give as approximate ("about −40%"), which a chart may show for a result near them.
 */
export function slideFigures(slides: Slide[]): OnSlides {
  // Highlights ("about **−40%**") are only emphasis: drop the markers so "about" still reaches its figure.
  const text = slides.map((sl) => [sl.kicker, sl.title, sl.body, sl.stat, ...sl.items].join(' ')).join(' ').replace(/\*\*/g, '');
  const key = (n: string) => String(Number(n.replace(/,/g, '')));
  const figures = new Set(numbersIn(text).map(key));
  for (const w of text.toLowerCase().match(/[a-z]+/g) ?? []) if (NUMBER_WORDS[w]) figures.add(NUMBER_WORDS[w][0]);
  const about = new Set(
    [...text.matchAll(/\b(?:about|roughly|around|approximately|approx\.?|nearly|almost)\s+[−+-]?\s*\$?(\d[\d,]*(?:\.\d+)?)|[~≈]\s*[−+-]?\s*\$?(\d[\d,]*(?:\.\d+)?)/gi)].map((m) => key(m[1] ?? m[2])),
  );
  return { has: (figure) => figures.has(key(figure)), about: (figure) => about.has(key(figure)) };
}

/**
 * What a text (a scene's voice, or the caption) says about the charted pairs that their rates don't bear out, read a
 * sentence at a time. "The pair" means the scene's own chart, or the Reel's only one. A pair named outright is held
 * to the scene's own chart when that's the pair; otherwise, when the pair is charted twice (two periods), to
 * whichever of its charts the sentence agrees with, so "EUR/USD fell" can tell one of them.
 */
function marketClaimIssues(charts: Array<ReelChart | null>, text: string, own?: number): string[] {
  const count = charts.filter(Boolean).length;
  const byPair = new Map<string, number[]>();
  charts.forEach((c, j) => {
    if (c && seriesMatches(c.data, c.pair, c.from, c.to)) byPair.set(c.pair, [...(byPair.get(c.pair) ?? []), j]);
  });
  const issues: string[] = [];
  for (const sentence of text.split(/(?<=[.!?;])\s+|\n+/)) {
    for (const charted of byPair.values()) {
      const held = own !== undefined && charted.includes(own) ? [own] : charted;
      const said = held.map((j) => marketSayIssue(charts[j]!, sentence, { thePair: j === own || count === 1 }));
      if (said.every(Boolean)) issues.push(said[0]!);
    }
  }
  return issues;
}

/**
 * Problems with a Reel's script. The voice and the captions say exactly these words, so they get the slides'
 * checks (font, brand, maths, market events), and every number spoken or shown on a card must be on the slides:
 * the script retells the carousel, it never adds a figure of its own.
 */
export function reelIssues(post: { slides: Slide[]; reel?: ReelPlan; scheduledAt?: string; caption?: string }, opts: { weekStart?: Date } = {}): string[] {
  const scenes = post.reel?.scenes ?? [];
  const issues: string[] = [];
  if (scenes.length < 3 || scenes.length > 8) issues.push(`Reel has ${scenes.length} scenes; it needs 3 to 8`);
  if (scenes.length && scenes[0].slide !== 0) issues.push('Reel must open on slide 1 (the cover)');
  const slideText = post.slides.map((sl) => [sl.kicker, sl.title, sl.body, sl.stat, ...sl.items].join(' ')).join(' ');
  const onSlides = new Set(numbersIn(slideText));
  const slideWords = new Set(slideText.toLowerCase().match(/[a-z]+/g) ?? []);
  const { body } = fontCoverage();
  const onChartSlides = slideFigures(post.slides);
  // A market chart's figures come from real rates, not the slides: the voice may say them too (as the chart writes them).
  const marketCharts = scenes.map((scene) => {
    const chart = sceneChart(scene);
    return chart?.kind === 'market' && !chartInputIssues(chart).length ? chart : null;
  });
  const marketViews = marketCharts.map((chart) => (chart ? chartView(chart, onChartSlides) : null));
  // Compared as numbers, so "1.137" is the chart's "1.1370" and "12" its "12.0".
  const asNumber = (n: string) => String(Number(n));
  const fromMarket = new Set(marketViews.flatMap((v) => v?.figures ?? []).map(asNumber));
  let total = 0;
  const art = post.reel?.art;
  if (art) issues.push(...artIssues({ hook: art.hook?.prompt, rest: art.rest?.prompt }));
  scenes.forEach((scene, i) => {
    const where = `Reel scene ${i + 1}`;
    if (!Number.isInteger(scene.slide) || !post.slides[scene.slide]) issues.push(`${where} shows slide ${scene.slide + 1}, which doesn't exist`);
    const n = words(scene.say);
    total += n;
    if (n < 3) issues.push(`${where} says too little ("${scene.say}")`);
    if (n > MAX_SCENE_WORDS) issues.push(`${where} has ${n} words; keep each scene under ${MAX_SCENE_WORDS}`);
    if ((scene.cards ?? []).length > 2) issues.push(`${where} has ${scene.cards.length} cards; at most 2 fit`);
    const chart = sceneChart(scene);
    if (chart) {
      if ((scene.cards ?? []).length) issues.push(`${where} has both cards and a chart; use one or the other`);
      if (i === 0) issues.push(`${where} is the hook, which is complete from its first frame: put the chart on a later scene`);
      const bad = chartInputIssues(chart);
      for (const issue of bad) issues.push(`${where}: ${issue}`);
      // Its figures are only worked out from inputs that make sense (a negative count can't be drawn).
      const missing = bad.length ? [] : chartView(chart, onChartSlides)?.missing ?? [];
      if (missing.length) issues.push(`${where}'s chart shows ${[...new Set(missing)].map((f) => `"${f}"`).join(', ')}, which no slide shows; a chart only draws the slides' numbers`);
    }
    // A compare chart's bars are read like cards: their words, glyphs and maths get the same checks.
    const bars = chart?.kind === 'compare' ? chart.bars : [];
    const chartText = bars.flatMap((b) => [b.label, b.value]);
    const texts = [scene.say, ...(scene.cards ?? []).flatMap((c) => [c.label, c.value]), ...chartText];
    for (const text of texts) {
      const missing = missingGlyphs(plainText(text, body).text, body);
      if (missing.length) issues.push(`${where}: font can't draw ${missing.map((m) => `"${m}"`).join(', ')}`);
      for (const issue of lintCopy(text)) issues.push(`${where}: ${issue}`);
    }
    for (const issue of textMathIssues(scene.say)) issues.push(`${where} ${issue}`);
    for (const b of bars) for (const issue of textMathIssues(`${b.label} ${b.value}`)) issues.push(`${where} chart bar ${issue}`);
    for (const c of scene.cards ?? []) {
      if (!c.value.trim()) issues.push(`${where} has a card with no figure`);
      for (const issue of textMathIssues(`${c.label} ${c.value}`)) issues.push(`${where} card ${issue}`);
    }
    const view = marketViews[i];
    if (view?.kind === 'lines') {
      for (const text of [...view.lines.map((l) => l.label), view.axis, view.source ?? '']) {
        const missing = missingGlyphs(plainText(text, body).text, body);
        if (missing.length) issues.push(`${where}'s market chart: font can't draw ${missing.map((m) => `"${m}"`).join(', ')}`);
      }
    }
    // What the voice says about a charted pair, in any scene, must match its rates.
    for (const said of marketClaimIssues(marketCharts, scene.say, i)) issues.push(`${where} ${said}`);
    const added = [...new Set(numbersIn(texts.join(' ')).filter((num) => !onSlides.has(num) && !fromMarket.has(asNumber(num))))];
    // A number said in words passes if the slides use the same word or show the figure it stands for.
    for (const w of (texts.join(' ').toLowerCase().match(/[a-z]+/g) ?? [])) {
      const figures = NUMBER_WORDS[w];
      if (figures && !slideWords.has(w) && !figures.some((f) => onSlides.has(f))) added.push(w);
    }
    if (added.length) issues.push(`${where} says ${[...new Set(added)].map((num) => `"${num}"`).join(', ')}, which no slide shows; a Reel only retells the slides' numbers (and a market chart's), written as digits`);
  });
  // So must the caption: it's read beside the chart.
  for (const said of marketClaimIssues(marketCharts, post.caption ?? '')) issues.push(`Reel caption ${said}`);
  // And the slides: a discovery Reel writes its own, and a slide sits on screen right above the chart. "The pair" on a
  // slide means the chart of the scene that shows it.
  if (marketCharts.some(Boolean)) {
    post.slides.forEach((sl, k) => {
      const own = scenes.findIndex((scene, i) => scene.slide === k && marketCharts[i]);
      const text = [sl.kicker, sl.title, sl.stat, sl.body, ...sl.items].filter(Boolean).map((t) => t.replace(/\*\*/g, '')).join('.\n');
      for (const said of marketClaimIssues(marketCharts, text, own < 0 ? undefined : own)) issues.push(`slide ${k + 1} ${said}`);
    });
  }
  if (total > MAX_REEL_WORDS) issues.push(`Reel script has ${total} words; keep it under ${MAX_REEL_WORDS} (about 70 seconds)`);
  if (scenes.length && !/not financial advice/i.test(scenes[scenes.length - 1].say)) issues.push('Reel\'s last scene must say "not financial advice"');
  const week = opts.weekStart ?? (post.scheduledAt ? mondayOf(new Date(post.scheduledAt)) : undefined);
  for (const issue of eventIssues(scenes.map((s) => s.say), week).block) issues.push(`Reel script: ${issue}`);
  return [...new Set(issues)];
}

export interface PostQa {
  fixes: string[]; // symbols swapped for plain text (fine to publish)
  blocking: string[]; // must be fixed before publishing
}

/**
 * Checks a post. With fix=true the slides are edited in place (planning time),
 * otherwise fixes are only reported (the renderer applies them on the fly).
 */
export async function qaPost(
  post: { slides: Slide[]; caption: string; altText?: string; scheduledAt?: string; reel?: ReelPlan } & Ask,
  opts: { fix?: boolean; weekStart?: Date } = {},
): Promise<PostQa> {
  const { body, mono } = fontCoverage();
  const fixes: string[] = [];
  const blocking: string[] = [];

  post.slides.forEach((slide, i) => {
    const where = `slide ${i + 1}`;
    const fields: Array<{ name: string; text: string; set: (v: string) => void; supported: Set<number> }> = [
      ...TEXT_FIELDS.map((f) => ({ name: f, text: slide[f], set: (v: string) => (slide[f] = v), supported: f === 'kicker' ? mono : body })),
      ...slide.items.map((text, j) => ({ name: `item ${j + 1}`, text, set: (v: string) => (slide.items[j] = v), supported: body })),
    ];
    for (const field of fields) {
      if (!field.text) continue;
      const { text, changes } = plainText(field.text, field.supported);
      if (changes.length) fixes.push(`${where} ${field.name}: ${changes.join(', ')}`);
      if (opts.fix) field.set(text);
      const notation = /\S*[\^~≈≃∼⁰¹²³⁴⁵⁶⁷⁸⁹]\S*/.exec(text);
      if (notation) {
        blocking.push(`${where} ${field.name}: "${notation[0]}" is code notation; write the maths in words ("0.6 x 0.6 x 0.6 x 0.6 x 0.6 = 7.8%", "about")`);
      }
      const missing = missingGlyphs(text, field.supported);
      if (missing.length) {
        blocking.push(`${where} ${field.name}: font can't draw ${missing.map((m) => `"${m}" (U+${m.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')})`).join(', ')}`);
      }
    }
    const lint = lintCopy([slide.kicker, slide.title, slide.body, slide.stat, ...slide.items].join('\n'));
    for (const issue of lint) blocking.push(`${where}: ${issue}`);
  });

  for (let i = 0; i < post.slides.length; i++) {
    blocking.push(...(await layoutIssues(normalizeSlide(post.slides[i]), i, post.slides.length, post)));
  }
  blocking.push(...mathIssues(post));
  blocking.push(...screenFigureIssues(post.slides));
  const week = opts.weekStart ?? (post.scheduledAt ? mondayOf(new Date(post.scheduledAt)) : undefined);
  blocking.push(...eventIssues(postFields(post), week).block);

  for (const issue of lintCopy(post.caption)) blocking.push(`caption: ${issue}`);
  if (!/not financial advice/i.test(post.caption)) blocking.push('caption: missing "not financial advice" line');
  if (!post.altText?.trim()) blocking.push('missing alt text');
  if (post.reel) {
    blocking.push(...reelIssues(post, { weekStart: week }));
    // Loaded here, not at the top: reel.ts uses this file's glyph helpers.
    const { reelLayoutIssues } = await import('./reel');
    blocking.push(...(await reelLayoutIssues(post)));
  }

  return { fixes, blocking };
}
