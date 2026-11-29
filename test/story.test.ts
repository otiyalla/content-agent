import assert from 'node:assert/strict';
import { test } from 'node:test';
import jpeg from 'jpeg-js';
import { renderSlide } from '../src/instagram/renderer';
import { STORY_HEADING, renderReshareStory, reshareStoryFor, storyCover } from '../src/instagram/reshare-story';
import { slideElement } from '../src/instagram/templates';
import type { Slide } from '../src/instagram/types';

const cover: Slide = { layout: 'cover', kicker: 'Survival Maths', title: 'Size the stop, not the **hope**', body: 'Three numbers before every trade.', stat: '', items: [], screen: '' };
const post = { slides: [cover, { ...cover, layout: 'point' as const, kicker: '01' }, { ...cover, layout: 'cta' as const }] };

test("the Story's cover is drawn on its own, without the counter or Swipe the feed cover has", async () => {
  assert.ok(JSON.stringify(slideElement(cover, 0, 3)).includes('"Swipe"'), 'the feed cover keeps its Swipe');
  assert.ok(!JSON.stringify(slideElement(cover, 0, 1)).includes('"Swipe"'));
  const used = await storyCover(post);
  assert.ok(used.equals(await renderSlide(cover, 0, 1)), 'the Story uses the stand-alone cover');
  assert.ok(!used.equals(await renderSlide(cover, 0, post.slides.length)), 'not the carousel cover');
});

test('the Story is the stand-alone cover under the "New post" heading, at Story size', async () => {
  const story = await reshareStoryFor(post);
  assert.ok(story.equals(await renderReshareStory(await renderSlide(cover, 0, 1), STORY_HEADING)));
  assert.ok(!story.equals(await renderReshareStory(await renderSlide(cover, 0, 1), 'Survival Maths')), 'the cover already names the series');
  const img = jpeg.decode(story);
  assert.deepEqual([img.width, img.height], [1080, 1920]);
});
