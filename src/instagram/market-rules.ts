// The market charts' rules: which pairs, how they're written, the credit they carry. No imports, so QA can load
// them without the app's config (fetching the rates is market-data.ts).
//
// The rules this follows for FRED data: only "Public Domain: Citation Requested" series, through the owner's own
// FRED API key; the rates are never stored (they're fetched each run and kept only in memory, with the chart's
// vintage date saved); every Reel cites the source and FRED with the data's date, and says it uses FRED but isn't
// endorsed or certified by the Federal Reserve Bank of St. Louis. At most 2 requests a second.

/** The pairs a chart can show, as traders write them, with their H.10 series (all quoted the market's way round). */
export const MARKET_PAIRS = {
  'EUR/USD': 'DEXUSEU',
  'GBP/USD': 'DEXUSUK',
  'AUD/USD': 'DEXUSAL',
  'NZD/USD': 'DEXUSNZ',
  'USD/JPY': 'DEXJPUS',
  'USD/CAD': 'DEXCAUS',
  'USD/CHF': 'DEXSZUS',
} as const;
export type MarketPair = keyof typeof MARKET_PAIRS;
export const isMarketPair = (p: string): p is MarketPair => Object.prototype.hasOwnProperty.call(MARKET_PAIRS, p);

/** Decimals the rate is written to: yen pairs to 2, the rest to 4 (as H.10 publishes them). */
export const pairDecimals = (pair: string) => (pair.endsWith('JPY') ? 2 : 4);

/** The first day H.10 has the euro, and so the earliest a chart may start. */
export const MARKET_FIRST_DAY = '1999-01-04';

/** Each series' title on FRED, for its citation. All are tagged "Public Domain: Citation Requested" (checked as fetched). */
export const SERIES_TITLES: Record<string, string> = {
  DEXUSEU: 'U.S. Dollars to Euro Spot Exchange Rate',
  DEXUSUK: 'U.S. Dollars to U.K. Pound Sterling Spot Exchange Rate',
  DEXUSAL: 'U.S. Dollars to Australian Dollar Spot Exchange Rate',
  DEXUSNZ: 'U.S. Dollars to New Zealand Dollar Spot Exchange Rate',
  DEXJPUS: 'Japanese Yen to U.S. Dollar Spot Exchange Rate',
  DEXCAUS: 'Canadian Dollars to U.S. Dollar Spot Exchange Rate',
  DEXSZUS: 'Swiss Francs to U.S. Dollar Spot Exchange Rate',
};

/** The only copyright tag FRED lets this use have (its "cc" tag group). */
export const PUBLIC_DOMAIN_TAG = 'public domain: citation requested';

/** FRED's required notice, in the caption and wherever the tool fetches. */
export const FRED_NOTICE = 'This product uses the FRED® API but is not endorsed or certified by the Federal Reserve Bank of St. Louis.';

/** Where a caption's data credit starts, so it can be written again (one credit, with the latest access date). */
export const CREDIT_START = 'Data: ';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** "2026-11-30" → "November 30, 2026", as FRED's citations write the date accessed. */
const accessedOn = (iso: string) => `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}, ${iso.slice(0, 4)}`;

/**
 * A series' citation as FRED gives it under each graph: the source, the series and its id, FRED, the series' page,
 * and the date the data was accessed (data can be revised, so the date says which figures these were).
 */
export function seriesCitation(series: string, accessed: string): string {
  return `Board of Governors of the Federal Reserve System (US), ${SERIES_TITLES[series] ?? series} [${series}], retrieved from FRED, ` +
    `Federal Reserve Bank of St. Louis; https://fred.stlouisfed.org/series/${series}, ${accessedOn(accessed)}.`;
}

/** The credit a caption ends on: each series' citation, then FRED's notice. Empty with no series. */
export function marketCredit(series: Array<{ series: string; accessed: string }>): string {
  const seen = new Set<string>();
  const cites = series.filter((s) => !seen.has(s.series) && seen.add(s.series)).map((s) => seriesCitation(s.series, s.accessed));
  return cites.length ? `${CREDIT_START}${cites.join(' ')}\n${FRED_NOTICE}` : '';
}

/** A caption with its data credit written fresh (any earlier one dropped), or none when the Reel draws no rates. */
export function withMarketCredit(caption: string, series: Array<{ series: string; accessed: string }>): string {
  const at = caption.lastIndexOf(`\n\n${CREDIT_START}`);
  const base = (at >= 0 ? caption.slice(0, at) : caption).trimEnd();
  const credit = marketCredit(series);
  return credit ? `${base}\n\n${credit}` : base;
}

/** The rates a market chart draws: fetched each run and kept in memory only (never saved: FRED's terms). */
export interface MarketSeries {
  /** The FRED series, e.g. "DEXUSEU". */
  series: string;
  /** The period asked for (YYYY-MM-DD), so an edited chart is known to need new data. */
  from: string;
  to: string;
  /** Each day there's a rate for (H.10 skips weekends and US holidays), and the rate. */
  dates: string[];
  values: number[];
  /** The day they were fetched (YYYY-MM-DD), for the citation. */
  accessed?: string;
}

/**
 * Whether the stored rates are the ones this chart asks for, and well formed (an edited pair or period, or a
 * hand-edited list, needs them fetched again).
 */
export const seriesMatches = (data: MarketSeries | undefined, pair: string, from: string, to: string): data is MarketSeries =>
  !!data &&
  isMarketPair(pair) &&
  data.series === MARKET_PAIRS[pair] &&
  data.from === from &&
  data.to === to &&
  Array.isArray(data.dates) &&
  Array.isArray(data.values) &&
  data.dates.length === data.values.length &&
  data.dates.every((d, i) => typeof d === 'string' && (i === 0 || d > data.dates[i - 1])) &&
  data.values.every((v) => typeof v === 'number' && Number.isFinite(v) && v > 0);

type SceneWithData = { chart?: { kind?: string; pair?: string; data?: MarketSeries } };

/**
 * Scenes as a hash should see them. A market chart's rates are fetched again every run and never saved, so the text
 * hash (`rates: 'drop'`) leaves them out, and the render fingerprint (`rates: 'keep'`) keeps them minus the day they
 * were fetched, which changes daily without changing the chart. Scenes without rates come back as they are, so
 * older Reels keep their hashes.
 */
export function scenesForHash<S extends SceneWithData>(scenes: S[], rates: 'drop' | 'keep'): S[] {
  return scenes.map((scene) => {
    const data = scene.chart?.data;
    if (!data) return scene;
    const { accessed: _accessed, ...kept } = data;
    return { ...scene, chart: { ...scene.chart, data: rates === 'keep' ? kept : undefined } };
  });
}

/** FRED publishes H.10 rates about a week late: a period ends at least this many days before the day it's fetched as of. */
export const MARKET_LAG_DAYS = 10;

/**
 * Why a period can't be charted yet: it ends inside FRED's publishing lag, so no vintage could hold it for good (the
 * next run would give it a new one, and a new citation date). Null once it's old enough, or for a day that isn't one.
 */
export function marketLagIssue(to: string, now: number): string | null {
  const end = Date.parse(`${to}T00:00:00Z`);
  const today = Date.parse(`${new Date(now).toISOString().slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(end) || today - end >= MARKET_LAG_DAYS * 86_400_000) return null;
  const latest = new Date(today - MARKET_LAG_DAYS * 86_400_000).toISOString().slice(0, 10);
  return `a market chart's period ends ${to}, too recent: FRED publishes rates about a week late, so end it by ${latest}`;
}

/** The date each series in a caption's data credit is cited with (YYYY-MM-DD), by series. */
export function citedDates(caption: string): Record<string, string> {
  const at = caption.lastIndexOf(`\n\n${CREDIT_START}`);
  const out: Record<string, string> = {};
  if (at < 0) return out;
  for (const m of caption.slice(at).matchAll(/\[([A-Z0-9]+)\], retrieved from FRED[^;]*; https:\/\/fred\.stlouisfed\.org\/series\/[A-Z0-9]+, ([A-Z][a-z]+) (\d{1,2}), (\d{4})\./g)) {
    const month = MONTHS.indexOf(m[2]) + 1;
    if (month) out[m[1]] = `${m[4]}-${String(month).padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  }
  return out;
}

/** The series a caption's data credit cites, in order (none without a credit). */
export function creditedSeries(caption: string): string[] {
  const at = caption.lastIndexOf(`\n\n${CREDIT_START}`);
  return at < 0 ? [] : [...caption.slice(at).matchAll(/\[([A-Z0-9]+)\]/g)].map((m) => m[1]);
}

/** The series a Reel's market charts draw, in order, once each, whether or not their rates are fetched yet. */
export function chartedSeries(scenes: SceneWithData[]): string[] {
  const ids = scenes.flatMap((s) => (s.chart?.kind === 'market' && isMarketPair(s.chart.pair ?? '') ? [MARKET_PAIRS[s.chart.pair as MarketPair]] : []));
  return [...new Set(ids)];
}
