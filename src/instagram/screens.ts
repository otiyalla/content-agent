import fs from 'fs';
import path from 'path';

// ---------------------------------------------------------------------------
// Real Zenlot app screenshots (dark theme, EN/FR/ES), taken on 2026-12-30 from the app's dev branch
// (a4af4e69). They come from its web build at iPhone width, running on a local server with made-up trades, so there is no phone
// status bar. The blank band at the top is padding, to keep every image 738x1600.
//
// Rules (from the site's infographic brief):
//   - Never edit the UI itself; explanations go in callouts outside the phone.
//   - Label screenshots "Example data".
//   - Only pair a screen with claims the screen visibly supports.
//
// Journal and verdict are cut above "Attachments" (not confirmed on in production) and the coaching text (still
// loading in the capture). Risk Profile is cut above "Max Daily Drawdown": its help text says Zenlot can "warn or
// block trades", and it only warns. Add the lower rows back once the app's text is fixed and the screen retaken. The History calendar isn't used: its amounts are cut short in FR/ES.
// ---------------------------------------------------------------------------

export const SCREEN_IDS = [
  'insights',
  'risk-profile',
  'trading-rules',
  'history',
  'journal',
  'trade-entry',
  'verdict',
  'mt4-import',
  'excel-export',
  'analysis',
] as const;

export type ScreenId = (typeof SCREEN_IDS)[number];
export type ScreenLang = 'en' | 'fr' | 'es';

interface ScreenInfo {
  file: string;
  quality: 'hero' | 'good' | 'weak';
  shows: string;
  /** Where the app's rows end, in px of the 738x1600 English screenshot: good places to cut it off. */
  rowEnds: number[];
  /** Short screen-reader description of the screenshot. */
  alt: string;
  /**
   * Example figures visible on the screen. A post that shows the screen must
   * use the same figures in its worked example, or quote them on the screen
   * slide so readers see it's a different example.
   */
  figures?: { accountBalance?: number; accountCurrency?: string; riskPerTradePct?: number };
}

export const SCREENS: Record<ScreenId, ScreenInfo> = {
  insights: {
    rowEnds: [836, 935, 1028, 1122, 1216, 1345],
    alt: 'Zenlot Insights screen with example data: 16 trades analysed over 90 days and a Critical card flagging a rule-breaking streak in 5 of 16 trades.',
    file: '08-insights.png',
    quality: 'hero',
    shows:
      'Journals → Insights tab. "16 trades analyzed over 90 days". Top priority card marked Critical: "Rule-breaking streak — Several trades in a row broke your plan. 5 consecutive trades with a major plan violation. Seen in 5 of 16 trades", followed by the evidence list of those trades (GBPUSD, EURUSD, AUDUSD...).',
  },
  'risk-profile': {
    rowEnds: [817, 1044],
    figures: { accountBalance: 5000, accountCurrency: 'USD', riskPerTradePct: 1 },
    alt: 'Zenlot Risk Profile screen with example data: account balance USD 5,000, max risk per trade 1%, max portfolio exposure 3%.',
    file: '06-risk-profile.png',
    quality: 'hero',
    shows:
      'Risk Profile settings: "Set your account balance and governance limits. These size your positions and check every trade." Fields: account balance, max risk per trade 1%, max portfolio exposure 3%. The daily and weekly loss limits are further down and are NOT visible on the slide. Zenlot warns when a trade breaks a limit; never say it blocks the trade.',
  },
  'trading-rules': {
    rowEnds: [708, 885, 944, 1006, 1300],
    alt: 'Zenlot Trade preferences screen with example data: a EURUSD buy with take profit 40 pips and stop loss 20 pips, a choice of pips or account currency, and saved stop-loss distances of 20, 30 and 45 pips.',
    file: '02-trading-rules.png',
    quality: 'good',
    shows:
      'Trade preferences: an illustrative EURUSD buy at 1.1000 with take profit 1.1040 (+40 pips) and stop loss 1.0980 (-20 pips); choose gain/loss in account currency or pips; "Customize presets" with saved stop-loss distances 20, 30 and 45 pips (3 of 5).',
  },
  history: {
    rowEnds: [730, 1026, 1322],
    alt: 'Zenlot History screen with example data: 16 trades with search, filters for wins and losses, and trade cards showing R:R, profit or loss, pips and notes.',
    file: '04-history.png',
    quality: 'good',
    shows:
      'Trade History (16 trades): List and Calendar tabs; search by symbol, status or journal content; quick filters All/Wins/Losses/Recent; trade cards with R:R, P/L, pips and status (closed in profit, closed in loss) plus the note attached to the trade ("Market in range. Waited for the retest.").',
  },
  journal: {
    rowEnds: [782, 942, 1040],
    alt: 'Zenlot journal entry with example data titled Weekly plan, with a written review of last week and a plan for this week.',
    file: '03-journal.png',
    quality: 'good',
    shows:
      'A journal entry titled "Weekly plan": which trades broke my rules last week and why, two pairs only this week, risk 1% a trade, no new trade after two losses in a day, and what to check before each entry. Favourite/pin/archive/edit actions.',
  },
  'trade-entry': {
    rowEnds: [656, 866, 904, 1236, 1364],
    alt: 'Zenlot Enter Trade Details form with example data: EURUSD buy at 1.1000, stop loss 20 pips, take profit 40 pips, reward-to-risk 2:1, and a card marked Approved with a recommended lot of 0.25.',
    file: '01-trade-entry.png',
    quality: 'good',
    shows:
      '"Enter Trade Details" form filled in: EURUSD buy, entry 1.1000, 0.01 lot, reward-to-risk 2:1, stop loss 1.0980 (20 pips, loss $2.00), take profit 1.1040 (40 pips, gain $4.00). Below, "Position & Governance: Approved" with recommended lot 0.25; that card can be cut off on the slide, so do not rely on it.',
  },
  verdict: {
    rowEnds: [728, 891, 975],
    alt: 'Zenlot trade verdict with example data, marked Lucky: You won, but this was luck, not process. Process score 39 out of 100 and an R-multiple of +1.5R.',
    file: '07-verdict.png',
    quality: 'hero',
    shows:
      'Verdict on a closed winning trade, marked LUCKY: "You won — but this was luck, not process. You won this one. +1.5R. But the process was broken. The market paid you this time. It won\'t always." Process score 39/100, R-multiple +1.5R, "Focus next on: the rules this win covered up".',
  },
  'mt4-import': {
    rowEnds: [740, 862, 971, 1092, 1205],
    alt: 'Zenlot Review import screen with example data: 200 trades found in a MetaTrader 4 report, 200 ready to import, and a step to link the MetaTrader account.',
    file: '09-import.png',
    quality: 'good',
    shows:
      'Review import, before anything is added: "200 trades found, 200 ready to import", tiles 200 To import / 2 Need you / 0 Not imported, "Matches the report\'s Closed Trade P/L of 122.7 USD", then "Link this MetaTrader account". It reads a saved MT4 report; never call it a broker connection or sync.',
  },
  'excel-export': {
    rowEnds: [660, 817, 990, 1283],
    alt: 'Zenlot Export reports screen with trade history, journal, calendar and analytics switched on for one Excel file, and a choice of date range.',
    file: '10-export.png',
    quality: 'good',
    shows:
      'Export reports: "Pick reports and dates. We\'ll email a download link for one Excel file to your account address. The link works for 24 hours." Trade history, Journal, Calendar and Analytics all switched on. The date range below can be cut off on the slide, so do not rely on it.',
  },
  analysis: {
    rowEnds: [900, 1055, 1200, 1310],
    alt: 'Zenlot home screen with example data: a monthly analysis card with 11 trades above an empty open-trades state.',
    file: '05-analysis.png',
    quality: 'weak',
    shows:
      'Home screen: Monthly Analysis card (11 trades, gain 539.00, loss 253.50, net 285.5) above an empty state "Nothing is open right now — use the quiet space to prepare your next setup" with Start First Trade / Build Trading Plan buttons.',
  },
};

const ROOT = path.join(process.cwd(), 'assets', 'app-screens');
const cache = new Map<string, string>();

/**
 * The founder's original Excel trading journal: his own screenshot (29 Nov 2026), cropped to the grid so no
 * account, avatar or browser chrome shows. Shown only by the "sheet" layout, in founder posts.
 */
export const FOUNDER_SHEET = {
  file: path.join(process.cwd(), 'assets', 'founder', 'excel-journal.png'),
  width: 1470,
  height: 585,
  alt: "The founder's original Excel trading journal: rows of forex trades with entry, stop loss, take profit, pips, results and a column for the mistake behind each loss.",
} as const;

export function sheetDataUri(): string {
  const hit = cache.get('founder-sheet');
  if (hit) return hit;
  const uri = `data:image/png;base64,${fs.readFileSync(FOUNDER_SHEET.file).toString('base64')}`;
  cache.set('founder-sheet', uri);
  return uri;
}

export function screenDataUri(id: ScreenId, lang: ScreenLang = 'en'): string {
  const key = `${lang}/${id}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const file = path.join(ROOT, lang, SCREENS[id].file);
  const uri = `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`;
  cache.set(key, uri);
  return uri;
}

/** Prompt-ready description of the available screens for the strategist. */
export function screensForPrompt(): string {
  return SCREEN_IDS.map((id) => {
    const f = SCREENS[id].figures;
    const figures = f
      ? ` EXAMPLE FIGURES ON SCREEN: account ${f.accountCurrency} ${f.accountBalance?.toLocaleString('en-US')}, ${f.riskPerTradePct}% risk per trade. A post showing this screen must use these figures in its worked example, or quote them on the screen slide ("Example account: ...").`
      : '';
    return `- "${id}" (${SCREENS[id].quality}): ${SCREENS[id].shows}${figures}`;
  }).join('\n');
}
