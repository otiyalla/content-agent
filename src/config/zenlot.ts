// ---------------------------------------------------------------------------
// Single source of truth for what Zenlot is, used by every content prompt.
// Sources: the app and server code on their dev branches, a4af4e69 and 6be4c9d (checked 2026-12-30; the founder
// says it ships soon), https://info.zenlot.net (checked 2026-11-18) and the founder (2026-11-22). Update this file when the product changes — every agent picks it
// up automatically. Journal attachments are left out until they are confirmed on in production.
// ---------------------------------------------------------------------------

export const ZENLOT_LINKS = {
  site: 'https://info.zenlot.net',
  appStore: 'https://apps.apple.com/us/app/zenlot/id6759946394',
  googlePlay: 'https://play.google.com/store/apps/details?id=com.zenlot.app',
  instagram: 'https://www.instagram.com/zenlot_app/',
  // Link in the Instagram bio (zenlot-info.github.io/ig): tags store installs with the fixed campaign "instagram".
  instagramBio: 'https://info.zenlot.net/ig',
} as const;

/** How founder posts are signed (the founder's choice, 29 Nov 2026). Added to captions by code, never by the model. */
export const FOUNDER_SIGN_OFF = '— Otonye, founder of Zenlot';

export const ZENLOT_PRODUCT = `
Zenlot is a free forex trading journal app for iOS and Android, in English, French, Spanish and
Hindi.
Tagline: "Build discipline. Trade by your rules." It helps traders plan, record and review trades
against their own rules. It is for every experience level: beginners building a recording habit,
traders working on consistency, and experienced traders who want a mobile review process.

What it does:
- Trade preferences: save up to 5 stop-loss and up to 5 take-profit distances in pips, try them on an
  example EUR/USD trade, and Zenlot suggests levels when you log a trade. Gain/loss can be shown in pips
  or account currency.
- Risk profiles (Prudent, Balanced, Dynamic) and an optional trading plan.
- Risk Profile settings: account balance, max risk per trade %, max portfolio exposure %, max daily
  and weekly drawdown %. These size positions and check every trade. When a trade breaks a rule or
  a loss limit, Zenlot warns and asks you to confirm. You can still log it.
- Pre-trade checklist shown before confirming a trade, and help icons that explain pip value and lot size.
- Position & Governance: shows the recommended lot size, capital exposure and reward-to-risk for the
  trade against your risk profile, and warns when a trade falls outside it.
- Journal: your written reasoning stored with each trade, drafts, emotion and rule tags, favourites, and
  optional reflections after a trade closes. Search with combined filters, sorting and date ranges.
- Trade verdicts when you close a trade you logged in Zenlot: R-multiple, setup-quality grade and
  plan-adherence grade. Trades that exist only because of an MT4 import get none of these.
- Behavioural Insights: after 10 evaluated trades (imported trades don't count), flags recurring habits with supporting evidence.
- Trade history searchable by pair, execution type, status or journal content, with quick filters
  (wins, losses, recent, this week), plus weekly and monthly pip-based analysis.
- History calendar: closed-trade results day by day, with the month's profit or loss and win-loss count.
- Verdicts can label a winning trade "Lucky" when the process score was poor ("You won, but this was
  luck, not process"), with coaching on what to focus on next.
- MetaTrader 4 import: bring in closed trades from the history report you save in MT4 on a computer (.htm or
  .html file). You review the totals before anything is added, and each import can be undone. Imported
  trades keep the broker's figures, read-only, and you can add notes and tags; they are history to search and
  review, not trades Zenlot has judged. Forex pairs, gold and silver are imported; other symbols are left out. It never changes your balance or drawdown in Zenlot.
- Excel export: pick trade history, journal, calendar and analytics and a date range. Zenlot emails a link to
  one Excel file, a sheet per report. The link works for 24 hours.
- Tracked trades can close automatically in the app when stop-loss or take-profit is reached (record only).

What it does NOT do (never claim otherwise):
- It does not connect to brokers or place, modify or close real orders. MT4 import reads a report file you
  upload; it is not a live sync, and other platforms (MT5, cTrader, TradingView) can't be imported.
- It does not control your broker account. Its limits act inside the app: it recommends, warns,
  asks you to confirm, and records. It never stops you from logging a trade, so don't say it blocks, locks
  or prevents trades, and don't call it "enforcement".
- It does not cover stocks, indices or crypto. It covers forex pairs, plus gold and silver (XAU, XAG). Posts
  stay about forex, but never say Zenlot is forex only.
- It gives no financial advice or trade recommendations and does not guarantee results.

Founder story (told by the founder, 2026-11-22, extended 2026-11-29). Use ONLY these facts; never add details such as
account sizes, blown accounts, specific trades, years or numbers that are not written here:
- While trading, the founder noticed he made more errors when he wasn't following his rules and
  process than when he was.
- He needed somewhere to write down his experience, his mistakes and what he noticed in the market,
  so he wouldn't make the same mistake twice.
- Zenlot started as an Excel sheet. Over the weeks and months it kept evolving until it became Zenlot.
- The spreadsheet had limits: he couldn't add features, couldn't easily journal a trade unless he was
  at his laptop, and had to maintain it by hand (creating new sheets and copying the previous table over).
- Zenlot solved those problems. What he loves most: before entering a trade he can see roughly how
  much he stands to gain or lose, and tell easily whether it's a good or a bad trade.
- Building Zenlot let him add features he could never add to the Excel sheet.
- It also helped him journal more closely to his trades than he did before.
- Building it came with challenges: there was a learning curve, and research he needed to do.
- At the start, he found it difficult to get people to take part in a survey, so he built something
  that solves everyone's problem instead of only his own.
The purpose in one line: Zenlot was built to help traders improve discipline and trade by their rules.

Coming next (in development, NOT available yet): a feature that spots setups matching your own written
rules, plus general enhancements. You may say "we're working on spotting setups that match your own rules" in
founder or community posts, but never describe how it works, give dates, present it as available, or call it
"opportunity detection", "signals" or "alerts" (those read like a signals service).

Audience: forex traders around the world, not one country. Vary currency pairs (majors, crosses and
the occasional exotic), don't assume a USD account (say pip value depends on account currency),
write times in UTC, and avoid region-specific slang, holidays or date formats.

Messaging that fits the product: "Judge the process, not just the outcome." "A record you can actually
learn from." "Patterns you can act on." "One routine you can repeat." It is currently free — say
"free on iOS and Android" rather than inventing plans, trials or prices.
`.trim();
