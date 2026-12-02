import { env } from '../config/env';
import { FRED_NOTICE, MARKET_PAIRS, PUBLIC_DOMAIN_TAG, chartedSeries, creditedSeries, isMarketPair, seriesMatches, withMarketCredit, type MarketSeries } from './market-rules';

export { FRED_NOTICE, MARKET_PAIRS, isMarketPair, marketCredit, pairDecimals, seriesCitation, seriesMatches, withMarketCredit, type MarketPair, type MarketSeries } from './market-rules';

// ---------------------------------------------------------------------------
// Real exchange rates for the Reels' market charts: the Federal Reserve's H.10 daily rates, read through the
// FRED API (fred.stlouisfed.org) with the owner's own key. Per FRED's terms: only series tagged "Public Domain:
// Citation Requested" are used (checked through the API each time), the rates are never stored (they're fetched
// each run and kept in memory; calendarJson drops them), requests stay under 2 a second, and every Reel that draws
// one cites the series and FRED with the day it was fetched, plus FRED's "not endorsed" notice (marketCredit).
//
// One rate a day (the New York noon buying rate), so these are lines, not candles, and FRED is about a week
// behind. The script picks the pair and a past period; the code fetches the rates before the Reel is checked,
// fingerprinted or drawn, so a run's take, preview and fingerprint all use the same numbers.
// No data lookup is ever a forecast: the chart shows only what already happened.
// ---------------------------------------------------------------------------

const API = 'https://api.stlouisfed.org/fred/series';
const TIMEOUT_MS = 30_000;

/** A FRED observations answer as dates and rates. Days with no rate ("." in FRED) are left out. */
export function parseObservations(body: unknown): { dates: string[]; values: number[] } {
  const obs = (body as { observations?: Array<{ date?: unknown; value?: unknown }> })?.observations;
  if (!Array.isArray(obs)) throw new Error('FRED answered without observations');
  const dates: string[] = [];
  const values: number[] = [];
  for (const o of obs) {
    const v = typeof o.value === 'string' ? Number(o.value) : NaN;
    if (typeof o.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.date) || o.value === '.' || !Number.isFinite(v) || v <= 0) continue;
    dates.push(o.date);
    values.push(v);
  }
  return { dates, values };
}

/** Waits between tries: a busy or briefly unreachable FRED is asked again before a chart is given up. */
const RETRY_WAITS_MS = [0, 2_000, 8_000];
/** At least this long between requests: FRED throttles above 2 a second. */
const REQUEST_GAP_MS = 600;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let lastRequest = 0;

type FredOpts = { waits?: number[]; gap?: number };

/**
 * One FRED API answer, paced under FRED's limit. A network error, 429 or 5xx is tried again; any other refusal (a
 * bad key or series) isn't, since asking again wouldn't change it. Never the URL in an error: it carries the key.
 */
async function fred(path: string, params: Record<string, string>, key: string, fetchFn: typeof fetch, opts: FredOpts): Promise<unknown> {
  const url = `${API}${path}?${new URLSearchParams({ ...params, file_type: 'json', api_key: key })}`;
  let last: Error = new Error('FRED was not asked');
  for (const wait of opts.waits ?? RETRY_WAITS_MS) {
    const gap = Math.max(wait, lastRequest + (opts.gap ?? REQUEST_GAP_MS) - Date.now());
    if (gap > 0) await sleep(gap);
    lastRequest = Date.now();
    let res: Response;
    try {
      res = await fetchFn(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (err) {
      last = new Error(`FRED unreachable: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    const body = await res.json().catch(() => null);
    if (res.ok) return body;
    last = new Error(`FRED failed (${res.status}): ${String((body as { error_message?: unknown })?.error_message ?? '').slice(0, 200)}`);
    if (res.status !== 429 && res.status < 500) break;
  }
  throw last;
}

/** A series' copyright tag on FRED (its "cc" group), lower case, e.g. "public domain: citation requested". */
export function copyrightTag(body: unknown): string | undefined {
  const tags = (body as { tags?: Array<{ name?: unknown; group_id?: unknown }> })?.tags;
  const cc = Array.isArray(tags) ? tags.find((t) => t.group_id === 'cc' && typeof t.name === 'string') : undefined;
  return cc ? String(cc.name).toLowerCase() : undefined;
}

/**
 * Fetches one series' daily rates between two days (inclusive), after checking FRED still tags it "Public Domain:
 * Citation Requested" (tags can change, and any other series needs its source's permission). `accessed` is today.
 */
export async function fetchSeries(
  series: string,
  from: string,
  to: string,
  key: string,
  fetchFn: typeof fetch = fetch,
  opts: FredOpts & { today?: Date } = {},
): Promise<MarketSeries> {
  const tag = copyrightTag(await fred('/tags', { series_id: series }, key, fetchFn, opts));
  if (tag !== PUBLIC_DOMAIN_TAG) {
    throw new Error(`FRED tags ${series} "${tag ?? 'with no copyright tag'}", not "Public Domain: Citation Requested", so it can't be used without its source's permission`);
  }
  const body = await fred('/observations', { series_id: series, observation_start: from, observation_end: to }, key, fetchFn, opts);
  return { series, from, to, ...parseObservations(body), accessed: (opts.today ?? new Date()).toISOString().slice(0, 10) };
}

type Scenes = Array<{ chart?: { kind?: string; pair?: string; from?: string; to?: string; data?: MarketSeries } }>;

/** Fetches the rates every market chart is missing; how many it fetched, and what it couldn't. */
type FetchOpts = { key?: string; fetchFn?: typeof fetch; waits?: number[]; gap?: number; today?: Date };

async function fetchMissing(scenes: Scenes, opts: FetchOpts): Promise<{ problems: string[]; fetched: number }> {
  const problems: string[] = [];
  let fetched = 0;
  const key = opts.key ?? env.FRED_API_KEY;
  for (const [i, scene] of scenes.entries()) {
    const c = scene.chart;
    if (c?.kind !== 'market') continue;
    const { pair = '', from = '', to = '' } = c;
    if (seriesMatches(c.data, pair, from, to)) continue;
    delete c.data;
    if (!isMarketPair(pair)) continue; // chartInputIssues names the bad pair
    if (!key) {
      problems.push(`Reel scene ${i + 1}'s market chart has no data: there's no FRED_API_KEY, so use another chart kind`);
      continue;
    }
    try {
      c.data = await fetchSeries(MARKET_PAIRS[pair], from, to, key, opts.fetchFn, opts);
      fetched++;
    } catch (err) {
      problems.push(`Reel scene ${i + 1}'s market chart has no data: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  // FRED asks for its notice "prominently on your application": the tool says it whenever it uses FRED.
  if (fetched) console.log(`  📈 Market rates from FRED. ${FRED_NOTICE}`);
  return { problems, fetched };
}

/**
 * Fetches the rates for every market chart in the Reel that doesn't have them yet, onto the chart in memory.
 * Returns what couldn't be fetched (the chart is then left without data, and reelIssues holds the Reel).
 */
export async function attachMarketData(scenes: Scenes, opts: FetchOpts = {}): Promise<string[]> {
  return (await fetchMissing(scenes, opts)).problems;
}

/**
 * For a post checked again after planning (the preview of a change, the publisher): a hand-edited market chart
 * gets the rates for its new pair or period, before it's fingerprinted and checked, and the caption's credit is
 * written again if the series it cites are no longer the ones drawn. It's left alone while they are, so a Reel
 * fetched on a later day keeps the caption that was previewed. `credited` means the caption changed and the
 * calendar should be saved (the rates themselves never are).
 */
export async function refreshMarketData(
  post: { reel?: { scenes: Scenes }; caption?: string },
  opts: FetchOpts = {},
): Promise<{ problems: string[]; fetched: number; credited: boolean }> {
  if (!post.reel) return { problems: [], fetched: 0, credited: false };
  const got = await fetchMissing(post.reel.scenes, opts);
  const drawn = chartedSeries(post.reel.scenes);
  let credited = false;
  if (typeof post.caption === 'string' && drawn.join() !== creditedSeries(post.caption).join()) {
    const today = (opts.today ?? new Date()).toISOString().slice(0, 10);
    const accessed = (series: string) => post.reel!.scenes.find((s) => s.chart?.data?.series === series)?.chart?.data?.accessed ?? today;
    post.caption = withMarketCredit(post.caption, drawn.map((series) => ({ series, accessed: accessed(series) })));
    credited = true;
  }
  return { ...got, credited };
}
