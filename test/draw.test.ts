import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CANVAS } from '../src/instagram/brand';
import { borderBox } from '../src/instagram/draw';
import { SAMPLE_POSTS } from '../src/instagram/fixtures/sample-week';
import { renderSlideSvg } from '../src/instagram/renderer';

/** Where satori starts each glyph path. */
const glyphStarts = (svg: string) => [...svg.matchAll(/<path fill="[^"]+"\s+d="M([\d.-]+) ([\d.-]+)/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]) }));

test('every element is sized border-box unless it says otherwise', () => {
  const tree = {
    type: 'div',
    key: 'phone',
    props: {
      style: { width: 100, padding: 10 },
      children: ['text', [{ type: 'img', props: { src: 'x' } }], { type: 'div', props: { style: { boxSizing: 'content-box' } } }],
    },
  };
  const out = borderBox(tree) as typeof tree & { props: { children: [string, [{ props: { style: object } }], { props: { style: object } }] } };
  assert.equal(out.key, 'phone');
  assert.deepEqual(out.props.style, { boxSizing: 'border-box', width: 100, padding: 10 });
  assert.equal(out.props.children[0], 'text');
  assert.deepEqual(out.props.children[1][0].props.style, { boxSizing: 'border-box' });
  assert.deepEqual(out.props.children[2].props.style, { boxSizing: 'content-box' });
});

// Satori 0.64 sizes boxes content-box by default: the 80px side padding was added to the 1080 width, so titles ran
// off the right edge and the footer fell below the canvas.
test('every slide layout keeps its text inside the canvas', async () => {
  const slides = SAMPLE_POSTS.flatMap((p) => p.slides.map((s, i) => ({ s, i, total: p.slides.length })));
  assert.ok(new Set(slides.map(({ s }) => s.layout)).size >= 6, 'the sample week covers most layouts');
  for (const { s, i, total } of slides) {
    const outside = glyphStarts(await renderSlideSvg(s, i, total)).filter((g) => g.x < 0 || g.x > CANVAS.width - 80 || g.y < 0 || g.y > CANVAS.height - 40);
    assert.deepEqual(outside, [], `${s.layout} slide "${s.title}" draws text outside the canvas`);
  }
});
