import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COLORS } from '../src/instagram/brand';
import { loadCalendar } from '../src/instagram/calendar';
import { reelFrameSvg } from '../src/instagram/reel';
import { renderSlideSvg } from '../src/instagram/renderer';
import { richWords } from '../src/instagram/rich-text';
import type { CalendarPost, Slide } from '../src/instagram/types';

const W49_TITLE = 'Your stop is a **level**, not a guarantee';

/** Where satori starts each glyph path: one path per text run. The drawing order is satori's own (0.64 draws each colour together), so it isn't relied on. */
const glyphs = (svg: string) =>
  [...svg.matchAll(/<path fill="([^"]+)"\s+d="M([\d.]+) ([\d.]+)/g)].map((m) => ({ fill: m[1], x: Number(m[2]), y: Number(m[3]) }));

/**
 * The highlighted word's trailing comma sits on the same line, to its right. If the comma wrapped alone, the
 * highlight would end its line and nothing would follow it there.
 */
function assertCommaStaysWithHighlight(svg: string, label: string) {
  const g = glyphs(svg);
  const word = g.find((p) => p.fill === COLORS.teal);
  assert.ok(word, `${label}: no highlighted word drawn`);
  const after = g.filter((p) => p !== word && Math.abs(p.y - word.y) < 40 && p.x > word.x).sort((a, b) => a.x - b.x)[0];
  assert.ok(after, `${label}: nothing follows the highlight at (${word.x}, ${word.y}) on its line; the comma wrapped alone`);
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
