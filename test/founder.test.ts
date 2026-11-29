import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FOUNDER_SIGN_OFF } from '../src/config/zenlot';
import { postAltTexts } from '../src/instagram/alt-text';
import { WEEKLY_SLOTS } from '../src/instagram/calendar';
import { qaPost } from '../src/instagram/qa';
import { renderSlideSvg } from '../src/instagram/renderer';
import { FOUNDER_SHEET } from '../src/instagram/screens';
import { checkPlan, withFollowAsk, withFounderSignOff } from '../src/instagram/strategist';
import type { Slide, WeekPlan } from '../src/instagram/types';
import { CONTENT_CALENDAR, withSignOff } from '../src/workflows/content-creator';

const slide = (s: Partial<Slide>): Slide => ({ layout: 'point', kicker: '', title: 'Title', body: '', stat: '', items: [], screen: '', ...s });
const NFA_LINE = 'Educational content, not financial advice.';
const sheetSlide = slide({ layout: 'sheet', kicker: 'Where it began', title: 'It started as a **spreadsheet**', body: 'Every trade, every mistake, one row at a time.' });

test('founder captions are signed once, above the follow ask and the disclaimer', () => {
  const signed = withFounderSignOff(`I kept my rules in a spreadsheet.\n\n${NFA_LINE}`);
  assert.equal(signed, `I kept my rules in a spreadsheet.\n\n${FOUNDER_SIGN_OFF}\n\n${NFA_LINE}`);
  assert.equal(withFounderSignOff(signed), signed);
  const followed = withFollowAsk(`Story.\n\n${NFA_LINE}`, 'From the Founder');
  const both = withFounderSignOff(followed);
  assert.ok(both.indexOf(FOUNDER_SIGN_OFF) < both.indexOf('Follow @zenlot_app') && both.indexOf('Follow @zenlot_app') < both.indexOf(NFA_LINE), both);
  assert.equal(withFounderSignOff('No disclaimer yet'), `No disclaimer yet\n\n${FOUNDER_SIGN_OFF}`);
});

test("the founder's spreadsheet is drawn, fits the frame and is described for screen readers", async () => {
  const svg = await renderSlideSvg(sheetSlide, 1, 3);
  assert.ok(svg.includes('data:image/png;base64,'), 'the spreadsheet image is embedded');
  const post = { slides: [slide({ layout: 'cover', title: 'How Zenlot began' }), sheetSlide, slide({ layout: 'cta', title: 'Follow for more' })], caption: `Story. ${NFA_LINE}`, altText: 'Cover' };
  assert.deepEqual((await qaPost(post)).blocking, []);
  assert.ok(postAltTexts(post)[1].includes(FOUNDER_SHEET.alt));
});

test("only the founder post may show the spreadsheet, and its caption is signed", async () => {
  const wed = WEEKLY_SLOTS.findIndex((s) => s.pillars.includes('founder'));
  const other = WEEKLY_SLOTS.findIndex((s) => !s.pillars.includes('founder') && s.format === 'carousel');
  const post = (slot: number, pillar: string) => ({
    slot, pillar, topic: 't', rationale: 'r', caption: `I built it for everyone.\n\n${NFA_LINE}`, hashtags: [`tag${slot}`], altText: 'alt', hookType: 'story', ctaType: 'save', series: '',
    slides: [slide({ layout: 'cover', title: 'How it began' }), sheetSlide, slide({ layout: 'cta', title: 'Save this' })],
  });
  const plan = { theme: 'x', posts: [post(wed, 'founder'), post(other, WEEKLY_SLOTS[other].pillars[0])] } as unknown as WeekPlan;
  const check = await checkPlan(plan, WEEKLY_SLOTS);
  const founder = check.posts.find((p) => p.post.slot === wed)!;
  const notFounder = check.posts.find((p) => p.post.slot === other)!;
  assert.ok(founder.post.caption.includes(FOUNDER_SIGN_OFF), founder.post.caption);
  assert.ok(!founder.held.some((h) => /spreadsheet/.test(h)), JSON.stringify(founder.held));
  assert.ok(notFounder.held.some((h) => /spreadsheet but is not the founder post/.test(h)), JSON.stringify(notFounder.held));
  assert.ok(!notFounder.post.caption.includes(FOUNDER_SIGN_OFF));
});

test('X: personal posts are 10% of the mix and signed when they fit', () => {
  const weights = Object.fromEntries(CONTENT_CALENDAR.map((c) => [c.type, c.weight]));
  assert.equal(Object.values(weights).reduce((a, b) => a + b, 0), 100);
  assert.equal(weights.personal, 10);
  assert.equal(withSignOff('My journal started as a spreadsheet.', 'personal'), `My journal started as a spreadsheet.\n\n${FOUNDER_SIGN_OFF}`);
  assert.equal(withSignOff('Risk 1% per trade.', 'educational'), 'Risk 1% per trade.');
  const long = 'x'.repeat(250);
  assert.equal(withSignOff(long, 'personal'), long, 'a post with no room for the sign-off is left as it is');
});
