import fs from 'fs';
import path from 'path';
import { renderPost } from '../instagram/renderer';
import { SAMPLE_POSTS } from '../instagram/fixtures/sample-week';
import { loadCalendar } from '../instagram/calendar';
import { attachMarketData } from '../instagram/market-data';
import { captionChunks, reelCover, reelFrameSvg } from '../instagram/reel';
import { Resvg } from '@resvg/resvg-js';
import type { CalendarPost } from '../instagram/types';

// Renders a week to ./out/instagram/<week>/ for local review — no LLM, and no
// network except FRED for a Reel's market charts (a saved calendar has no rates).
// With no argument it renders the built-in sample week; pass a week id
// (e.g. 2026-W48) to render a saved calendar. A Reel is written as stills
// (its cover and each scene with its first caption): no voice, no ffmpeg.
//
//   npm run ig:preview
//   npm run ig:preview -- 2026-W48

async function main() {
  const week = process.argv[2];
  const posts = week
    ? (loadCalendar(week)?.posts ?? []).map((p): Pick<CalendarPost, 'id' | 'slides' | 'reel'> => ({ id: p.id, slides: p.slides, reel: p.reel }))
    : SAMPLE_POSTS.map((p, i): Pick<CalendarPost, 'id' | 'slides' | 'reel'> => ({ id: `sample-${i}-${p.pillar}`, slides: p.slides }));

  if (posts.length === 0) {
    console.error(`No posts found for ${week}`);
    process.exit(1);
  }

  const outDir = path.join('out', 'instagram', week ?? 'sample');
  fs.mkdirSync(outDir, { recursive: true });

  for (const post of posts) {
    if (post.reel) {
      // Each market chart's rates, as of its vintage: without them the scene would be drawn with no chart.
      for (const problem of await attachMarketData(post.reel.scenes)) console.warn(`  ⚠️  ${post.id}: ${problem}; that scene is drawn without it`);
      fs.writeFileSync(path.join(outDir, `${post.id}-cover.jpg`), await reelCover(post));
      for (const [k, scene] of post.reel.scenes.entries()) {
        const svg = await reelFrameSvg(post, scene, captionChunks(scene.say)[0]?.text ?? '');
        fs.writeFileSync(path.join(outDir, `${post.id}-scene${k + 1}.png`), new Resvg(svg, { fitTo: { mode: 'width', value: 1080 } }).render().asPng());
      }
      console.log(`Rendered Reel ${post.id} as stills (${post.reel.scenes.length} scenes; the video is made by ig:plan / ig:publish)`);
      continue;
    }
    const images = await renderPost(post);
    images.forEach((img, i) => fs.writeFileSync(path.join(outDir, `${post.id}-${i + 1}.jpg`), img));
    console.log(`Rendered ${post.id} (${images.length} slide${images.length > 1 ? 's' : ''})`);
  }
  console.log(`\n✅ Images written to ${outDir}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
