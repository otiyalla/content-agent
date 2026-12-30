import fs from 'fs';
import path from 'path';
import type { CalendarPost, Pillar, WeekCalendar } from './types';

// ---------------------------------------------------------------------------
// Weekly content calendar, stored as one JSON file per ISO week in
// content/instagram/calendar/. The GitHub Action commits these files, so the
// calendar doubles as an editable, version-controlled review queue:
//   - set "status": "skipped" to veto a post
//   - edit slide text / caption freely — images are re-rendered at publish time
// ---------------------------------------------------------------------------

export const CALENDAR_DIR = path.join(process.cwd(), 'content', 'instagram', 'calendar');

export interface Slot {
  day: 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';
  hourUtc: number;
  format: 'carousel' | 'single';
  /** Recurring series name. It's the cover kicker, so followers recognise the slot at a glance. */
  series: string;
  /** Pillars this slot may use. */
  pillars: Pillar[];
  /** What the slot is for, for the planner. */
  brief: string;
}

// 5 posts/week, all at 13:00 UTC (London afternoon / New York pre-open, when forex traders are active).
// Each slot is a named series. The one Zenlot post a week goes mid-week on Wednesday, when traders are
// active and can act on the link, alternating between product and founder.
export const ZENLOT_SERIES = { product: 'Inside Zenlot', founder: 'From the Founder' } as const;

export const WEEKLY_SLOTS: Slot[] = [
  { day: 'mon', hourUtc: 13, format: 'carousel', series: 'Survival Maths', pillars: ['risk-math'], brief: 'Risk maths with worked numbers: sizing, drawdowns, expectancy, R:R.' },
  { day: 'tue', hourUtc: 13, format: 'single', series: 'Pre-Trade Check', pillars: ['process', 'myth-busting'], brief: 'One saveable rule, checklist or myth to check before entering a trade.' },
  { day: 'wed', hourUtc: 13, format: 'carousel', series: 'Inside Zenlot', pillars: ['product', 'founder'], brief: 'The week\'s only Zenlot post. Product ("Inside Zenlot") or founder ("From the Founder"), alternating weekly. Lead with the problem.' },
  { day: 'thu', hourUtc: 13, format: 'single', series: "Trader's Mind", pillars: ['psychology', 'community'], brief: 'Trading psychology: tilt, revenge trading, FOMO, discipline. A good home for a hypothetical scenario.' },
  { day: 'sat', hourUtc: 13, format: 'carousel', series: 'Weekend Review', pillars: ['journaling'], brief: 'Markets are closed: how to review the week, journal a trade, read your own record, judge process over outcome.' },
];

// The week's Reel: a carousel from earlier in the week, retold as a 9:16 video (reel-script.ts). Friday has no feed post.
export const REEL_SLOT: Pick<Slot, 'day' | 'hourUtc'> = { day: 'fri', hourUtc: 13 };

// Discovery Reels: made for people who don't follow the account yet, published as Instagram trial Reels
// once the account may post them and as normal Reels until then
// (discovery.ts). One a week per entry here. To post more, add a day: each entry is one more discovery Reel
// a week. Use days with no other post, so each one gets its own day.
export const DISCOVERY_SLOTS: Array<Pick<Slot, 'day' | 'hourUtc'>> = [{ day: 'sun', hourUtc: 13 }];

const DAY_OFFSET: Record<Slot['day'], number> = { mon: 0, tue: 1, wed: 2, thu: 3, fri: 4, sat: 5, sun: 6 };

// ---------------------------------------------------------------------------
// ISO week helpers (UTC)
// ---------------------------------------------------------------------------

/** Monday 00:00 UTC of the ISO week containing `date`. */
export function mondayOf(date: Date): Date {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dow = (d.getUTCDay() + 6) % 7; // Mon=0
  d.setUTCDate(d.getUTCDate() - dow);
  return d;
}

export function isoWeekId(date: Date): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dow = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - dow + 3); // Thursday of this week decides the year
  const year = d.getUTCFullYear();
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const week = 1 + Math.round(((d.getTime() - jan4.getTime()) / 86400000 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

/** The week that starts on the next Monday after `now` (what Sunday planning targets). */
export function nextWeekMonday(now: Date = new Date()): Date {
  const monday = mondayOf(now);
  monday.setUTCDate(monday.getUTCDate() + 7);
  return monday;
}

/**
 * Which week a planning run is for. The run is due on Sunday, for the week that starts the next day, but
 * schedulers run late: one that slips past midnight UTC still means the week that has just begun.
 * On Monday that week is returned even if it's already planned, so a late duplicate finds it and stops
 * instead of planning a week too far ahead. Forcing a re-plan never targets a week that's under way.
 */
export function weekToPlan(now: Date = new Date(), force = false): Date {
  return now.getUTCDay() === 1 && !force ? mondayOf(now) : nextWeekMonday(now);
}

export function slotTime(weekMonday: Date, slot: Pick<Slot, 'day' | 'hourUtc'>): Date {
  const d = new Date(weekMonday);
  d.setUTCDate(d.getUTCDate() + DAY_OFFSET[slot.day]);
  d.setUTCHours(slot.hourUtc, 0, 0, 0);
  return d;
}

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

function fileFor(week: string): string {
  return path.join(CALENDAR_DIR, `${week}.json`);
}

export function loadCalendar(week: string): WeekCalendar | null {
  const file = fileFor(week);
  if (!fs.existsSync(file)) return null;
  const cal = JSON.parse(fs.readFileSync(file, 'utf8')) as WeekCalendar;
  if (!Array.isArray(cal?.posts)) throw new Error(`${week}.json has no list of posts`);
  // A hand edit can leave a null or stray text in the list. It must not stop the real posts.
  const posts = cal.posts.filter((p: unknown) => typeof p === 'object' && p !== null);
  if (posts.length < cal.posts.length) console.error(`❌ ${week}.json has ${cal.posts.length - posts.length} entry that isn't a post; ignored`);
  return { ...cal, posts };
}

export function saveCalendar(cal: WeekCalendar): string {
  fs.mkdirSync(CALENDAR_DIR, { recursive: true });
  const file = fileFor(cal.week);
  fs.writeFileSync(file, calendarJson(cal));
  return file;
}

/**
 * The calendar as saved. A market chart's rates are left out: FRED's terms don't allow storing them, so they're
 * kept only in memory and fetched again each run (market-data.ts).
 */
export function calendarJson(cal: WeekCalendar): string {
  return JSON.stringify(
    cal,
    function (this: { kind?: unknown }, key: string, value: unknown) {
      return key === 'data' && this?.kind === 'market' ? undefined : value;
    },
    2,
  ) + '\n';
}

/** All saved weeks, oldest first. */
export function listWeeks(): string[] {
  if (!fs.existsSync(CALENDAR_DIR)) return [];
  return fs
    .readdirSync(CALENDAR_DIR)
    .filter((f) => /^\d{4}-W\d{2}\.json$/.test(f))
    .map((f) => f.replace('.json', ''))
    .sort();
}

/** Instagram media IDs that the calendar's other posts already account for. */
export function publishedMediaIds(exceptPostId: string): Set<string> {
  return new Set(listWeeks().flatMap((w) => (loadCalendar(w)?.posts ?? []).flatMap((p) => (p.published && p.id !== exceptPostId ? [p.published.mediaId] : []))));
}

/** Posts from the most recent `n` weeks — used for de-duplication and performance feedback. */
export function recentPosts(n: number): CalendarPost[] {
  return listWeeks()
    .slice(-n)
    .flatMap((w) => loadCalendar(w)?.posts ?? []);
}
