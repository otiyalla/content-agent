import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COLORS } from '../src/instagram/brand';
import { loadCalendar } from '../src/instagram/calendar';
import { reelFrameSvg } from '../src/instagram/reel';
import { renderSlideSvg } from '../src/instagram/renderer';
import { richWords } from '../src/instagram/rich-text';
import type { CalendarPost, Slide } from '../src/instagram/types';

const W49_TITLE = 'Your stop is a **level**, not a guarantee';

/** Where satori starts each glyph path: one path per text run, in drawing order. */
const glyphs = (svg: string) =>
  [...svg.matchAll(/<path fill="([^"]+)"\s+d="M([\d.]+) ([\d.]+)/g)].map((m) => ({ fill: m[1], x: Number(m[2]), y: Number(m[3]) }));

/** The run drawn right after the highlighted word (its trailing comma) sits on the same line, to its right. */
function assertCommaStaysWithHighlight(svg: string, label: string) {
  const g = glyphs(svg);
  const i = g.findIndex((p) => p.fill === COLORS.teal);
  assert.ok(i >= 0 && g[i + 1], `${label}: no highlighted word drawn`);
  const [word, comma] = [g[i], g[i + 1]];
  assert.ok(comma.x > word.x && Math.abs(comma.y - word.y) < 40, `${label}: comma at (${comma.x}, ${comma.y}) left the line of the highlight at (${word.x}, ${word.y})`);
}

test('punctuation written against a highlight is part of the same word', () => {
  assert.deepEqual(
    richWords(W49_TITLE).map((w) => w.runs.map((r) => (r.hl ? `[${r.text}]` : r.text)).join('')),
    ['Your', 'stop', 'is', 'a', '[level],', 'not', 'a', 'guarantee'],
  );
  assert.deepEqual(richWords('Risk (**2.5%**) a trade').map((w) => [w.runs.map((r) => r.text).join(''), w.space]), [['Risk', true], ['(2.5%)', true], ['a', true], ['trade', false]]);
  assert.deepEqual(richWords('buy **now** today').map((w) => w.runs.length), [1, 1, 1]);
});

test('the W49 Reel cover keeps "level," together on one line', async () => {
  const post = loadCalendar('2026-W49')!.posts.find((p) => p.id === '2026-W49-fri')!;
  assert.equal(post.slides[post.reel!.scenes[0].slide].title, W49_TITLE);
  assertCommaStaysWithHighlight(await reelFrameSvg(post, post.reel!.scenes[0], ''), 'W49 cover');
});

test('a comma after a highlight never wraps alone, on a Reel frame or a carousel slide', async () => {
  const post = loadCalendar('2026-W49')!.posts.find((p) => p.id === '2026-W49-fri')!;
  // Longer and longer openings move "level," across the line end, so one of them lands it right at the edge.
  const openings = ['Your stop', 'Your stop loss', 'Your tight stop loss', 'Your hard stop loss here', 'Your very tight stop loss order', 'Remember that your stop', 'Remember that your stop loss order'];
  for (const opening of openings) {
    const title = `${opening} is a **level**, not a guarantee`;
    const reel: Pick<CalendarPost, 'slides'> = { slides: post.slides.map((s, i) => (i === post.reel!.scenes[0].slide ? { ...s, title } : s)) };
    assertCommaStaysWithHighlight(await reelFrameSvg(reel, post.reel!.scenes[0], ''), `Reel "${title}"`);
    // No kicker: a carousel cover's kicker is teal too.
    const slide: Slide = { layout: 'cover', kicker: '', title, body: '', stat: '', items: [], screen: '' };
    assertCommaStaysWithHighlight(await renderSlideSvg(slide, 0, 8), `carousel "${title}"`);
  }
});
