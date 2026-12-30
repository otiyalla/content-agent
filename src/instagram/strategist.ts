import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { env } from '../config/env';
import { openAIFirst, runChain, schemaSteps } from '../services/llm-providers';
import { FOUNDER_SIGN_OFF, ZENLOT_PRODUCT } from '../config/zenlot';
import { screensForPrompt } from './screens';
import { qaPost } from './qa';
import { WeekPlanSchema, type WeekPlan, type PlannedPost, type CalendarPost } from './types';
import { minFollowPosts } from './account';
import { groupReachLines } from './group-reach';
import { ZENLOT_SERIES, type Slot } from './calendar';
import { topicsForPrompt } from './taxonomy';
import { eventIssues, eventNotes, eventsRunOut, lateForEvent, postFields } from './events';
import { seasonalNotes } from './seasonal';
import { SNAPSHOTS } from './insights';

// ---------------------------------------------------------------------------
// The Instagram strategist: plans a full week of posts in one structured call.
//
// Model: Claude Opus 5.5 with schema-constrained output, so the result always
// matches WeekPlanSchema. Server-side refusal fallback is enabled — if Opus
// declines (e.g. a false-positive safety classifier on trading content), the
// API retries on a fallback model within the same call. If the Anthropic API
// itself is unavailable, OpenAI and then xAI Grok take over; their JSON is
// validated against the same schema.
// ---------------------------------------------------------------------------

const MODEL = 'claude-opus-5-5';
const claude = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });

export const BRAND_BRIEF = `
# Zenlot
${ZENLOT_PRODUCT}

# Audience
Retail forex traders, mostly 20-40, beginner to intermediate. Many have blown at
least one account. They are drowning in strategy content and signals; what they
lack is risk discipline and self-awareness. They follow accounts that make them
feel smarter and more in control, not ones that sell to them.

# Voice
Calm, sharp, numerate. A seasoned risk manager who respects the reader. Short
sentences. Concrete numbers. Zero hype, zero "lambo" culture, zero emojis spam
(at most one or two purposeful emojis per caption). Never preachy.

# Hard rules
- Education only. Never give trade signals, price predictions, or tell people what to buy/sell.
- Never promise or imply guaranteed returns.
- Every number must be arithmetically correct and either derived from maths you can show
  (e.g. drawdown recovery = 1/(1-loss) - 1) or framed as an illustrative example.
  Do NOT invent research statistics ("90% of traders...") unless widely documented, and
  if used, phrase cautiously ("most retail CFD accounts lose money" style).
- Never quote real past exchange rates or moves from memory ("EUR/USD fell 13% in 2022"): they can't be checked.
  Frame numbers as illustrative ("say a pair moves 5%"). A Reel made from the post may add a chart of real past
  rates, which the code fetches and checks.
- Every caption ends with the line: "Educational content, not financial advice."
- Mention Zenlot by name in at most ONE post per week: either the "product" post or the "founder" post
  (never both in one week), and even
  then lead with the problem. Describe only features listed above, with the verbs it really
  does (recommends, warns, records, grades, flags) — never "enforces", "auto-sizes your orders" or "places trades". Other posts may end with a soft "link in bio" only on the cta slide.
`;

const FORMAT_GUIDE = `
# Formats
Each slot is either a "carousel" (3-8 slides) or a "single" (exactly 1 slide).

Slide layouts available (field usage):
- cover:    kicker (2-3 word category, e.g. "Risk math"), title (the hook, <= 10 words), body (one-line promise)
- point:    kicker (e.g. "01" or "Step 2"), title (<= 10 words), body (<= 35 words explaining it)
- stat:     stat (short number like "-30%" or "1.5R"), title (label, <= 8 words), body (<= 25 words)
- list:     kicker, title (<= 8 words), items (3-6 items, each <= 8 words)
- mythfact: kicker ("Myth vs fact"), title = the myth (<= 15 words), body = the fact (<= 30 words)
- quote:    kicker (category), title = a punchy original one-liner (<= 16 words), body = short framing (<= 6 words)
- question: kicker ("Your turn"), title = the question (<= 10 words), items = 2-4 answer options (<= 5 words each), body = optional nudge
- cta:      title (<= 8 words: the post's one ask, matching its ctaType; the template adds the button), body (<= 25 words; may mention Zenlot softly + "link in bio")
- screen:   a REAL Zenlot app screenshot in a phone frame. kicker (1-2 words), title (<= 7 words), body (<= 14 words),
            screen = one of the screen ids below. All other fields empty. The top ~60% of the screenshot is visible.
- sheet:    FOUNDER POST ONLY, at most once: the founder's real original Excel trading journal, the sheet Zenlot grew
            out of. kicker (1-2 words), title (<= 7 words), body (<= 16 words). All other fields empty. The image shows
            columns for entry, stop loss, take profit, pips, results and "Mistake for SL / Success for TP" notes.
            Never quote figures from it, and never say what it shows about his results.

Every slide must include the "screen" field: a screen id for layout "screen", otherwise "".

# Real app screens available (use ONLY in the weekly "product" post)
${screensForPrompt()}

Screen rules:
- The "sheet" layout is not an app screen: use it only in the founder post, when that post's part of the story is the
  spreadsheet (how it started, what it couldn't do, how it kept evolving).
- The product post should use 2-3 "screen" slides (a founder post may use at most 1), preferring "hero" and "good" screens. Avoid "weak" screens.
- A screen slide's title/body must describe what that screen visibly shows. Never claim something the screen doesn't show.
- Don't use the same screen twice in a week. Only product and founder posts may use screen slides.

Text highlighting: wrap 1-3 key words in **double asterisks** inside title/body to render them in the brand accent colour.
Use it on most slides, sparingly.
Slide characters: the slide font only has basic Latin letters, digits and common punctuation. Write maths in plain
words and plain sums ("0.6 x 0.6 x 0.6 x 0.6 x 0.6 = 7.8%", "about 1 in 13"). Never code notation: no "^", "~", superscripts,
≈, arrows, ticks or emoji on slides. Say "about" instead of "~". For a long chain, say it ("ten losses in a row at 1% each
leaves 90.4%") rather than writing a power. Highlight what's true, never the mistake or the myth.
Show your working: write each calculation as a plain equation ("3 / 7 = 42.9%", "$50 / (25 x $10) = 0.2 lots")
so it can be re-checked automatically. Slides with money amounts get an "Illustrative example" label automatically.

Carousel structure that performs:
  1. cover with a scroll-stopping hook (curiosity gap, contrarian claim, or painful truth)
  2. 2-6 value slides (point / stat / list / mythfact) — one idea per slide, building logically
  3. final cta slide

Singles should be the most saveable formats: list (checklists), mythfact, stat, quote, or question.
Use "question" at most once per week.

# Tags (used to learn what works; tag honestly)
- hookType: the kind of opening the cover and caption line 1 use (stat, myth, question, mistake, story, how-to, checklist, contrarian).
- ctaType: the main call to action (save, share, comment, follow, link).
- series: the recurring series name if the post belongs to one, else "".

# Topics (set topicId to the closest)
${topicsForPrompt()}

# Captions
- Line 1 is a hook under 125 characters (it's all people see before "more").
- 60-180 words total, short paragraphs separated by blank lines.
- Expand on the post; give one extra insight not on the slides.
- End with a call to action (save / share with a trading friend / comment) then the disclaimer line.
- No hashtags in the caption — they go in the hashtags field (3-5, specific, e.g. forextrading, riskmanagement,
  tradingpsychology, forexeducation, tradingjournal; avoid generic spam like #money #rich). Choose them for the
  post's own topic: no tag appears on more than 2 of the week's posts.
`;

export interface PlanningContext {
  weekLabel: string; // e.g. "2026-W48 (Mon 23 Nov – Sun 29 Nov)"
  slots: Slot[];
  recentPosts: CalendarPost[]; // previous weeks, for de-duplication and learning
  notes?: string; // optional steer from a human, e.g. "focus on NFP week"
  followers?: number; // current follower count; below FOLLOWER_GOAL the week must ask for follows
  weekStart?: Date; // Monday of the planned week, for seasonal moments and market events
}

// The gate before the planner may compare posts. Counting posts alone isn't enough: ten posts with a
// reach of 3 would pass, and a single follow would read as 333 per 1,000. So it also needs enough people.
export const MIN_MEASURED_POSTS = 10; // posts measured at the same age
export const MIN_POST_REACH = 30; // below this, a post's rates are noise and it isn't ranked
export const MIN_TOTAL_REACH = 1000; // accounts reached across the ranked posts
export const MIN_FOLLOWS = 10; // follows across the ranked posts before follows per 1,000 can rank
// Ranked on the 7-day snapshot: Meta's numbers can still be filling in at 48 hours.
const AGE = '7d';

/**
 * What the planner learns from. Posts are compared only on their 7-day
 * snapshot (same age for every post), and posts reaching fewer than
 * MIN_POST_REACH accounts are left out. Until enough posts and people are
 * measured, the planner is told not to draw conclusions at all; until enough
 * follows, posts are ranked on engagement only.
 */
export function performanceSummary(posts: CalendarPost[], now = new Date()): string {
  // Reels report no follows or profile visits, so they'd read as zero-follow posts and skew every follow rate,
  // including the hook and CTA they copied from their carousel. They're listed on their own (reelSummary).
  const published = posts.filter((p) => p.status === 'published' && !p.reel);
  const reels = reelSummary(posts);
  if (published.length === 0) return ['No published posts yet — this is a fresh account. Follow the brief and the pillar mix.', ...reels].join('\n');

  const aged = published.filter((p) => p.insightSnapshots?.[AGE]);
  const noReach = aged.filter((p) => typeof p.insightSnapshots![AGE]!.reach !== 'number');
  const measured = aged.filter((p) => (p.insightSnapshots![AGE]!.reach ?? 0) >= MIN_POST_REACH);
  const lowReach = aged.filter((p) => !noReach.includes(p) && !measured.includes(p));
  // Past the snapshot window with no snapshot: the window was missed, and it won't be taken later.
  const closes = SNAPSHOTS[AGE].at + SNAPSHOTS[AGE].window;
  const unaged = published.filter((p) => !p.insightSnapshots?.[AGE]);
  const missed = unaged.filter((p) => p.published && now.getTime() - Date.parse(p.published.publishedAt) >= closes).length;
  const notYet = unaged.length - missed;

  const scored = measured.map((p) => {
    const i = p.insightSnapshots![AGE]!;
    const reach = i.reach ?? 0;
    const engagement = (i.saved ?? 0) * 3 + (i.shares ?? 0) * 3 + (i.comments ?? 0) * 2 + (i.likes ?? 0);
    return { p, i, reach, follows: i.follows ?? 0, followRate: ((i.follows ?? 0) / reach) * 1000, rate: engagement / reach };
  });
  const totalReach = scored.reduce((a, s) => a + s.reach, 0);
  const totalFollows = scored.reduce((a, s) => a + s.follows, 0);
  const byFollows = totalFollows >= MIN_FOLLOWS;
  // Growth first: follows per 1,000 reach, with weighted engagement (saves and shares count most) breaking ties.
  // Until there are enough follows to compare, one follow more or less decides the order, so use engagement only.
  scored.sort((a, b) => (byFollows ? b.followRate - a.followRate : 0) || b.rate - a.rate);

  const label = (p: CalendarPost) =>
    `[${p.pillar}, ${p.slides.length > 1 ? 'carousel' : p.slides[0]?.layout}, ${p.id.split('-').pop()}, hook ${p.hookType ?? '?'}, cta ${p.ctaType ?? '?'}] "${(p.slides[0]?.title ?? '').replace(/\*\*/g, '')}"`;
  // Below MIN_FOLLOWS a rate per 1,000 is one follow more or less, so only the count is shown.
  const line = ({ p, i, reach, followRate, rate }: (typeof scored)[number]) =>
    `- ${label(p)} — at 7 days: reach ${reach}, follows ${i.follows ?? 0}${byFollows ? ` (${followRate.toFixed(1)} per 1k reach)` : ''}, profile visits ${i.profileVisits ?? 0}, link taps ${i.linkTaps === undefined ? 'unknown' : i.linkTapsFrom ? `at least ${i.linkTaps}` : i.linkTaps}, saves ${i.saved ?? 0}, shares ${i.shares ?? 0}, weighted engagement ${(rate * 100).toFixed(1)}%`;

  // Follows per 1,000 reach by tag, pooled (all follows over all reach), so one small post can't dominate.
  const byTag = (key: 'hookType' | 'ctaType') => {
    const groups = new Map<string, { n: number; reach: number; follows: number }>();
    for (const s of scored) {
      const tag = s.p[key] ?? 'untagged';
      const g = groups.get(tag) ?? { n: 0, reach: 0, follows: 0 };
      groups.set(tag, { n: g.n + 1, reach: g.reach + s.reach, follows: g.follows + s.follows });
    }
    return [...groups.entries()]
      .map(([tag, g]) => ({ tag, n: g.n, avg: (g.follows / g.reach) * 1000 }))
      .sort((a, b) => b.avg - a.avg)
      .map((g) => `${g.tag} ${g.avg.toFixed(1)}/1k (${g.n} post${g.n > 1 ? 's' : ''})`)
      .join(', ');
  };

  const counts = [
    `${published.length} published post(s); ${measured.length} measured at 7 days, reaching ${totalReach} accounts with ${totalFollows} follow(s)`,
    notYet ? `${notYet} not yet measured (younger than 7 days)` : '',
    missed ? `${missed} with no 7-day numbers (published before snapshots existed, or the snapshot was missed)` : '',
    lowReach.length ? `${lowReach.length} left out for reaching fewer than ${MIN_POST_REACH} accounts` : '',
    noReach.length ? `${noReach.length} left out because Instagram reported no reach` : '',
  ].filter(Boolean).join('; ');

  // Shown by name so the planner sees what flopped, not just the weakest of the posts that were ranked.
  const flops = lowReach.length
    ? [`Reached fewer than ${MIN_POST_REACH} accounts at 7 days, so not ranked:`, ...lowReach.map((p) => `- ${label(p)} — reach ${p.insightSnapshots![AGE]!.reach}`)]
    : [];

  const groups = groupReachLines(published);

  const short = [
    measured.length < MIN_MEASURED_POSTS ? `${MIN_MEASURED_POSTS} posts measured at 7 days` : '',
    totalReach < MIN_TOTAL_REACH ? `a combined reach of ${MIN_TOTAL_REACH.toLocaleString('en-US')}` : '',
  ].filter(Boolean);
  if (short.length) {
    return [
      `NOT ENOUGH DATA YET: ${counts}. Comparing needs ${short.join(' and ')}, counting only posts that reached at least ${MIN_POST_REACH} accounts.`,
      `Do not infer what works or doesn't from any single post${groups.length ? ', only from the comparison of kinds of post below' : ''}, and don't cite these numbers as evidence in rationales${groups.length ? ' beyond what that comparison says' : ''}. Follow the brief and the pillar mix, and vary formats so future weeks can be compared.`,
      ...(scored.length ? ['For reference only:', ...scored.map(line)] : []),
      ...groups,
      ...flops,
      ...reels,
    ].join('\n');
  }

  return [
    byFollows
      ? `${counts}. All numbers below are at 7 days after publishing, so posts are comparable. Posts are ranked by follows per 1,000 reach (growth), then by weighted engagement.`
      : `${counts}. All numbers below are at 7 days after publishing, so posts are comparable. Fewer than ${MIN_FOLLOWS} follows so far, too few to compare growth, so posts are ranked by weighted engagement only. Don't draw conclusions about which posts bring follows.`,
    'Best performers:',
    ...scored.slice(0, 3).map(line),
    'Weakest performers:',
    ...scored.slice(-3).reverse().map(line),
    ...(byFollows
      ? [`Follows per 1k reach by hook: ${byTag('hookType')}.`, `Follows per 1k reach by CTA: ${byTag('ctaType')}.`, 'Groups with fewer than 3 posts are hints, not evidence.']
      : []),
    ...groups,
    ...flops,
    ...reels,
  ].join('\n');
}

/** The Reels, at 7 days, kept out of the rankings above: Instagram reports no follows for them. */
function reelSummary(posts: CalendarPost[]): string[] {
  const measured = posts.filter((p) => p.status === 'published' && p.reel && p.insightSnapshots?.[AGE]);
  if (!measured.length) return [];
  const line = (p: CalendarPost) => {
    const i = p.insightSnapshots![AGE]!;
    const watch = i.avgWatchMs === undefined ? 'unknown' : `${(i.avgWatchMs / 1000).toFixed(1)}s`;
    const from = p.discovery ? '' : ` from ${p.reel!.from}`;
    return `- ${p.id.split('-').pop()}${from}, "${(p.slides[0]?.title ?? '').replace(/\*\*/g, '')}" — at 7 days: reach ${i.reach ?? '?'}, saves ${i.saved ?? 0}, shares ${i.shares ?? 0}, likes ${i.likes ?? 0}, comments ${i.comments ?? 0}, avg watch ${watch}`;
  };
  const weekly = measured.filter((p) => !p.discovery);
  // A Reel planned as a trial but recorded without the mode was found live after a crash (see publishReel in the
  // publisher), and Instagram doesn't tell us which mode it went out in. It's no evidence for either kind.
  const modeUnknown = (p: CalendarPost) => Boolean(p.discovery?.graduation && !p.published?.trial);
  const discovery = measured.filter((p) => p.discovery && !modeUnknown(p));
  const unknown = measured.filter(modeUnknown);
  return [
    ...(weekly.length
      ? ['Reels (the weekly carousel retold as a video; not in the rankings or totals above, because Instagram reports no follows for Reels. Compare them only with each other):', ...weekly.map(line)]
      : []),
    ...(discovery.length
      ? ['Discovery Reels (made for non-followers; compare them only with each other, never with the weekly Reels, and trial with trial):', ...discovery.map((p) => `${line(p)}, ${p.published?.trial ? 'trial Reel (non-followers first)' : 'normal Reel'}`)]
      : []),
    ...(unknown.length
      ? ['Discovery Reels with an unknown mode (planned as trial Reels, but how they went out was not recorded; leave them out of any trial or normal comparison):', ...unknown.map(line)]
      : []),
  ];
}

function followRule(min: number): string {
  const how = 'A "follow" post names its series in the caption\'s ask ("Follow for more Survival Maths"), so people know what they get.';
  return min ? `The account is new, so at least ${min} posts use "follow". ${how}` : `"follow" is optional. ${how}`;
}

/**
 * An ask to follow the account that says what following gets you: "Follow for more <series>" or
 * "Follow @zenlot_app ... <series>". "Follow your Pre-Trade Check" is advice, not an ask.
 */
export function asksToFollow(text: string, series: string): boolean {
  const plain = (s: string) => s.replace(/\*\*/g, '').replace(/[’]/g, "'").toLowerCase();
  return plain(text)
    .split(/[.!?\n]/)
    .some((sentence) => {
      const ask = /\bfollow\s+(?:(?:us|along|zenlot)\s+)?(?:for\b|@zenlot_app\b)/.exec(sentence);
      return ask !== null && sentence.slice(ask.index).includes(plain(series));
    });
}

/** Adds the follow ask to a caption that lacks it, before the disclaimer. */
export function withFollowAsk(caption: string, series: string): string {
  if (asksToFollow(caption, series)) return caption;
  const ask = `Follow @zenlot_app for more ${series}.`;
  const lines = caption.trimEnd().split('\n');
  const at = lines.map((l) => /not financial advice/i.test(l)).lastIndexOf(true);
  if (at < 0) return `${lines.join('\n')}\n\n${ask}`;
  return [...lines.slice(0, at), ask, '', ...lines.slice(at)].join('\n');
}

/** Signs a founder post's caption, before the follow ask and disclaimer. Adds it once. */
export function withFounderSignOff(caption: string): string {
  if (caption.includes(FOUNDER_SIGN_OFF)) return caption;
  const lines = caption.trimEnd().split('\n');
  const tail = lines.findIndex((l) => /not financial advice/i.test(l) || /^Follow @zenlot_app\b/i.test(l.trim()));
  if (tail < 0) return `${lines.join('\n')}\n\n${FOUNDER_SIGN_OFF}`;
  const head = lines.slice(0, tail);
  while (head.length && !head.at(-1)!.trim()) head.pop();
  return [...head, '', FOUNDER_SIGN_OFF, '', ...lines.slice(tail)].join('\n');
}

export function buildPrompt(ctx: PlanningContext): string {
  const slotLines = ctx.slots
    .map((s, i) => `  slot ${i}: ${s.day.toUpperCase()} ${s.hourUtc}:00 UTC — ${s.format} — series "${s.series}" — pillar ${s.pillars.join(' or ')}. ${s.brief}`)
    .join('\n');
  const season = ctx.weekStart ? seasonalNotes(ctx.weekStart) : '';
  const events = ctx.weekStart ? eventNotes(ctx.weekStart, ctx.slots) : '';
  // Posts that were held or missed never ran, so their angle is still free. A vetoed one was turned down: don't repeat it.
  const recentTitles =
    ctx.recentPosts
      .filter((p) => p.status !== 'missed' && !(p.status === 'skipped' && p.held))
      .map((p) => `- (${p.pillar}) ${p.topic}${p.status === 'skipped' ? ' [vetoed, never ran]' : ''}`)
      .join('\n') || '- none yet';

  return `You are Zenlot's Instagram strategist and content lead. Plan next week's Instagram feed posts.
${BRAND_BRIEF}
${FORMAT_GUIDE}
# This week
Week: ${ctx.weekLabel}
Slots to fill (one post per slot, use each slot index exactly once):
${slotLines}

Each slot is a recurring series with its own pillar (above). Use the slot's pillar.
The Wednesday slot is the week's only Zenlot post: "product" (series "${ZENLOT_SERIES.product}") OR "founder"
(series "${ZENLOT_SERIES.founder}"). Alternate them: if the most recent Zenlot post in the history below (ignoring vetoed ones) was
"founder", make this week's "product", and vice versa (start with "founder" if there's no history, so new
followers meet the person behind the app). No other post mentions Zenlot except a soft "link in bio" on a cta slide.
Vary the layouts so the grid doesn't look repetitive.

# Series rules
- The cover kicker (slide 1 kicker) is exactly the series name, so followers learn the series.
- Set the "series" field to the series name.
- The Saturday "Weekend Review" teaches reviewing and journaling: how to review a week, what to write after a
  trade, judging process over outcome, reading patterns in your own record. It's the account's journaling content.
- Exactly one post a week is a clearly hypothetical scenario ("Hypothetical: a trader risks 2% and..."), labelled
  as hypothetical on the slide. Never present it as a real person or a real result.

# Carousel slide 2
Instagram re-shows carousels to people who skipped them, starting from slide 2. Write slide 2 as a second hook
that makes sense on its own: a complete, striking statement or number, not a continuation of the cover.

# Calls to action
Rotate them. Across the week no ctaType is used more than twice. ${followRule(minFollowPosts(ctx.followers))}
Don't end every caption with "save this / share it with the friend who".

# Stand-alone posts
Any post can be skipped or published late, so never refer to another post ("as Monday's maths showed",
"yesterday's post", "earlier this week"). Repeat the key fact instead.

# Founder posts
Written in the founder's own first-person voice ("I"), using ONLY the facts in the founder story above.
Good angles: the spreadsheet that kept evolving; noticing more errors when off-plan than on-plan; journaling
so you don't repeat a mistake; why he wanted to see the possible gain or loss before entering; features the
sheet could never have; journaling closer to each trade; the learning curve and research of building it; building
for everyone's problem, not only his own. Each founder post tells ONE part of the story, so over the weeks the
account tells the whole thing. Never invent scenes, numbers, dates or outcomes. Never claim the founder is
profitable or successful as a trader. The caption is signed "${FOUNDER_SIGN_OFF}" automatically: don't sign it
or name the founder yourself.
Give the week a coherent theme so the posts reinforce each other.
${season ? `\n# Seasonal moment\n${season}\n` : ''}${events ? `\n# Market events this week (risk notes only)\n${events}\n` : ''}${ctx.notes ? `\nSteer from the team: ${ctx.notes}\nA "[brief:<id> slot:<day>]" tag means that one slot's post should answer the question that follows it, inside its series. It never makes a post about another company. Don't repeat the tag anywhere.\n` : ''}
# Performance so far
${performanceSummary(ctx.recentPosts)}

If there is enough data, lean into what has worked and change approach on what hasn't, and reference it in each post's rationale. If it says there isn't enough data yet, don't draw conclusions from it.

# Already posted recently (do not repeat these angles)
${recentTitles}

Produce the week plan.`;
}

// "as Monday's maths showed", "yesterday's post", "earlier this week": breaks if that post was skipped or late.
const CROSS_DAY_REF =
  /\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)['’]s\s+(?:post|maths?|lesson|carousel|checklist|slide|numbers|example)|\byesterday['’]?s?\s+post|\bearlier this week\b|\b(?:last|previous|our last)\s+post\b/i;

// The ask a closing title opens with. "Follow your plan" is advice, not an ask.
const CTA_TITLE = /^\s*(?:(?:save|bookmark|share|send)\s+(?:this|it)\b|follow\s+(?:for|us|@)|comment\b)/i;

export interface PlanCheck {
  /** One post per slot. `held` says why a post must never be published as it is; only that post is held, not the week. */
  posts: Array<{ post: PlannedPost; held: string[] }>;
  /** Style and structure slips worth a retry and a note in the email, but never worth losing a post. */
  warnings: string[];
  /** Slots nothing fills. */
  missing: string[];
}

/** Rules about the week's mix of posts. */
function mixWarnings(posts: PlannedPost[], minFollow: number): string[] {
  const out: string[] = [];
  const ctaCounts = new Map<string, number>();
  for (const p of posts) ctaCounts.set(p.ctaType, (ctaCounts.get(p.ctaType) ?? 0) + 1);
  for (const [cta, n] of ctaCounts) if (n > 2) out.push(`${n} posts use the "${cta}" call to action; use each at most twice`);
  const follows = ctaCounts.get('follow') ?? 0;
  if (follows < minFollow) out.push(`only ${follows} post(s) ask people to follow; use "follow" on at least ${minFollow}`);
  const tags = new Map<string, number>();
  for (const p of posts) for (const t of new Set(p.hashtags.map((x) => x.toLowerCase()))) tags.set(t, (tags.get(t) ?? 0) + 1);
  const repeated = [...tags].filter(([, n]) => n > 2).map(([t, n]) => `#${t} (${n} posts)`);
  if (repeated.length) out.push(`hashtags repeat too much: ${repeated.join(', ')}; use each on at most 2 posts`);
  const scenario = posts.some((p) => p.slides.some((sl) => /\bhypothetical\b/i.test(`${sl.kicker} ${sl.title} ${sl.body}`)));
  if (!scenario) out.push('no post is a hypothetical scenario labelled "Hypothetical" on a slide; include exactly one');
  return out;
}

/**
 * Checks the rules the schema can't express, and repairs what it safely can. Brand, maths, advice and
 * anything that can't be drawn blocks that post; everything else is a warning.
 */
export async function checkPlan(plan: WeekPlan, slots: Slot[], weekStart?: Date): Promise<PlanCheck> {
  const warnings: string[] = [];
  const bySlot = new Map<number, { post: PlannedPost; held: string[] }>();
  for (const post of plan.posts) {
    const held: string[] = [];
    const block = (why: string) => void held.push(why);
    const warn = (why: string) => warnings.push(`slot ${post.slot} ${why}`);
    const slot = slots[post.slot];
    if (!slot || post.slides.length === 0) {
      warnings.push(`dropped "${post.topic}": ${slot ? 'it has no slides' : `unknown slot ${post.slot}`}`);
      continue;
    }
    if (post.slides.length > 10) block(`has ${post.slides.length} slides`);
    else if (slot.format === 'single' && post.slides.length !== 1) warn(`is single but has ${post.slides.length} slides`);
    else if (slot.format === 'carousel' && post.slides.length < 3) warn(`carousel has ${post.slides.length} slides`);
    const closing = post.slides.at(-1);
    const titleAsk = closing?.layout === 'cta' ? CTA_TITLE.exec(closing.title.replace(/\*\*/g, ''))?.[0].toLowerCase() : undefined;
    const asked = titleAsk && (/^(?:share|send)/.test(titleAsk) ? 'share' : /^follow/.test(titleAsk) ? 'follow' : /^comment/.test(titleAsk) ? 'comment' : 'save');
    if (asked && asked !== post.ctaType) warn(`closing title asks to ${asked} but its ctaType is "${post.ctaType}", which is what the button shows`);
    if (closing?.layout === 'screen') warn('ends on an app screen, so its ask is not on the image; end with a cta slide');
    for (const slide of post.slides) {
      if (slide.layout === 'screen' && !slide.screen) block('has a screen slide without a screen id');
      if (slide.layout !== 'screen') slide.screen = '';
    }
    const zenlotPost = post.pillar === 'product' || post.pillar === 'founder';
    const screenSlides = post.slides.filter((sl) => sl.layout === 'screen').length;
    if (!zenlotPost && screenSlides > 0) block('uses app screens but is not the product or founder post');
    if (post.pillar === 'founder' && screenSlides > 1) warn('founder post uses more than 1 screen');
    const sheetSlides = post.slides.filter((sl) => sl.layout === 'sheet').length;
    if (post.pillar !== 'founder' && sheetSlides > 0) block("shows the founder's spreadsheet but is not the founder post");
    if (sheetSlides > 1) warn("shows the founder's spreadsheet more than once");
    if (closing?.layout === 'sheet') warn("ends on the founder's spreadsheet, so its ask is not on the image; end with a cta slide");
    if (!slot.pillars.includes(post.pillar)) {
      const why = `(${slot.series}) must use pillar ${slot.pillars.join(' or ')}, not ${post.pillar}`;
      // A second Zenlot post breaks the one-a-week rule; any other pillar is only off-plan.
      if (zenlotPost) block(why);
      else warn(why);
    }
    // Series name and cover kicker: repaired in place, so followers always see the same label per slot.
    const series = post.pillar === 'product' || post.pillar === 'founder' ? ZENLOT_SERIES[post.pillar] : slot.series;
    post.series = series;
    if (post.slides[0]) post.slides[0].kicker = series;
    const text = `${post.caption}\n${post.slides.map((sl) => [sl.title, sl.body, ...sl.items].join(' ')).join('\n')}`;
    const crossRef = CROSS_DAY_REF.exec(text);
    // Wrong event dates and market views block in qaPost; these are the warnings.
    const fields = postFields(post);
    eventIssues(fields, weekStart).warn.forEach(warn);
    if (weekStart) lateForEvent(fields, weekStart, slot).forEach(warn);
    if (crossRef) warn(`refers to another post ("${crossRef[0]}"); posts must stand alone`);
    if (!post.caption.includes('not financial advice')) {
      post.caption = `${post.caption.trim()}\n\nEducational content, not financial advice.`;
    }
    // Repaired in place: a wording slip must never cost the week its plan.
    if (post.ctaType === 'follow') post.caption = withFollowAsk(post.caption, series);
    if (post.pillar === 'founder') post.caption = withFounderSignOff(post.caption);
    // Swap unsupported maths symbols in place; anything still unrenderable or off-brand goes back to the model.
    // Also checks text fit, recomputes the maths and matches worked examples to app screens.
    try {
      for (const issue of (await qaPost(post, { fix: true, weekStart })).blocking) block(issue);
    } catch (err) {
      // A post that can't even be checked is held; it must not take the rest of the week with it.
      block(`could not be checked: ${err instanceof Error ? err.message : err}`);
    }
    post.hashtags = post.hashtags.map((t) => t.replace(/^#/, '').replace(/\s+/g, '')).slice(0, 5);
    // Two posts for one slot: keep the one that can go out.
    const other = bySlot.get(post.slot);
    const replaces = other !== undefined && other.held.length > 0 && held.length === 0;
    if (other) warnings.push(`slot ${post.slot} is filled twice; dropped "${(replaces ? other.post : post).topic}"`);
    if (!other || replaces) bySlot.set(post.slot, { post, held });
  }
  const posts = [...bySlot.values()].sort((a, b) => a.post.slot - b.post.slot);
  const missing = slots.flatMap((s, i) => (bySlot.has(i) ? [] : [`slot ${i} (${s.day}) not filled`]));
  return { posts, warnings, missing };
}

/** Every problem as one list, for the retry. Held posts count in the mix here: the retry should fix them, not replace them. */
const allProblems = (c: PlanCheck, minFollow: number): string[] => [
  ...c.posts.flatMap(({ post, held }) => held.map((why) => `slot ${post.slot}: ${why}`)),
  ...c.missing,
  ...c.warnings,
  ...mixWarnings(c.posts.map((p) => p.post), minFollow),
];

/** Lower is better: posts that can go out matter far more than style. */
const score = (c: PlanCheck, minFollow: number): number =>
  (c.posts.filter((p) => p.held.length).length + c.missing.length) * 100 + c.warnings.length + mixWarnings(c.posts.map((p) => p.post), minFollow).length;

export interface PlannedWeek {
  theme: string;
  posts: PlanCheck['posts'];
  missing: string[];
  /** Anything else to know before approving the week. */
  warnings: string[];
}

/** Turns a checked plan into a usable week. Throws only if no post could go out. */
export function usableWeek(theme: string, check: PlanCheck, minFollow: number): PlannedWeek {
  const ready = check.posts.filter((p) => !p.held.length).map((p) => p.post);
  if (!ready.length) throw new Error(`Week plan has no post that could be published: ${allProblems(check, minFollow).join('; ')}`);
  // What people will see: only the posts that are going out.
  return { theme, posts: check.posts, missing: check.missing, warnings: [...check.missing, ...check.warnings, ...mixWarnings(ready, minFollow)] };
}

async function planWithClaude(prompt: string): Promise<WeekPlan> {
  const response = await claude.beta.messages.parse({
    model: MODEL,
    max_tokens: 20000,
    thinking: { type: 'adaptive' },
    output_config: { effort: 'high', format: betaZodOutputFormat(WeekPlanSchema) },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    messages: [{ role: 'user', content: prompt }],
  });

  if (response.stop_reason === 'refusal') {
    throw new Error(`Claude declined to plan the week (${response.stop_details?.category ?? 'unknown'})`);
  }
  if (response.stop_reason === 'max_tokens') throw new Error('Week plan hit max_tokens');
  if (!response.parsed_output) throw new Error('Week plan did not parse');
  console.log(`[Strategist] planned by ${response.model} (in ${response.usage.input_tokens} / out ${response.usage.output_tokens} tokens)`);
  return response.parsed_output;
}

/** OpenAI (GPT-6.2 Sol, structured output) first and Grok last, each answer checked against WeekPlanSchema. */
function backupPlanSteps(prompt: string) {
  return schemaSteps(prompt, WeekPlanSchema, { name: 'week_plan', maxTokens: 16000, tier: 'writing' });
}

function plan(prompt: string): Promise<WeekPlan> {
  return runChain('planInstagramWeek', openAIFirst({ name: 'anthropic', run: () => planWithClaude(prompt) }, backupPlanSteps(prompt)));
}

/** The retry sees the plan it's correcting, so it fixes the problems instead of writing five new posts. */
export function retryPrompt(prompt: string, plan: WeekPlan, problems: string[]): string {
  return `${prompt}

# Your previous plan
${JSON.stringify(plan)}

It has these problems:
- ${problems.join('\n- ')}

Return the whole week again. Fix every problem and leave everything else in the plan as it is.`;
}

export async function planWeek(ctx: PlanningContext, ask: (prompt: string) => Promise<WeekPlan> = plan): Promise<PlannedWeek> {
  const prompt = buildPrompt(ctx);
  const minFollow = minFollowPosts(ctx.followers);
  let best = await ask(prompt);
  let check = await checkPlan(best, ctx.slots, ctx.weekStart);

  const problems = allProblems(check, minFollow);
  if (problems.length) {
    console.warn(`[Strategist] plan issues: ${problems.join('; ')} — asking for a corrected plan`);
    try {
      const fixed = await ask(retryPrompt(prompt, best, problems));
      const fixedCheck = await checkPlan(fixed, ctx.slots, ctx.weekStart);
      if (score(fixedCheck, minFollow) <= score(check, minFollow)) [best, check] = [fixed, fixedCheck];
    } catch (err) {
      console.warn(`[Strategist] correction failed, using the first plan: ${err instanceof Error ? err.message : err}`);
    }
    const left = allProblems(check, minFollow);
    if (left.length) console.warn(`[Strategist] still open: ${left.join('; ')}`);
  }
  const week = usableWeek(best.theme, check, minFollow);
  return { ...week, warnings: [...week.warnings, ...(ctx.weekStart ? eventsRunOut(ctx.weekStart) : [])] };
}
