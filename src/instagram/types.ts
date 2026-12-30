import * as z from 'zod/v4';
import type { MarketSeries } from './market-rules';
import { SCREEN_IDS } from './screens';
import { TOPIC_IDS, type TopicId } from './taxonomy';

// ---------------------------------------------------------------------------
// Content model for Instagram posts.
//
// The same schema is used for:
//   1. Claude's structured output when planning a week (llm.service.ts)
//   2. The calendar JSON committed to the repo (calendar.ts) — humans edit it
//   3. The renderer that turns slides into JPEGs (renderer.ts)
//
// Optional text fields are modelled as strings that may be empty rather than
// optional properties: it keeps the structured-output schema flat and makes
// the calendar file predictable to hand-edit.
// ---------------------------------------------------------------------------

export const SLIDE_LAYOUTS = [
  'cover', // carousel first slide: kicker + big title + subtitle (body)
  'point', // numbered teaching point: title + body
  'stat', // big number (stat) + title as label + body as context
  'list', // title + items[] as a checklist
  'mythfact', // title = the myth, body = the fact
  'quote', // title = the quote / one-liner, body = attribution or framing
  'question', // engagement prompt: title = question, items = answer options
  'cta', // closing slide: title + body (save / share / follow prompt)
  'screen', // real app screenshot in a phone frame: kicker + title above, screen = which screenshot
  'sheet', // founder post only: the founder's original Excel journal, kicker + title + body above it
] as const;

export const PILLARS = [
  'risk-math', // position sizing, R:R, drawdown maths, expectancy
  'psychology', // revenge trading, FOMO, discipline, tilt
  'process', // routines, checklists, rules
  'journaling', // reviewing trades, journal prompts, verdicts, judging process over outcome
  'myth-busting', // common bad advice corrected
  'community', // questions, polls, relatable moments
  'product', // Zenlot features, framed as a solution to a real problem
  'founder', // the founder's own story (spreadsheet → app), first person, real facts only
] as const;

// Tags for reading results later: which opening and which call to action a post used.
export const HOOK_TYPES = [
  'stat', // a surprising number up front
  'myth', // a common belief, then the correction
  'question', // asks the reader something
  'mistake', // names a costly habit
  'story', // founder or scenario narrative
  'how-to', // promises a method or formula
  'checklist', // promises a list to keep
  'contrarian', // challenges popular advice
] as const;

export const CTA_TYPES = ['save', 'share', 'comment', 'follow', 'link'] as const;

export const SlideSchema = z.object({
  layout: z.enum(SLIDE_LAYOUTS),
  kicker: z.string().describe('Small label above the title, e.g. "RISK MATH" or "Step 2". Empty string if none.'),
  title: z.string().describe('Main text. Keep it under ~12 words; it is rendered very large.'),
  body: z.string().describe('Supporting text, under ~40 words. Empty string if none.'),
  stat: z.string().describe('Only for layout "stat": the headline number, e.g. "-50%" or "1.5R". Empty string otherwise.'),
  items: z.array(z.string()).describe('Only for "list" (3-6 short items) and "question" (2-4 options). Empty array otherwise.'),
  screen: z.enum([...SCREEN_IDS, '']).describe('Only for layout "screen": which app screenshot to show. Empty string otherwise.'),
});

export const PlannedPostSchema = z.object({
  slot: z.number().int().describe('Index of the posting slot this post fills (0-based, from the slots provided).'),
  pillar: z.enum(PILLARS),
  topic: z.string().describe('One-line internal description of the post.'),
  topicId: z.enum(TOPIC_IDS).describe('The closest topic from the topic list.'),
  slides: z.array(SlideSchema).describe('1 slide for a single image; 3-8 slides for a carousel.'),
  caption: z.string().describe('Full Instagram caption. First line is the hook. Plain text, line breaks allowed, no hashtags here.'),
  hashtags: z.array(z.string()).describe('3-5 targeted hashtags without the # symbol.'),
  altText: z.string().describe('Accessible description of the first image for screen readers, under 300 characters.'),
  hookType: z.enum(HOOK_TYPES).describe('Which kind of opening the cover and caption line 1 use.'),
  ctaType: z.enum(CTA_TYPES).describe('The main call to action at the end of the post (cta slide and caption).'),
  series: z.string().describe('Name of the recurring series this post belongs to, e.g. "Survival Maths". Empty string if none.'),
  rationale: z.string().describe('Why this post should perform, referencing past performance data when available.'),
});

export const WeekPlanSchema = z.object({
  theme: z.string().describe('The unifying theme for the week.'),
  posts: z.array(PlannedPostSchema),
});

// ---------------------------------------------------------------------------
// Reels. One carousel a week is also posted as a Reel: its slides, laid out for
// 9:16, with a spoken script (AI voice) and captions burned in. The script is
// written by a separate call (reel-script.ts), so a Reel can fail without
// costing the week its plan.
// ---------------------------------------------------------------------------

export const ReelCardSchema = z.object({
  label: z.string().describe('What the figure is, under 6 words, e.g. "10 losses at 1% risk".'),
  value: z.string().describe('The figure itself, copied from the slide, e.g. "-9.6%".'),
});

export const REEL_CHART_KINDS = ['none', 'streak', 'recovery', 'compare', 'expectancy', 'market'] as const;
export const MARKET_TRENDS = ['none', 'up', 'down', 'range'] as const;

/**
 * An animated chart under a scene's slide. The script names the chart and its inputs, and the code works out every
 * point, so what's drawn is exact. Each figure it shows (inputs and results) must be on the slides.
 */
export const ReelChartSchema = z.object({
  kind: z.enum(REEL_CHART_KINDS).describe(
    '"none" for most scenes. "streak": the balance after a run of losses, one line per risk level. "recovery": each loss beside ' +
      'the gain needed to get back. "compare": 2-4 figures from the slide as bars. "expectancy": a run of trades at a win rate ' +
      'and reward:risk, ending on the expectancy per trade. "market": real daily exchange rates for one pair over a past ' +
      'period (Federal Reserve data), drawn by the code, only for a lesson about how a pair moved (never for slippage, ' +
      'spreads, fills, sizing or psychology).',
  ),
  risks: z.array(z.number()).describe('streak: risk % per trade, one per line (1-2), e.g. [1, 5]. expectancy: [risk %]. [] otherwise.'),
  trades: z.number().int().describe('streak: losses in a row, e.g. 10. expectancy: number of trades, e.g. 20. 0 otherwise.'),
  losses: z.array(z.number()).describe('recovery: the losses in %, 1-3 of them, e.g. [10, 30, 50]. [] otherwise.'),
  bars: z.array(ReelCardSchema).describe('compare: 2-4 bars, label under 6 words and value copied from the slide. [] otherwise.'),
  winRate: z.number().describe('expectancy: win rate in %, e.g. 40. 0 otherwise.'),
  reward: z.number().describe('expectancy: reward:risk of a win in R, e.g. 2. 0 otherwise.'),
  pair: z.string().describe('market: the pair, e.g. "EUR/USD". "" otherwise.'),
  from: z.string().describe('market: the first day, YYYY-MM-DD. "" otherwise.'),
  to: z.string().describe('market: the last day, YYYY-MM-DD. "" otherwise.'),
  trend: z.enum(MARKET_TRENDS).describe('market: what the voice says the pair did over the period: "up", "down" or "range" (went nowhere). "none" otherwise.'),
});

export const ReelSceneSchema = z.object({
  slide: z.number().int().describe('Which carousel slide this scene shows (0-based index).'),
  say: z.string().describe('What the voice says over this scene: 6-30 words, spoken English, numbers as digits.'),
  cards: z.array(ReelCardSchema).describe('Up to 2 figure cards shown under the slide, for slides that compare numbers. Empty array if none.'),
  chart: ReelChartSchema.describe('An animated chart under the slide, instead of cards. kind "none" for most scenes.'),
});

export const ReelArtSchema = z.object({
  hook: z.string().describe(
    'The hook scene\'s background: one sentence describing a real-looking, cinematic place or moment that carries the hook\'s ' +
      'feeling (e.g. "a trader\'s empty desk at 3am, one lamp on, rain on the window"). No text, numbers, charts, screens, logos, ' +
      'brands or real people.',
  ),
  rest: z.string().describe(
    'One calm background shared by every other scene: a quieter, simpler place in the same world (e.g. "a city skyline at dawn ' +
      'through a misted window"). Same rules: no text, numbers, charts, screens, logos, brands or real people.',
  ),
});

export const ReelScriptSchema = z.object({
  scenes: z.array(ReelSceneSchema).describe('4-8 scenes, in slide order, starting on slide 0.'),
  art: ReelArtSchema.describe('Two generated photo backgrounds: one for the hook, one shared by the other scenes.'),
  caption: z.string().describe('The Reel caption: a new hook line, 40-120 words, ends with the not-financial-advice line. No hashtags.'),
  hashtags: z.array(z.string()).describe('3-5 targeted hashtags without the # symbol.'),
});

/**
 * A chart as stored. `data` is a market chart's rates, in memory for one run only (never saved, per FRED's terms). `vintage` is the day
 * whose published rates it draws (YYYY-MM-DD, set by the code when they're first fetched, and saved), so every run
 * fetches the same figures from ALFRED even if FRED revises them later.
 */
export type ReelChart = z.infer<typeof ReelChartSchema> & { data?: MarketSeries; vintage?: string };
/** A scene as stored: the chart is left out when there's none (so older Reels keep their fingerprints). */
export type ReelScene = Omit<z.infer<typeof ReelSceneSchema>, 'chart'> & { chart?: ReelChart };
/** A script as written: the model always sends a chart (kind "none" for most scenes) and art; one written by hand may leave them out. */
export type ReelScript = Omit<z.infer<typeof ReelScriptSchema>, 'scenes' | 'art'> & { scenes: ReelScene[]; art?: z.infer<typeof ReelArtSchema> };

/**
 * A generated background (Nano Banana). Like the voice, it isn't reproducible: the prompt is part of the Reel's
 * fingerprint, and the image made from it is kept and reused for every take until the prompt changes.
 */
export interface ReelImage {
  /** What the script asked for (the style rules are added when it's made). */
  prompt: string;
  /** Public URL (R2), on live runs. */
  url?: string;
  /** Where the run saved it (out/...). */
  file?: string;
  /** The prompt the kept image was made from: if someone edits `prompt`, the image no longer matches and is made again. */
  madeFrom?: string;
  /** Why there's no image, when making it failed (the Reel then uses the plain brand background). */
  note?: string;
}

// ---------------------------------------------------------------------------
// Discovery Reels. Made for people who don't follow the account yet, and
// published as Instagram trial Reels (shown to non-followers first, and shared
// with followers only if they perform) once the account may post them, and as
// normal Reels until then (discovery.ts). Unlike the weekly Reel,
// there's no carousel behind one: the model writes its slides and script together.
// ---------------------------------------------------------------------------

/** Pillars a discovery Reel may use: teaching, never the app or the founder. */
export const DISCOVERY_PILLARS = ['risk-math', 'psychology', 'process', 'journaling', 'myth-busting'] as const;

export const DiscoveryReelSchema = z.object({
  pillar: z.enum(DISCOVERY_PILLARS),
  topic: z.string().describe('One-line internal description of the Reel.'),
  topicId: z.enum(TOPIC_IDS).describe('The closest topic from the topic list.'),
  hookType: z.enum(HOOK_TYPES).describe('Which kind of opening the first slide and first line use.'),
  slides: z.array(SlideSchema).describe('4-7 slides: cover first, cta last. Layouts cover, point, stat, list, mythfact, quote or cta only.'),
  scenes: z.array(ReelSceneSchema).describe('4-8 scenes, in slide order, starting on slide 0.'),
  art: ReelArtSchema.describe('Two generated photo backgrounds: one for the hook, one shared by the other scenes.'),
  caption: z.string().describe('The Reel caption: hook line, 40-120 words, a follow ask, ends with the not-financial-advice line. No hashtags.'),
  hashtags: z.array(z.string()).describe('3-5 targeted hashtags without the # symbol.'),
  altText: z.string().describe('What the cover shows, for screen readers, under 300 characters.'),
  rationale: z.string().describe('Why this should stop a stranger scrolling, in one or two sentences.'),
});

/** As written by the model; one written by hand (or before charts and backgrounds) may leave charts and art out. */
export type DiscoveryReel = Omit<z.infer<typeof DiscoveryReelSchema>, 'scenes' | 'art'> & { scenes: ReelScene[]; art?: z.infer<typeof ReelArtSchema> };

/**
 * How a trial Reel reaches followers. SS_PERFORMANCE: Instagram shares it with them by itself if it performs well
 * with non-followers. MANUAL: only when someone shares it in the Instagram app.
 */
export const TRIAL_GRADUATION = ['SS_PERFORMANCE', 'MANUAL'] as const;
export type TrialGraduation = (typeof TRIAL_GRADUATION)[number];


/** The rendered video: what was previewed is what publishes, so the take is kept, never re-recorded. */
export interface ReelVideo {
  /** reelFingerprint() of the post when this video was made. A different fingerprint means it's out of date. */
  fingerprint: string;
  /** Public URL (R2). Missing on dry runs, where the video only exists as a local file. */
  url?: string;
  coverUrl?: string;
  /** Where the run saved it (out/...), for the dry-run artifact. */
  file?: string;
  seconds: number;
  renderedAt: string;
}

export interface ReelPlan {
  /** Id of the carousel this Reel was made from. A discovery Reel has none: its own id. Also seeds the music choice. */
  from: string;
  scenes: ReelScene[];
  /** Generated backgrounds: one for the hook, one shared by the other scenes. Left out on Reels made before them. */
  art?: { hook: ReelImage; rest: ReelImage };
  video?: ReelVideo;
}

export type Slide = z.infer<typeof SlideSchema>;
export type PlannedPost = z.infer<typeof PlannedPostSchema>;
export type WeekPlan = z.infer<typeof WeekPlanSchema>;
export type Pillar = (typeof PILLARS)[number];

// ---------------------------------------------------------------------------
// Calendar (persisted) types
// ---------------------------------------------------------------------------

export type PostStatus =
  | 'scheduled' // waiting for its time
  | 'skipped' // never publish: a human vetoed it, or the planner held it (see held)
  | 'published'
  | 'failed' // publish attempted and errored; will retry until overdue
  | 'missed'; // never published and now too old to be relevant

export type SnapshotAge = '48h' | '7d';

export interface PostInsights {
  fetchedAt: string;
  reach?: number;
  saved?: number;
  shares?: number;
  likes?: number;
  comments?: number;
  views?: number;
  follows?: number; // accounts that followed from this post
  profileVisits?: number; // profile visits from this post
  linkTaps?: number; // taps on the link in bio after viewing this post
  /** Set when linkTaps was carried from an earlier read (its fetchedAt): taps only grow, so the count is a minimum. */
  linkTapsFrom?: string;
  /** All profile actions from this post; kept when Meta doesn't split them by type, so link taps stay unknown. */
  profileActions?: number;
  /** Reels only: average and total time people watched, in milliseconds. */
  avgWatchMs?: number;
  totalWatchMs?: number;
}

export interface CalendarPost extends Omit<PlannedPost, 'slot' | 'topicId'> {
  /** From taxonomy.ts. Weeks planned before 2026-W49 don't have it. */
  topicId?: TopicId;
  /** Opaque id of the reader-question brief this post answers, if any (brief.ts). */
  briefId?: string;
  id: string; // e.g. "2026-W48-mon"
  /** Set on Reels (made from a carousel, see reel-script.ts). Feed posts have neither field. */
  format?: 'reel';
  reel?: ReelPlan;
  /** Discovery Reels only (made for non-followers). */
  discovery?: {
    /** Set: published as an Instagram trial Reel (non-followers first). Absent: published as a normal Reel. */
    graduation?: TrialGraduation;
    /** The idea from content/instagram/discovery-ideas.json it was made from; absent when the model chose the topic. */
    ideaId?: string;
  };
  scheduledAt: string; // ISO timestamp (UTC)
  status: PostStatus;
  /** Why the planner held this post back (status "skipped"). Fix it, then set the status to "scheduled". */
  held?: string[];
  attempts?: number;
  lastError?: string;
  /** Fingerprint of the content as last previewed by email (see approval.ts). */
  previewHash?: string;
  /** Fingerprint of the rendered slides as last previewed (see renderer.ts renderHash). */
  previewRenderHash?: string;
  previewedAt?: string;
  /** Why the post was missed, while the email saying so still has to be sent. */
  missedNotice?: string;
  published?: {
    mediaId: string;
    permalink?: string;
    publishedAt: string;
    imageUrls: string[];
    /** Reels: the video Instagram was given (imageUrls then holds the cover). */
    videoUrl?: string;
    /** Discovery Reels: published as a trial Reel, with this graduation. Absent on a planned trial: recovered after a crash, mode unknown. */
    trial?: TrialGraduation;
    /** The Story that points at this post (see STORY_RESHARE_PILLARS in the publisher), if one went out. */
    storyMediaId?: string;
  };
  insights?: PostInsights; // latest numbers (age varies; for display only)
  /**
   * Numbers frozen at fixed ages after publishing, so posts can be compared
   * fairly (see insights.ts). Only taken inside a window after each age; a
   * post whose window was missed has no snapshot rather than a late one.
   */
  insightSnapshots?: Partial<Record<SnapshotAge, PostInsights>>;
}

export interface WeekCalendar {
  week: string; // ISO week, e.g. "2026-W48"
  theme: string;
  generatedAt: string;
  posts: CalendarPost[];
}
