import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { test } from 'node:test';
import { loadCalendar } from '../src/instagram/calendar';
import { planEmailHtml, postSectionHtml, slotLabel, type Attachment, type PlanEntry } from '../src/instagram/preview';

const week = () => loadCalendar('2026-W53')!.posts;
const IMG = Buffer.from('x');
const entries = (): PlanEntry[] => week().map((post) => ({ post, images: post.reel ? [IMG] : post.slides.map(() => IMG), blocking: [] }));
const plan = (o: Partial<Parameters<typeof planEmailHtml>[0]> = {}, attachments: Attachment[] = []) =>
  planEmailHtml({ dates: '28 Dec to 3 Jan', theme: 'T', account: '', entries: entries(), warnings: [], missing: [], edit: 'https://example.com/edit', ...o }, attachments);

test('times are shown in the owner\'s zone and UTC, in winter and summer', () => {
  assert.equal(slotLabel('2027-01-01T13:00:00.000Z'), 'Friday 1 January, 8:00 AM EST (13:00 UTC)');
  assert.equal(slotLabel('2027-07-02T13:00:00.000Z'), 'Friday 2 July, 9:00 AM EDT (13:00 UTC)');
  assert.equal(slotLabel('2027-01-01T02:00:00.000Z'), 'Thursday 31 December, 9:00 PM EST (02:00 UTC)');
});

test('EMAIL_TIME_ZONE changes the times shown; empty or misspelled falls back to Toronto', () => {
  const label = (zone: string) => {
    const r = spawnSync(process.execPath, ['-r', 'ts-node/register/transpile-only', '-e', "process.stdout.write('LABEL ' + require('./src/instagram/preview').slotLabel('2027-01-01T13:00:00.000Z'))"], { encoding: 'utf8', env: { ...process.env, EMAIL_TIME_ZONE: zone } });
    return { text: r.stdout.split('LABEL ')[1], err: r.stderr };
  };
  assert.equal(label('Asia/Tokyo').text, 'Friday 1 January, 10:00 PM GMT+9 (13:00 UTC)');
  assert.equal(label('').text, 'Friday 1 January, 8:00 AM EST (13:00 UTC)');
  const typo = label('America/Tornto');
  assert.equal(typo.text, 'Friday 1 January, 8:00 AM EST (13:00 UTC)');
  assert.match(typo.err, /"America\/Tornto" is not a time zone/);
  // The scheduled runs have no .env: the workflow must hand the setting over.
  assert.match(fs.readFileSync('.github/workflows/instagram.yml', 'utf8'), /^  EMAIL_TIME_ZONE: \$\{\{ vars\.EMAIL_TIME_ZONE \|\| 'America\/Toronto' \}\}/m);
});

test('the plan email says all is ready, and every image shown is attached', () => {
  const attachments: Attachment[] = [];
  const html = plan({}, attachments);
  assert.match(html, new RegExp(`All ${week().length} posts are ready`));
  assert.doesNotMatch(html, /Won't publish|incomplete|Worth a look/);
  const shown = new Set([...html.matchAll(/cid:([\w-]+)/g)].map((m) => m[1]));
  assert.deepEqual([...shown].sort(), attachments.map((a) => a.cid).sort());
  assert.equal(html.match(/Edit or skip this post/g)?.length, week().length);
});

test('held and undrawable posts, gaps and warnings are all at the top, with reasons', () => {
  const e = entries();
  e[0].blocking = ['the maths is <wrong>'];
  e[1] = { ...e[1], images: [], error: 'no rates' };
  const html = plan({ entries: e, warnings: ['similar hooks'], missing: ['slot 3 (thu) not filled'] });
  const top = html.slice(0, html.indexOf('Edit or skip this post'));
  assert.match(html, new RegExp(`2 of ${e.length} posts won't publish until you fix them`));
  for (const s of ['the maths is &lt;wrong&gt;', 'it could not be drawn (no rates)', 'similar hooks', 'slot 3 (thu) not filled']) assert.ok(top.includes(s), s);
  assert.doesNotMatch(html, /<wrong>/);
  assert.match(html, /set its <code>"status"<\/code> to <code>"scheduled"<\/code>/);
});

test('a Reel shows its watch link and script; without an edit link the file is named', () => {
  const reel = week().find((p) => p.reel)!;
  reel.reel!.video = { ...reel.reel!.video!, url: 'https://example.com/v.mp4' };
  const html = postSectionHtml(reel, [IMG], [], []);
  assert.match(html, /href="https:\/\/example\.com\/v\.mp4"[^>]*>&#9654; Watch the Reel/);
  assert.match(html, /What the voice says/);
  assert.match(html, /content\/instagram\/calendar\/2026-W53\.json/);
});
