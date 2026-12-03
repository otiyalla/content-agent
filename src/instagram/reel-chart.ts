import { MARKET_FIRST_DAY, MARKET_PAIRS, isMarketPair, marketLagIssue, pairDecimals, seriesMatches, type MarketSeries } from './market-rules';
import { MARKET_TRENDS, REEL_CHART_KINDS, type ReelChart } from './types';

// ---------------------------------------------------------------------------
// The Reel's animated charts, worked out from the numbers the script gives (a risk, a run of losses, a win rate).
// The script never supplies a point on the chart: the code computes every one, so what's drawn is exact.
//
// Every figure a chart shows, its inputs ("1% risk", "10 losses") and its results ("−9.6%"), must be on the
// carousel's slides, like everything else the Reel says. A result matches a slide figure only if it's that
// figure to one decimal (9.56 is the slides' "9.6"); a coarser rounding counts only where the slide itself says
// it's approximate ("about −40%" draws −40% for 40.1). One the slides don't have is reported as missing, and
// reelIssues holds the Reel.
//
// A market chart is the exception: it draws real exchange rates (market-data.ts), so its figures come from the data,
// not the slides, and the voice may say them too. What the voice says the pair did ("up", "down", "range") is
// checked against the rates, so a script can't misremember a year.
//
// Drawing them is reel.ts's job (chartElement); this file is only the maths.
// ---------------------------------------------------------------------------

/**
 * The figures on a carousel's slides, as digits with no sign or thousands commas ("9.6", "5000"): `has` is any
 * figure the slides state, `about` one they give as approximate ("about 40%", "roughly 67%").
 */
export interface OnSlides {
  has: (figure: string) => boolean;
  about: (figure: string) => boolean;
}

export interface ChartLine {
  /** What the line is, e.g. "1% risk". */
  label: string;
  /** The balance after each step, as a fraction of the start (1 = where it began). */
  values: number[];
  /** The figure it ends on, e.g. "−9.6%". */
  end: string;
  tone: 'gain' | 'loss' | 'neutral';
}

export interface ChartBar {
  label: string;
  /** Its size: bars are drawn against the biggest |value|. */
  value: number;
  /** The figure written on it, e.g. "+11.1%". */
  shown: string;
  tone: 'gain' | 'loss' | 'neutral' | 'accent';
  /** Bars drawn as a pair (a loss and its recovery) share a group. */
  group: number;
}

export type ChartView =
  | { kind: 'lines'; lines: ChartLine[]; axis: string; figures: string[]; missing: string[]; source?: string }
  | { kind: 'bars'; bars: ChartBar[]; figures: string[]; missing: string[] };

/** U+2212, the minus the slides use. */
const MINUS = '−';

const digits = (x: number, d: number) => {
  const s = Math.abs(x).toFixed(d);
  return d > 0 ? s : String(Math.round(Math.abs(x)));
};

/** A figure from a slide or a card, as a number: "−9.6%" → -9.6, "5,000" → 5000. NaN if there's none. */
export function figureValue(text: string): number {
  const m = /([−-])?\s*\$?(\d[\d,]*(?:\.\d+)?)/.exec(text);
  return m ? (m[1] ? -1 : 1) * Number(m[2].replace(/,/g, '')) : NaN;
}

/**
 * Builds the picture of a chart and checks its figures against the slides. `x` is shown at the slides' precision:
 * one decimal if the slides have it so, else whole, else two decimals. A figure the slides don't have is still shown
 * (to one decimal) but listed in `missing`.
 */
export function chartView(chart: ReelChart, onSlides: OnSlides): ChartView | null {
  const figures: string[] = [];
  const missing: string[] = [];
  /** An input the script gave, e.g. the 1 in "1% risk": shown as written, and must be on the slides. */
  const input = (x: number) => {
    const s = Number.isInteger(x) ? String(x) : String(Number(x.toFixed(4)));
    figures.push(s);
    if (!onSlides.has(s)) missing.push(s);
    return s;
  };
  /**
   * A result, as the slides write it: a slide figure within 0.05 of it (right to one decimal), else one the slides
   * call approximate within 0.5 of it. Never an unrelated figure that happens to be its rounding.
   */
  const result = (x: number) => {
    const a = Math.abs(x);
    for (const d of [1, 2, 0]) {
      const s = String(Number(digits(x, d))); // "100.0" → "100", as the slides would write it
      const off = Math.abs(a - Number(s));
      if (off <= 0.05 + 1e-9 ? onSlides.has(s) : off <= 0.5 + 1e-9 && onSlides.about(s)) {
        figures.push(s);
        return s;
      }
    }
    const s = String(Number(digits(x, a < 0.5 ? 2 : 1)));
    figures.push(s);
    missing.push(s);
    return s;
  };
  /** With its sign; zero has none. */
  const signed = (x: number, s: string) => (Number(s) === 0 ? s : `${x < 0 ? MINUS : '+'}${s}`);

  switch (chart.kind) {
    case 'streak': {
      const n = chart.trades;
      const risks = chart.risks.slice(0, 2);
      const lines = risks.map((r): ChartLine => {
        const values = Array.from({ length: n + 1 }, (_, k) => Math.pow(1 - r / 100, k));
        const down = (values[n] - 1) * 100;
        // The smaller risk is the safe (teal) line, whichever order the script gave them in.
        const tone = risks.length > 1 && r === Math.min(...risks) ? 'neutral' : 'loss';
        return { label: `${input(r)}% risk`, values, end: `${signed(down, result(down))}%`, tone };
      });
      return { kind: 'lines', lines, axis: `${input(n)} losses in a row`, figures, missing };
    }
    case 'recovery': {
      const bars = chart.losses.slice(0, 3).flatMap((loss, group): ChartBar[] => {
        const need = (1 / (1 - loss / 100) - 1) * 100;
        return [
          { label: 'Lose', value: -loss, shown: `${MINUS}${input(loss)}%`, tone: 'loss', group },
          { label: 'Need', value: need, shown: `+${result(need)}%`, tone: 'gain', group },
        ];
      });
      return { kind: 'bars', bars, figures, missing };
    }
    case 'compare': {
      const bars = chart.bars.slice(0, 4).map((b, i, all): ChartBar => {
        const value = figureValue(b.value);
        const s = digits(value, (b.value.split('.')[1] ?? '').replace(/\D.*$/, '').length);
        figures.push(s);
        if (!onSlides.has(s)) missing.push(s);
        return { label: b.label, value, shown: b.value.trim(), tone: value < 0 ? 'loss' : i === all.length - 1 && all.length > 1 ? 'accent' : 'neutral', group: i };
      });
      return { kind: 'bars', bars, figures, missing };
    }
    case 'expectancy': {
      const n = chart.trades;
      const w = chart.winRate / 100;
      const r = (chart.risks[0] ?? 1) / 100;
      const values = [1];
      // Wins spread evenly through the run (a 40% win rate wins the 3rd, 5th, 8th, 10th...), so it's the same every time.
      for (let i = 0; i < n; i++) {
        const win = Math.floor((i + 1) * w + 1e-9) > Math.floor(i * w + 1e-9);
        values.push(values[i] * (win ? 1 + r * chart.reward : 1 - r));
      }
      const e = w * chart.reward - (1 - w);
      input(chart.risks[0] ?? 1);
      const line: ChartLine = {
        label: `${input(chart.winRate)}% wins at ${input(chart.reward)}R`,
        values,
        end: `${signed(e, result(e))}R a trade`,
        tone: e < 0 ? 'loss' : 'gain',
      };
      return { kind: 'lines', lines: [line], axis: `${input(n)} trades`, figures, missing };
    }
    case 'market': {
      const d = chart.data;
      if (!seriesMatches(d, chart.pair, chart.from, chart.to) || d.values.length < 2) return null;
      const m = marketSummary(chart.pair, d);
      const line: ChartLine = { label: `${chart.pair}, from ${m.start} to ${m.end}`, values: d.values.map((v) => v / d.values[0]), end: m.move, tone: 'neutral' };
      return { kind: 'lines', lines: [line], axis: `${m.period}, biggest day ${m.biggest}`, figures: m.figures, missing: [], source: 'Source: Federal Reserve (H.10) via FRED' };
    }
    default:
      return null;
  }
}

const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "2022-01-03" → "3 Jan 2022". */
export const dayName = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTH[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

/** What a market chart shows, worked out from its rates: the first and last rate, the move, the biggest daily move. */
export function marketSummary(pair: string, d: MarketSeries) {
  const dp = pairDecimals(pair);
  const first = d.values[0];
  const last = d.values[d.values.length - 1];
  const change = (last / first - 1) * 100;
  let biggest = 0;
  for (let k = 1; k < d.values.length; k++) {
    // Only one day's move: a weekend (Friday to Monday) is fine, a missing weekday (a holiday) makes it two days'.
    if (weekdaysBetween(d.dates[k - 1], d.dates[k]) > 0) continue;
    const day = (d.values[k] / d.values[k - 1] - 1) * 100;
    if (Math.abs(day) > Math.abs(biggest)) biggest = day;
  }
  const pct = (x: number) => digits(x, 1);
  const signed = (x: number) => (Number(pct(x)) === 0 ? pct(x) : `${x < 0 ? MINUS : '+'}${pct(x)}`);
  const start = first.toFixed(dp);
  const end = last.toFixed(dp);
  const from = d.dates[0];
  const to = d.dates[d.dates.length - 1];
  const low = Math.min(...d.values).toFixed(dp);
  const high = Math.max(...d.values).toFixed(dp);
  const years = [...new Set([from.slice(0, 4), to.slice(0, 4)])];
  return {
    start,
    end,
    change,
    /** How far it ranged, low to high, as a % of where it started. */
    range: ((Math.max(...d.values) - Math.min(...d.values)) / first) * 100,
    low,
    high,
    move: `${signed(change)}%`,
    biggest: `${signed(biggest)}%`,
    period: `${dayName(from)} to ${dayName(to)}`,
    /**
     * The figures the voice may say, as QA reads numbers: what the chart shows, plus the low, high and the first and
     * last day that a corrected script is given (marketFacts).
     */
    figures: [start, end, pct(change), pct(biggest), ...years, low, high, String(Number(from.slice(8, 10))), String(Number(to.slice(8, 10)))],
  };
}

/**
 * What can truly be said about the pair over the period, as a set (more than one can hold):
 * - "up" / "down": a net move of at least 1% that way, and at least a sixth of how far it swung, so a year that
 *   fell 5% through a 16% swing is a fall, but +1.2% after a 30% round trip isn't a rise worth telling;
 * - "range": a net move within a third of the swing, or under 1% (it went back and forth, or nowhere).
 */
export function marketMoves(m: Pick<ReturnType<typeof marketSummary>, 'change' | 'range'>): Set<'up' | 'down' | 'range'> {
  const moves = new Set<'up' | 'down' | 'range'>();
  const trend = Math.max(1, m.range / 6);
  if (m.change >= trend) moves.add('up');
  if (m.change <= -trend) moves.add('down');
  if (Math.abs(m.change) <= Math.max(1, m.range / 3)) moves.add('range');
  return moves;
}

/** What the rates did, in words, for a message that sets the script straight. */
function moveWords(pair: string, d: MarketSeries): string {
  const m = marketSummary(pair, d);
  const span = `from ${m.start} on ${dayName(d.dates[0])} to ${m.end} on ${dayName(d.dates[d.dates.length - 1])} (${m.move}, low ${m.low}, high ${m.high})`;
  const moves = marketMoves(m);
  return moves.has('up') ? `rose ${span}` : moves.has('down') ? `fell ${span}` : `ended near where it started, ${span}`;
}

/** Whether the chart's `trend` (what the script says the pair did) matches the rates. */
export function marketTrendIssue(chart: ReelChart): string | null {
  const d = chart.data;
  if (chart.trend === 'none' || !seriesMatches(d, chart.pair, chart.from, chart.to) || d.values.length < 2) return null;
  if (marketMoves(marketSummary(chart.pair, d)).has(chart.trend)) return null;
  return `the market chart's ${chart.pair} ${moveWords(chart.pair, d)}, so it didn't go "${chart.trend}": say what it really did, or pick another period`;
}

// "higher" and "lower" count only as where it ended ("closed lower"), not as a swing's shape ("a lower high").
const ROSE = /\b(?:rose|rises?|risen|rising|climb(?:ed|s|ing)?|rall(?:ied|ies|y|ying)|gain(?:ed|s|ing)?|jump(?:ed|s|ing)?|soar(?:ed|s|ing)?|surg(?:ed|es|ing)|went up|go(?:es)? up|moved? up|higher(?!\s+(?:highs?|lows?)\b)|strengthen(?:ed|s|ing)?)\b/i;
const FELL = /\b(?:fell|falls?|falling|fallen|drop(?:ped|s|ping)?|slid|slides?|sliding|sank|sinks?|sinking|plung(?:ed|es|ing)|tumbl(?:ed|es|ing)|declin(?:ed|es|ing)|crash(?:ed|es|ing)|slump(?:ed|s|ing)?|went down|go(?:es)? down|moved? down|lower(?!\s+(?:highs?|lows?)\b)|weaken(?:ed|s|ing)?)\b/i;
const NOWHERE = /\b(?:sideways|went nowhere|going nowhere|flat|range-?bound|chopp(?:y|ed)|back and forth)\b/i;
/** A sentence that denies a move ("didn't rise", "never fell") isn't a claim of one, so it's left alone. */
const NEGATED = /\b(?:not|never|no|nor|didn['’]?t|doesn['’]?t|don['’]?t|wasn['’]?t|isn['’]?t|hasn['’]?t|hardly|barely)\b/i;

/**
 * What a line of the Reel (a scene's voice, or the caption) says the pair did, checked against the rates (the
 * `trend` field is only what the script meant to say). Only sentences that name the pair ("EUR/USD", "EURUSD",
 * "the pair") are read, so "traders lost" or "a 100% gain" isn't taken for the pair. A sentence with both a rise
 * and a fall tells a swing, and one with a negation denies a move: both are left alone. `thePair: false` reads only
 * sentences that name the pair, for a Reel whose "the pair" may mean another of its charts.
 */
export function marketSayIssue(chart: ReelChart, say: string, opts: { thePair?: boolean } = {}): string | null {
  const d = chart.data;
  if (!seriesMatches(d, chart.pair, chart.from, chart.to) || d.values.length < 2) return null;
  const moves = marketMoves(marketSummary(chart.pair, d));
  const [base, quote] = chart.pair.split('/');
  const names = new RegExp(`\\b${base}\\s*/?\\s*${quote}\\b${opts.thePair === false ? '' : '|\\bthe pair\\b'}`, 'i');
  for (const sentence of say.split(/(?<=[.!?;])\s+|\n+/)) {
    if (!names.test(sentence) || NEGATED.test(sentence)) continue;
    const up = ROSE.test(sentence);
    const down = FELL.test(sentence);
    if (up && down) continue;
    const said = up ? 'rose' : down ? 'fell' : NOWHERE.test(sentence) ? 'went nowhere' : null;
    if (!said) continue;
    if (!moves.has(said === 'rose' ? 'up' : said === 'fell' ? 'down' : 'range')) return `says ${chart.pair} ${said}, but it ${moveWords(chart.pair, d)}`;
  }
  return null;
}

const DAY_MS = 86_400_000;
const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);
const dayOf = (s: string) => Date.parse(`${s}T00:00:00Z`);
/** How many weekdays fall strictly between two days. */
function weekdaysBetween(a: string, b: string): number {
  let n = 0;
  for (let t = dayOf(a) + DAY_MS; t < dayOf(b); t += DAY_MS) if (new Date(t).getUTCDay() % 6 !== 0) n++;
  return n;
}

/** What's wrong with a chart's inputs (the figures themselves are checked against the slides separately). */
export function chartInputIssues(chart: ReelChart, opts: { now?: number } = {}): string[] {
  const issues: string[] = [];
  const pct = (x: number, max: number) => Number.isFinite(x) && x > 0 && x <= max;
  switch (chart.kind) {
    case 'streak':
      if (chart.risks.length < 1 || chart.risks.length > 2 || !chart.risks.every((r) => pct(r, 50))) issues.push('a streak chart needs 1-2 risk levels, each above 0% and at most 50%');
      if (!Number.isInteger(chart.trades) || chart.trades < 2 || chart.trades > 50) issues.push('a streak chart needs 2-50 losses in a row');
      break;
    case 'recovery':
      if (chart.losses.length < 1 || chart.losses.length > 3 || !chart.losses.every((l) => pct(l, 95))) issues.push('a recovery chart needs 1-3 losses, each above 0% and at most 95%');
      break;
    case 'compare':
      if (chart.bars.length < 2 || chart.bars.length > 4) issues.push('a compare chart needs 2-4 bars');
      for (const b of chart.bars) {
        if (!b.label.trim()) issues.push('a compare chart has a bar with no label');
        if (!Number.isFinite(figureValue(b.value))) issues.push(`a compare chart bar "${b.label}" has no figure`);
      }
      if (chart.bars.length && chart.bars.every((b) => figureValue(b.value) === 0)) issues.push('a compare chart has nothing to draw: every bar is 0');
      break;
    case 'expectancy':
      if (chart.risks.length !== 1 || !pct(chart.risks[0], 50)) issues.push('an expectancy chart needs one risk level, above 0% and at most 50%');
      if (!pct(chart.winRate, 99.99)) issues.push('an expectancy chart needs a win rate between 0% and 100%');
      if (!pct(chart.reward, 20)) issues.push('an expectancy chart needs a reward:risk above 0 and at most 20');
      if (!Number.isInteger(chart.trades) || chart.trades < EXPECTANCY_TRADES[0] || chart.trades > EXPECTANCY_TRADES[1]) {
        issues.push(`an expectancy chart needs ${EXPECTANCY_TRADES[0]}-${EXPECTANCY_TRADES[1]} trades`);
      }
      // The run drawn must be the win rate on its label: 55% of 10 trades isn't a whole number of wins.
      else if (pct(chart.winRate, 99.99) && Math.abs(Math.round((chart.trades * chart.winRate) / 100) - (chart.trades * chart.winRate) / 100) > 1e-9) {
        issues.push(`an expectancy chart's ${chart.trades} trades can't win exactly ${chart.winRate}%: pick a trade count that gives a whole number of wins (e.g. 20 for 55%)`);
      }
      break;
    case 'market': {
      if (!isMarketPair(chart.pair)) issues.push(`a market chart needs one of these pairs: ${Object.keys(MARKET_PAIRS).join(', ')}`);
      if (!isDay(chart.from) || !isDay(chart.to)) {
        issues.push('a market chart needs its first and last day as YYYY-MM-DD');
      } else {
        const days = (dayOf(chart.to) - dayOf(chart.from)) / DAY_MS;
        if (chart.from < MARKET_FIRST_DAY) issues.push(`a market chart can't start before ${MARKET_FIRST_DAY}, when the data begins`);
        if (dayOf(chart.to) > (opts.now ?? Date.now())) issues.push("a market chart only shows the past: its last day can't be in the future");
        else {
          const lag = marketLagIssue(chart.to, opts.now ?? Date.now());
          if (lag) issues.push(lag);
        }
        if (days < 14 || days > MARKET_MAX_DAYS) issues.push('a market chart needs a period from 2 weeks to 5 years long');
      }
      if (!MARKET_TRENDS.includes(chart.trend) || chart.trend === 'none') issues.push('a market chart needs a trend: "up", "down" or "range", what the voice says the pair did');
      if (issues.length) break;
      const d = chart.data;
      if (!seriesMatches(d, chart.pair, chart.from, chart.to)) {
        issues.push("a market chart has no rates for its pair and period yet (they're fetched when the Reel is planned, previewed or published, with FRED_API_KEY)");
        break;
      }
      if (d.values.length < 5) {
        issues.push(`FRED has only ${d.values.length} rates for ${chart.pair} from ${chart.from} to ${chart.to}; pick a period with data`);
        break;
      }
      // FRED runs about a week behind, and H.10 skips holidays: the rates must still cover the period asked for.
      const late = (dayOf(d.dates[0]) - dayOf(chart.from)) / DAY_MS;
      const early = (dayOf(chart.to) - dayOf(d.dates[d.dates.length - 1])) / DAY_MS;
      if (late > 7 || early > 7) issues.push(`FRED only has ${chart.pair} rates from ${d.dates[0]} to ${d.dates[d.dates.length - 1]}; pick a period inside that`);
      const trend = marketTrendIssue(chart);
      if (trend) issues.push(trend);
      break;
    }
    case 'none':
      break;
    default:
      issues.push(`there's no chart kind "${String(chart.kind)}"; use one of ${REEL_CHART_KINDS.filter((k) => k !== 'none').join(', ')}`);
  }
  return issues;
}

/** The longest period a market chart covers (5 years). */
export const MARKET_MAX_DAYS = 1827;

/** How many trades an expectancy chart runs (the script prompt quotes the same range). */
export const EXPECTANCY_TRADES = [10, 30] as const;

const list = <T>(x: unknown, ok: (v: unknown) => v is T): T[] => (Array.isArray(x) ? x.filter(ok) : []);
const str = (x: unknown) => (typeof x === 'string' ? x.trim() : '');
const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isBar = (v: unknown): v is { label: string; value: string } =>
  !!v && typeof (v as { label?: unknown }).label === 'string' && typeof (v as { value?: unknown }).value === 'string';

/**
 * The scene's chart, or none: a hand edit may drop it, leave it as kind "none", or leave out a field (read as
 * empty, so the checks report it rather than the run failing on it).
 */
export function sceneChart(scene: { chart?: Partial<ReelChart> }): ReelChart | null {
  const c = scene.chart;
  if (!c || typeof c !== 'object' || c.kind === 'none' || c.kind === undefined) return null;
  return {
    kind: c.kind,
    risks: list(c.risks, isNum),
    trades: num(c.trades),
    losses: list(c.losses, isNum),
    bars: list(c.bars, isBar),
    winRate: num(c.winRate),
    reward: num(c.reward),
    pair: str(c.pair),
    from: str(c.from),
    to: str(c.to),
    trend: (MARKET_TRENDS as readonly unknown[]).includes(c.trend) ? (c.trend as ReelChart['trend']) : 'none',
    ...(typeof c.vintage === 'string' ? { vintage: c.vintage } : {}),
    ...(c.data && typeof c.data === 'object' ? { data: c.data } : {}),
  };
}
