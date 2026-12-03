import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import * as z from 'zod/v4';
import { env } from '../config/env';
import { backupSteps, openAIFirst, runChain } from '../services/llm-providers';
import { REEL_SLOT, slotTime } from './calendar';
import { qaPost } from './qa';
import { MARKET_LAG_DAYS, MARKET_PAIRS, attachMarketData, withMarketCredit, type MarketSeries } from './market-data';
import { EXPECTANCY_TRADES, MARKET_MAX_DAYS, dayName, marketSummary, sceneChart } from './reel-chart';
import { BRAND_BRIEF, withFollowAsk } from './strategist';
import { ReelScriptSchema, type CalendarPost, type ReelPlan, type ReelScript } from './types';

// ---------------------------------------------------------------------------
// One carousel a week is also posted as a Reel (REEL_SLOT, Friday), so the same
// lesson reaches people who watch Reels rather than swipe carousels. The planner
// plans the feed as usual; then this writes the Reel's voiceover script and its
// own caption in a separate call, so a Reel problem never costs the week its plan.
// The Reel is a calendar post of its own (format "reel"), previewed, held and
// published by the same machinery as every other post. Rendering is reel.ts.
// ---------------------------------------------------------------------------

const MODEL = 'claude-opus-5-5';
const claude = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });

/**
 * The carousel to turn into a Reel: the week's first one that's going out, with at least 3 slides, that isn't the
 * Zenlot post (its app screens don't fit a 9:16 frame, and it's the one post a week allowed to name Zenlot).
 */
export function pickReelSource(posts: CalendarPost[]): CalendarPost | undefined {
  return [...posts]
    .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt))
    .find(
      (p) =>
        !p.reel &&
        p.status === 'scheduled' &&
        !p.held?.length &&
        p.slides.length >= 3 &&
        p.pillar !== 'product' &&
        p.pillar !== 'founder' &&
        !p.slides.some((s) => s.layout === 'screen'),
    );
}

/**
 * How a script asks for charts and backgrounds (also used by discovery Reels, discovery.ts). Market charts are
 * offered only when `market` is true: the caller must then fetch, check and credit their rates.
 */
export function chartAndArtGuide(opts: { market: boolean; today?: Date }): string {
  const { market } = opts;
  const lastDay = new Date((opts.today ?? new Date()).getTime() - MARKET_LAG_DAYS * 86_400_000).toISOString().slice(0, 10);
  return `- chart: an animated chart under the slide, for at most 2 scenes and never scene 1. The code draws every point
  from the inputs you give, so give only inputs the slides state, and only chart what the slide is about. A chart
  replaces cards (use one or the other). Every input and every result it shows must be on the slides:
  - "streak": the balance after a run of losses. risks: 1-2 risk levels in %, trades: losses in a row.
    E.g. slides say 10 losses at 1% risk cost about 9.6%, at 5% about 40% → risks [1, 5], trades 10.
  - "recovery": each loss beside the gain needed to get back. losses: 1-3 losses in % (e.g. [10, 30, 50] when
    the slides give the recoveries 11.1%, 42.9% and double).
  - "compare": 2-4 bars, each a label under 6 words and a value copied from the slide (e.g. planned loss 50 vs
    actual loss 65).
  - "expectancy": a run of trades at a win rate, ending on the expectancy per trade in R. risks: [risk %],
    winRate in %, reward in R, trades: ${EXPECTANCY_TRADES[0]}-${EXPECTANCY_TRADES[1]}, a count that makes the wins a whole
    number (20 trades for 55% wins, not 10).${
      market
        ? `
  - "market": real daily exchange rates (Federal Reserve data) for one pair over a past period. Use it only when the
    scene's slide is about how a pair moved: a trend, a range, a volatile stretch, a drawdown in price, how far a pair
    can travel in a week; and never to illustrate what a line of daily rates can't show: slippage, spreads, fills,
    gaps within a day, position size, a stop, risk per trade, or a trader's habits and psychology (those get another
    kind, or none). Most Reels have no market chart; if no slide is about how a pair moved, don't use one. pair: one of ${Object.keys(MARKET_PAIRS).join(', ')}.
    from, to: YYYY-MM-DD, 2 weeks to ${Math.floor(MARKET_MAX_DAYS / 365)} years long, ending by ${lastDay}. trend: what the voice says the pair
    did: "up", "down" or "range" (went back and forth). The code fetches the rates and checks the trend against
    them. It shows the first and last rate, the % move and the biggest daily move; you can't see those yet, so
    don't say them. Past only: never a forecast, a signal or what to trade next. Its inputs needn't be on the slides.`
        : `
  Never use kind "market": there's no market data available.`
    }
  Every other scene has kind "none" with empty fields ([], 0 and "", trend "none").
- art: two photo backgrounds, each one plain sentence describing a real place or moment that fits the lesson's mood
  (the code adds the look: dark, moody, cinematic). "hook" is striking, behind scene 1 and the cover (e.g. "a lone
  trader's desk by a rain-streaked window at night"). "rest" is calm and simple, behind every other scene, where the
  figures and charts sit (e.g. "a quiet city skyline at dusk, far away"). Never ask for text, numbers, charts,
  screens, logos or faces: the slides carry all of that.`;
}

/**
 * The script prompt. Market charts are offered only with a FRED key (without one they could never be drawn);
 * `today` bounds the periods they may show.
 */
export function scriptPrompt(source: CalendarPost, opts: { market?: boolean; today?: Date } = {}): string {
  const market = opts.market ?? !!env.FRED_API_KEY;
  const slides = source.slides
    .map((s, i) => `${i}: ${s.layout} | kicker "${s.kicker}" | title "${s.title}"${s.stat ? ` | stat "${s.stat}"` : ''}${s.body ? ` | body "${s.body}"` : ''}${s.items.length ? ` | items ${JSON.stringify(s.items)}` : ''}`)
    .join('\n');
  return `You turn one of Zenlot's Instagram carousels into a short Reel: the same slides, one per scene, laid out for 9:16,
with an AI voiceover and the spoken words as on-screen captions.
${BRAND_BRIEF}
# The carousel
Series: ${source.series || '(none)'} · pillar ${source.pillar}
Slides (index: layout | fields). "**x**" marks highlighted words; never put ** in what is spoken.
${slides}

Its caption (write a new one; don't reuse it):
${source.caption}

# Write the Reel
- 4-8 scenes in slide order. Scene 1 shows slide 0 and opens with the hook; say the most striking number early.
  End on the cta slide if there is one. You may skip a slide or give one slide two scenes, but never go backwards.
- Each "say" is 6-30 words of natural spoken English: short sentences, contractions, an upbeat trading coach talking
  to a friend. No hype words, no "guys", no emojis, no hashtags.
- The whole script is 90-150 words (35-60 seconds).
- Only say numbers that are on the slides, written as digits the way the slides write them ("10,000", "11.1%").
  Never add a statistic, a result or an example the slides don't have.
- Education only: no signals, predictions or promises. Don't name Zenlot.
- The last scene ends with "Educational, not financial advice."
- cards: only for a slide whose body compares figures its title doesn't show (e.g. the damage at two risk levels).
  Up to 2 per scene: label under 6 words, value copied from the slide. Otherwise [].
${chartAndArtGuide({ market, today: opts.today })}
- caption: written for Reels viewers. A different first line from the carousel's caption (a hook under 125
  characters), 40-120 words in short paragraphs, one call to action, then the line
  "Educational content, not financial advice." No hashtags in it.
- hashtags: 3-5 specific ones without "#" (e.g. forextrading, riskmanagement, tradingpsychology).`;
}

async function scriptWithClaude(prompt: string): Promise<ReelScript> {
  const response = await claude.beta.messages.parse({
    model: MODEL,
    max_tokens: 8000,
    thinking: { type: 'adaptive' },
    output_config: { effort: 'medium', format: betaZodOutputFormat(ReelScriptSchema) },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    messages: [{ role: 'user', content: prompt }],
  });
  if (response.stop_reason === 'refusal') throw new Error(`Claude declined to write the Reel (${response.stop_details?.category ?? 'unknown'})`);
  if (!response.parsed_output) throw new Error('Reel script did not parse');
  return response.parsed_output;
}

/** OpenAI (GPT-6.2 Sol), then Claude Opus 5.5, then Grok (JSON validated against the same schema). */
export function writeScript(prompt: string): Promise<ReelScript> {
  const schema = JSON.stringify(z.toJSONSchema(ReelScriptSchema));
  const backups = backupSteps(`${prompt}\n\nReturn ONLY a JSON object matching this JSON Schema:\n${schema}`, { maxTokens: 6000, tier: 'writing', json: true }).map((step) => ({
    name: step.name,
    run: async () => ReelScriptSchema.parse(JSON.parse((await step.run()).match(/\{[\s\S]*\}/)?.[0] ?? '{}')),
  }));
  return runChain<ReelScript>('writeReelScript', openAIFirst({ name: 'anthropic', run: () => scriptWithClaude(prompt) }, backups));
}

/** The real figures behind each market chart, for a corrected script (the first one was written without them). */
export function marketFacts(post: CalendarPost): string[] {
  return (post.reel?.scenes ?? []).flatMap((scene, i) => {
    const chart = sceneChart(scene);
    const d = chart?.kind === 'market' ? chart.data : undefined;
    if (!chart || !d || d.values.length < 2) return [];
    const m = marketSummary(chart.pair, d);
    return [
      `scene ${i + 1}: ${chart.pair} went from ${m.start} on ${dayName(d.dates[0])} to ${m.end} on ${dayName(d.dates[d.dates.length - 1])}, ` +
        `${m.move}; low ${m.low}, high ${m.high}, biggest day ${m.biggest}.`,
    ];
  });
}

/** For a corrected script: the market charts' real figures, which it may now say (empty without any). */
export function realRatesNote(post: CalendarPost): string {
  const facts = marketFacts(post);
  return facts.length ? `\n\n# The market charts' real rates\n- ${facts.join('\n- ')}\nYou may now say these figures, written exactly so.` : '';
}

/** The script as the model wrote it, without the rates the code stored on its charts. */
export const asWritten = (post: CalendarPost) => (post.reel?.scenes ?? []).map((scene) => (scene.chart?.data ? { ...scene, chart: { ...scene.chart, data: undefined } } : scene));

/**
 * The caption with a citation for each series the Reel draws (with the day its rates were fetched) and FRED's
 * notice, as FRED's terms ask; any earlier credit is replaced, and a Reel without rates has none.
 */
export function creditMarketData(post: CalendarPost): void {
  const drawn = (post.reel?.scenes ?? []).flatMap((s) => (s.chart?.kind === 'market' && s.chart.data ? [s.chart.data] : []));
  post.caption = withMarketCredit(post.caption, drawn.map((d: MarketSeries) => ({ series: d.series, accessed: d.accessed ?? new Date().toISOString().slice(0, 10) })));
}

/** A Reel built from a script, with its market charts' rates fetched and credited, and everything that stops it publishing. */
async function checked(post: CalendarPost, source: CalendarPost, weekMonday: Date): Promise<string[]> {
  const fetched = await attachMarketData(post.reel!.scenes);
  creditMarketData(post);
  return [...new Set([...fetched, ...(await reelProblems(post, source, weekMonday))])];
}

const norm = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();

/** The backgrounds the script asked for, stored only when there's at least one (a Reel without reads as it always did). */
export function reelArt(art: ReelScript['art']): { art?: NonNullable<ReelPlan['art']> } {
  const hook = art?.hook?.trim() ?? '';
  const rest = art?.rest?.trim() ?? '';
  return hook || rest ? { art: { hook: { prompt: hook }, rest: { prompt: rest } } } : {};
}

/** Scenes as stored: spoken text cleaned, at most 2 cards, and a chart only when there is a real one. */
export function storedScenes(scenes: ReelScript['scenes']): ReelPlan['scenes'] {
  return scenes.map((s) => ({
    slide: s.slide,
    say: s.say.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim(),
    cards: s.cards.slice(0, 2),
    // Only a real chart is stored, so a Reel without one reads (and fingerprints) as it always did.
    ...(s.chart && s.chart.kind !== 'none' ? { chart: s.chart } : {}),
  }));
}

/** The Reel as a calendar post of its own, from its source carousel and script. */
export function buildReelPost(week: string, weekMonday: Date, source: CalendarPost, script: ReelScript): CalendarPost {
  let caption = script.caption.trim();
  if (!/not financial advice/i.test(caption)) caption = `${caption}\n\nEducational content, not financial advice.`;
  if (source.ctaType === 'follow' && source.series) caption = withFollowAsk(caption, source.series);
  return {
    id: `${week}-${REEL_SLOT.day}`,
    format: 'reel',
    scheduledAt: slotTime(weekMonday, REEL_SLOT).toISOString(),
    status: 'scheduled',
    pillar: source.pillar,
    topic: `Reel: ${source.topic}`,
    ...(source.topicId ? { topicId: source.topicId } : {}),
    slides: structuredClone(source.slides),
    caption,
    hashtags: script.hashtags.map((t) => t.replace(/^#/, '').replace(/\s+/g, '')).filter(Boolean).slice(0, 5),
    altText: source.altText, // Reels can't carry alt text; kept so the post reads like the others
    hookType: source.hookType,
    ctaType: source.ctaType,
    series: source.series,
    rationale: `Reel version of ${source.id}, so the same lesson reaches people who watch Reels.`,
    reel: {
      from: source.id,
      scenes: storedScenes(script.scenes),
      ...reelArt(script.art),
    },
  };
}

/** Everything that stops the Reel from publishing as it is. */
export async function reelProblems(post: CalendarPost, source: CalendarPost, weekStart: Date): Promise<string[]> {
  const problems = [...(await qaPost(post, { fix: true, weekStart })).blocking];
  // Instagram can't tell two posts with the same caption apart, and the publisher's live check matches on it.
  if (norm(post.caption) === norm(source.caption)) problems.push("the Reel's caption is the carousel's caption; it needs its own");
  else if (norm(post.caption.split('\n')[0]) === norm(source.caption.split('\n')[0])) problems.push("the Reel's caption opens with the carousel's first line; write a new hook");
  return problems;
}

export interface PlannedReel {
  post?: CalendarPost;
  warnings: string[];
}

/**
 * Writes the week's Reel. Never throws: without a usable carousel, or when the script can't be written, the
 * week goes ahead without a Reel and the email says why. A script that still breaks a rule after one retry is
 * kept but held, like any other post.
 */
export async function planReel(week: string, weekMonday: Date, posts: CalendarPost[], write: (prompt: string) => Promise<ReelScript> = writeScript): Promise<PlannedReel> {
  const source = pickReelSource(posts);
  if (!source) return { warnings: ['No Reel this week: no carousel that is going out can be turned into one (the Zenlot post never is).'] };
  try {
    const prompt = scriptPrompt(source);
    let post = buildReelPost(week, weekMonday, source, await write(prompt));
    let problems = await checked(post, source, weekMonday);
    if (problems.length) {
      console.warn(`[Reel] script issues: ${problems.join('; ')} — asking for a corrected script`);
      try {
        const real = realRatesNote(post);
        const retry = `${prompt}\n\n# Your previous script\n${JSON.stringify({ scenes: asWritten(post), caption: post.caption, hashtags: post.hashtags })}\n\nIt has these problems:\n- ${problems.join('\n- ')}${real}\n\nReturn the whole script again. Fix every problem and leave the rest as it is.`;
        const fixed = buildReelPost(week, weekMonday, source, await write(retry));
        const fixedProblems = await checked(fixed, source, weekMonday);
        if (fixedProblems.length <= problems.length) [post, problems] = [fixed, fixedProblems];
      } catch (err) {
        console.warn(`[Reel] correction failed, keeping the first script: ${err instanceof Error ? err.message : err}`);
      }
    }
    if (problems.length) return { post: { ...post, status: 'skipped', held: problems }, warnings: [] };
    console.log(`[Reel] ${post.id}: ${post.reel!.scenes.length} scenes from ${source.id}`);
    return { post, warnings: [] };
  } catch (err) {
    return { warnings: [`No Reel this week: its script could not be written (${err instanceof Error ? err.message : err}).`] };
  }
}
