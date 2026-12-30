import fs from 'fs';
import path from 'path';
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { env } from '../config/env';
import { openAIFirst, runChain, schemaSteps } from '../services/llm-providers';
import { DISCOVERY_SLOTS, WEEKLY_SLOTS, slotTime, type Slot } from './calendar';
import { qaPost } from './qa';
import { attachMarketData } from './market-data';
import { asWritten, chartAndArtGuide, creditMarketData, realRatesNote, reelArt, storedScenes } from './reel-script';
import { BRAND_BRIEF, withFollowAsk } from './strategist';
import { topicsForPrompt } from './taxonomy';
import { DiscoveryReelSchema, type CalendarPost, type DiscoveryReel, type TrialGraduation } from './types';

// ---------------------------------------------------------------------------
// Discovery Reels: one a week per DISCOVERY_SLOTS entry, made for people who
// don't follow the account yet. Once the account may post trial Reels
// (trial-eligibility.ts) they publish as those: shown to non-followers first, and
// shared with followers by Instagram itself if they perform (graduation
// SS_PERFORMANCE). Until then they publish as normal Reels, which reach followers
// and non-followers alike. The weekly Reel (reel-script.ts) retells
// a carousel for followers; a discovery Reel is written from scratch, slides and
// script together, from the next idea in content/instagram/discovery-ideas.json.
// It's a calendar post like the others (format "reel", with "discovery"):
// previewed, held and published by the same machinery, and rendered by reel.ts.
// ---------------------------------------------------------------------------

const MODEL = 'claude-opus-5-5';
const claude = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });

/** Instagram shares a trial Reel with followers by itself when it does well with non-followers. */
export const DISCOVERY_GRADUATION: TrialGraduation = 'SS_PERFORMANCE';

export const IDEAS_FILE = path.join(process.cwd(), 'content', 'instagram', 'discovery-ideas.json');

/** Layouts that read on their own in 9:16 (reel.ts). No app screens or the founder's sheet: discovery never sells. */
const DISCOVERY_LAYOUTS = new Set(['cover', 'point', 'stat', 'list', 'mythfact', 'quote', 'cta']);

export interface DiscoveryIdea {
  id: string;
  idea: string;
  angle: string;
  /** A lesson about how a pair really moved: its Reel may draw real market charts (FRED rates). */
  market?: boolean;
}

/** Whether a discovery Reel may draw market charts: only for a market idea, and only with a FRED key to fetch them. */
export const marketAllowed = (idea: DiscoveryIdea | null): boolean => !!idea?.market && !!env.FRED_API_KEY;

export function loadIdeas(file = IDEAS_FILE): DiscoveryIdea[] {
  if (!fs.existsSync(file)) return [];
  const ideas = (JSON.parse(fs.readFileSync(file, 'utf8')) as { ideas?: unknown }).ideas;
  if (!Array.isArray(ideas)) throw new Error(`${path.basename(file)} has no list of ideas`);
  return ideas.filter((i): i is DiscoveryIdea => typeof i?.id === 'string' && typeof i?.idea === 'string' && i.idea.trim() !== '').map((i) => ({ ...i, angle: i.angle ?? '', market: i.market === true }));
}

/**
 * The ideas to use next, in file order: those no discovery Reel has used. An idea counts as used once a Reel was
 * made from it, unless that Reel was skipped by hand or missed (it never ran). One the planner held still counts:
 * it waits in the calendar to be fixed, and a held idea coming back every week would never let the list move on.
 */
export function unusedIdeas(ideas: DiscoveryIdea[], posts: CalendarPost[]): DiscoveryIdea[] {
  const used = new Set(posts.filter((p) => p.discovery?.ideaId && p.status !== 'missed' && !(p.status === 'skipped' && !p.held?.length)).map((p) => p.discovery!.ideaId!));
  return ideas.filter((i) => !used.has(i.id));
}

/** The series a discovery Reel invites people to follow: the weekly series for its pillar. */
export function seriesFor(pillar: CalendarPost['pillar']): string {
  return WEEKLY_SLOTS.find((s) => s.pillars.includes(pillar))?.series ?? 'Survival Maths';
}

/** The prompt for one discovery Reel. Market charts are offered only for a market idea with a FRED key (`opts` overrides). */
export function discoveryPrompt(idea: DiscoveryIdea | null, recent: CalendarPost[], opts: { market?: boolean; today?: Date; trial?: boolean } = {}): string {
  const market = opts.market ?? marketAllowed(idea);
  const series = [...new Set(WEEKLY_SLOTS.filter((s) => !s.pillars.includes('product')).map((s) => `${s.series} (${s.pillars.join(', ')})`))].join('; ');
  const earlier = recent
    .filter((p) => p.discovery)
    .map((p) => `- ${p.topic}`)
    .slice(-12)
    .join('\n');
  const topic = idea
    ? `# The topic
${idea.idea}
${idea.angle ? `Angle: ${idea.angle}` : ''}${
        market
          ? `
Show it with real market charts (kind "market", see below) on the slides about how the pair moved: past periods
only, told as what happened, never what comes next. Every other figure is an illustrative example, as usual.`
          : ''
      }`
    : `# The topic
Choose one yourself: a single, concrete risk or discipline lesson a stranger can learn in 40 seconds. It must be
different from these earlier discovery Reels:
${earlier || '(none yet)'}`;
  return `You write a "discovery Reel" for Zenlot's Instagram: a short video made for people who have NEVER seen the account.
${
    opts.trial
      ? 'Instagram shows it to non-followers first, as a trial Reel. Followers only see it if strangers like it.'
      : 'It is posted as a normal Reel, which Instagram can recommend to people who don\'t follow the account.'
  } So it must
work cold: no "as we covered", no series in-jokes, no assumed context. It earns a follow by teaching one useful thing
fast. You write its slides (the visuals, laid out 9:16) and the voiceover script together.
${BRAND_BRIEF}
For a discovery Reel: never name Zenlot or the app in the slides or script. The caption ends with a follow ask
(added for you if missing). No market event, date or news${market ? ' (a market chart\'s past period is the one exception)' : ''}.

${topic}

# Topics (set topicId to the closest)
${topicsForPrompt()}

# Slides (4-7)
Layouts allowed: cover, point, stat, list, mythfact, quote, cta. Every slide has every field; unused ones are "" or [].
"screen" is always "".
- Slide 0 is a cover: kicker (2-3 words), title = the hook (<= 9 words), body (one-line promise).
- Middle slides: one idea each, building to the payoff. Prefer stat slides for numbers.
  - point: kicker ("01", "02"...), title (<= 10 words), body (<= 30 words; spoken, not shown).
  - stat: stat (short figure like "-41%" or "1.5R"), title (label, <= 8 words), body (<= 25 words).
  - list: kicker, title (<= 8 words), items (3-5 items, each <= 6 words).
  - mythfact: kicker ("Myth vs fact"), title = the myth (<= 12 words), body = the fact (<= 25 words).
  - quote: kicker, title = a punchy original one-liner (<= 14 words), body (<= 6 words).
- The last slide is a cta: title (<= 8 words) asks them to follow for the lesson's kind of content; body (<= 20 words).
- Show working as plain sums so it can be re-checked ("10,000 x 0.98 x 0.98 = 9,604"). Slide font is basic Latin:
  no "^", "~", "≈", arrows or emoji; say "about". Wrap 1-2 key words per slide in **double asterisks**.
- Every number must be arithmetically correct. Illustrative examples only; no invented statistics.

# Script (scenes)
- 4-8 scenes in slide order; scene 1 shows slide 0. You may give one slide two scenes; never go backwards.
- Scene 1 is the hook: under 14 words, says the most striking number or the painful truth in the first 2 seconds.
- Each "say" is 6-30 words of natural spoken English: short sentences, contractions, an upbeat trading coach. No hype
  words, no "guys", no emojis, no hashtags. The whole script is 90-140 words (35-55 seconds).
- Only say numbers the slides show, written as digits the way the slides write them.
- The last scene asks them to follow and ends with "Educational, not financial advice."
- cards: only for a slide whose body compares figures its title doesn't show. Up to 2 per scene: label under
  6 words, value copied from the slide. Otherwise [].
${chartAndArtGuide({ market, today: opts.today })}

# Caption and tags
- caption: line 1 is a new hook under 125 characters; 40-120 words in short paragraphs; one extra insight; a follow
  ask naming what they'll get ("Follow @zenlot_app for more <series>"); last line "Educational content, not financial advice."
  No hashtags in it. Series names by pillar: ${series}.
- hashtags: 3-5 specific ones without "#", chosen for reach with new traders (e.g. forextrading, riskmanagement,
  tradingpsychology, forexforbeginners, tradingtips).
- hookType: honest tag for the opening. pillar: one of risk-math, psychology, process, journaling, myth-busting.
- altText: what the cover shows. rationale: why a stranger would stop scrolling.`;
}

async function writeWithClaude(prompt: string): Promise<DiscoveryReel> {
  const response = await claude.beta.messages.parse({
    model: MODEL,
    max_tokens: 12000,
    thinking: { type: 'adaptive' },
    output_config: { effort: 'high', format: betaZodOutputFormat(DiscoveryReelSchema) },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    messages: [{ role: 'user', content: prompt }],
  });
  if (response.stop_reason === 'refusal') throw new Error(`Claude declined to write the discovery Reel (${response.stop_details?.category ?? 'unknown'})`);
  if (!response.parsed_output) throw new Error('Discovery Reel did not parse');
  return response.parsed_output;
}

/** OpenAI (GPT-6.2 Sol, structured output), then Claude Opus 5.5, then Grok (JSON checked against the same schema). */
export function writeDiscovery(prompt: string): Promise<DiscoveryReel> {
  const backups = schemaSteps(prompt, DiscoveryReelSchema, { name: 'discovery_reel', maxTokens: 8000, tier: 'writing' });
  return runChain<DiscoveryReel>('writeDiscoveryReel', openAIFirst<DiscoveryReel>({ name: 'anthropic', run: () => writeWithClaude(prompt) }, backups));
}

/** The discovery Reel as a calendar post of its own: a trial Reel with `trial`, otherwise a normal Reel. */
export function buildDiscoveryPost(week: string, weekMonday: Date, slot: Pick<Slot, 'day' | 'hourUtc'>, reel: DiscoveryReel, idea: DiscoveryIdea | null, trial = false): CalendarPost {
  const id = `${week}-${slot.day}`;
  const series = seriesFor(reel.pillar);
  let caption = reel.caption.trim();
  if (!/not financial advice/i.test(caption)) caption = `${caption}\n\nEducational content, not financial advice.`;
  caption = withFollowAsk(caption, series);
  return {
    id,
    format: 'reel',
    scheduledAt: slotTime(weekMonday, slot).toISOString(),
    status: 'scheduled',
    pillar: reel.pillar,
    topic: `Discovery Reel: ${reel.topic}`,
    topicId: reel.topicId,
    slides: reel.slides.map((s) => ({ ...s, screen: '' })),
    caption,
    hashtags: reel.hashtags.map((t) => t.replace(/^#/, '').replace(/\s+/g, '')).filter(Boolean).slice(0, 5),
    altText: reel.altText, // Reels can't carry alt text; kept so the post reads like the others
    hookType: reel.hookType,
    ctaType: 'follow',
    series,
    rationale: reel.rationale,
    reel: {
      from: id, // nothing to retell: its own id, which also picks its music
      scenes: storedScenes(reel.scenes),
      ...reelArt(reel.art),
    },
    discovery: { ...(trial ? { graduation: DISCOVERY_GRADUATION } : {}), ...(idea ? { ideaId: idea.id } : {}) },
  };
}

const norm = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();

/** Everything that stops a discovery Reel from publishing as it is: every post's checks, then its own rules. */
export async function discoveryProblems(post: CalendarPost, others: CalendarPost[], weekStart: Date, opts: { market?: boolean } = {}): Promise<string[]> {
  return [...new Set([...(await qaPost(post, { fix: true, weekStart })).blocking, ...discoveryRuleIssues(post, others, opts)])];
}

/** The rules only a discovery Reel has: its shape, no selling, and a caption of its own. */
export function discoveryRuleIssues(post: CalendarPost, others: CalendarPost[], opts: { market?: boolean } = {}): string[] {
  const problems: string[] = [];
  const { slides } = post;
  if (slides.length < 4 || slides.length > 7) problems.push(`discovery Reel has ${slides.length} slides; it needs 4 to 7`);
  if (slides[0]?.layout !== 'cover') problems.push('discovery Reel must open on a cover slide');
  if (slides[slides.length - 1]?.layout !== 'cta') problems.push('discovery Reel must end on a cta slide');
  const odd = [...new Set(slides.map((s) => s.layout).filter((l) => !DISCOVERY_LAYOUTS.has(l)))];
  if (odd.length) problems.push(`discovery Reel uses ${odd.join(', ')}; only ${[...DISCOVERY_LAYOUTS].join(', ')} work in it`);
  // Only a market idea's Reel draws real rates (fetched, checked and credited by planDiscoveryReels).
  if (!opts.market && (post.reel?.scenes ?? []).some((s) => s.chart?.kind === 'market')) {
    problems.push("this discovery Reel draws no market charts (only a market idea's does); use another chart or none");
  }
  // It's for strangers: teaching only. The follow ask's @zenlot_app is the one mention allowed.
  const said = [...slides.flatMap((s) => [s.kicker, s.title, s.body, s.stat, ...s.items]), ...(post.reel?.scenes ?? []).map((s) => s.say), post.caption.replace(/@zenlot_app/gi, '')];
  if (said.some((t) => /\bzenlot\b/i.test(t))) problems.push('discovery Reel names Zenlot; it only teaches (the caption\'s "Follow @zenlot_app" is added for you)');
  // Instagram can't tell two posts with the same caption apart, and the publisher's live check matches on it.
  const first = norm(post.caption.split('\n')[0]);
  const twin = others.find((o) => o.id !== post.id && (norm(o.caption) === norm(post.caption) || norm(o.caption.split('\n')[0]) === first));
  if (twin) problems.push(`its caption opens like ${twin.id}'s; write a new hook`);
  return problems;
}

export interface PlannedDiscovery {
  posts: CalendarPost[];
  warnings: string[];
}

/**
 * Writes the week's discovery Reels, one per DISCOVERY_SLOTS entry. Never throws: a Reel that can't be written is
 * left out and the email says why. One that still breaks a rule after one retry is kept but held, like any post.
 */
export async function planDiscoveryReels(
  week: string,
  weekMonday: Date,
  weekPosts: CalendarPost[],
  history: CalendarPost[],
  opts: {
    write?: (prompt: string) => Promise<DiscoveryReel>;
    ideas?: DiscoveryIdea[];
    slots?: Array<Pick<Slot, 'day' | 'hourUtc'>>;
    check?: typeof discoveryProblems;
    /** Fetches each market chart's rates (attachMarketData); tests pass a fake. */
    attach?: typeof attachMarketData;
    /** The account may post trial Reels (canScheduleTrialReel). Without it they're planned as normal Reels. */
    trial?: boolean;
  } = {},
): Promise<PlannedDiscovery> {
  const write = opts.write ?? writeDiscovery;
  const check = opts.check ?? discoveryProblems;
  const slots = opts.slots ?? DISCOVERY_SLOTS;
  const attach = opts.attach ?? attachMarketData;
  const trial = opts.trial ?? false;
  const out: CalendarPost[] = [];
  const warnings: string[] = [];
  let ideas: DiscoveryIdea[];
  try {
    ideas = unusedIdeas(opts.ideas ?? loadIdeas(), history);
  } catch (err) {
    ideas = [];
    warnings.push(`The discovery ideas list could not be read (${err instanceof Error ? err.message : err}); the planner chose the topic.`);
  }
  for (const slot of slots) {
    const taken = weekPosts.find((p) => p.id === `${week}-${slot.day}`);
    if (taken) {
      warnings.push(`No discovery Reel on ${slot.day}: ${taken.id} is already there. Give discovery Reels days with no other post.`);
      continue;
    }
    const idea = ideas.shift() ?? null;
    if (!idea) warnings.push(`The discovery ideas list has run out, so the planner chose the ${slot.day} discovery Reel's topic. Add ideas to content/instagram/discovery-ideas.json.`);
    try {
      const market = marketAllowed(idea);
      if (idea?.market && !market) warnings.push(`The ${slot.day} discovery Reel ("${idea.id}") is about how a pair moved, but there's no FRED_API_KEY, so it has no market chart.`);
      const prompt = discoveryPrompt(idea, [...history, ...out], { market, trial });
      const others = [...weekPosts, ...out];
      // As for the weekly Reel: market charts get their rates and the caption its FRED credit before the checks.
      const checked = async (p: CalendarPost) => {
        const fetched = market ? await attach(p.reel!.scenes) : [];
        if (market) creditMarketData(p);
        return [...new Set([...fetched, ...(await check(p, others, weekMonday, { market }))])];
      };
      let post = buildDiscoveryPost(week, weekMonday, slot, await write(prompt), idea, trial);
      let problems = await checked(post);
      if (problems.length) {
        console.warn(`[Discovery] ${post.id} issues: ${problems.join('; ')} — asking for a corrected version`);
        try {
          const art = post.reel!.art && { hook: post.reel!.art.hook.prompt, rest: post.reel!.art.rest.prompt };
          const previous = { pillar: post.pillar, topic: post.topic, topicId: post.topicId, hookType: post.hookType, slides: post.slides, scenes: asWritten(post), art, caption: post.caption, hashtags: post.hashtags, altText: post.altText };
          const retry = `${prompt}\n\n# Your previous version\n${JSON.stringify(previous)}\n\nIt has these problems:\n- ${problems.join('\n- ')}${realRatesNote(post)}\n\nReturn the whole Reel again. Fix every problem and leave the rest as it is.`;
          const fixed = buildDiscoveryPost(week, weekMonday, slot, await write(retry), idea, trial);
          const fixedProblems = await checked(fixed);
          if (fixedProblems.length <= problems.length) [post, problems] = [fixed, fixedProblems];
        } catch (err) {
          console.warn(`[Discovery] correction failed, keeping the first version: ${err instanceof Error ? err.message : err}`);
        }
      }
      if (problems.length) post = { ...post, status: 'skipped', held: problems };
      else console.log(`[Discovery] ${post.id}: ${post.reel!.scenes.length} scenes, ${idea ? `idea "${idea.id}"` : 'topic chosen by the planner'}`);
      out.push(post);
    } catch (err) {
      if (idea) ideas.unshift(idea); // unused: the next slot (or next week) gets it
      warnings.push(`No discovery Reel on ${slot.day}: it could not be written (${err instanceof Error ? err.message : err}).`);
    }
  }
  return { posts: out, warnings };
}
