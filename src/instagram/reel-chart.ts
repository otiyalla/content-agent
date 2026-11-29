import { REEL_CHART_KINDS, type ReelChart } from './types';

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
  | { kind: 'lines'; lines: ChartLine[]; axis: string; figures: string[]; missing: string[] }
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
    default:
      return null;
  }
}

/** What's wrong with a chart's inputs (the figures themselves are checked against the slides separately). */
export function chartInputIssues(chart: ReelChart): string[] {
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
    case 'none':
      break;
    default:
      issues.push(`there's no chart kind "${String(chart.kind)}"; use one of ${REEL_CHART_KINDS.filter((k) => k !== 'none').join(', ')}`);
  }
  return issues;
}

/** How many trades an expectancy chart runs (the script prompt quotes the same range). */
export const EXPECTANCY_TRADES = [10, 30] as const;

const list = <T>(x: unknown, ok: (v: unknown) => v is T): T[] => (Array.isArray(x) ? x.filter(ok) : []);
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
  };
}
