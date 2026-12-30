# Instagram engine

Plans, designs and publishes Zenlot's Instagram feed every week.

```
Sunday 16:00 UTC ─ planner ──► pulls insights on recent posts (what got saved/shared)
                              ► emails last week's report on its own, so it arrives even if planning fails
                              ► GPT-6.2 Sol plans 5 posts for next week (Claude Opus 5.5 if OpenAI fails)
                              ► writes Friday's Reel from one of those carousels (see Reels below)
                              ► writes Sunday's discovery Reel for non-followers (see Discovery Reels below)
                              ► saves content/instagram/calendar/<week>.json (committed)
                              ► renders every slide, records the Reel, emails the full preview

Daily 13:07 ─ publisher ──► renders the post from the calendar JSON
                                       ► uploads JPEGs to Cloudflare R2
                                       ► publishes via the Instagram API, records permalink
18:07 daily ─ retry for anything that failed
:37 at 13–16, 19, 22 UTC ─ comment digest: new comments + drafted replies by email (docs/COMMUNITY.md)

Every publisher run also freezes each post's insights at 48 hours and 7 days (follows, profile visits,
link-in-bio taps, reach, saves, shares) and records the follower count in
content/instagram/account-history.json. Sunday's report stores the week's profile views, link-in-bio taps and reach in
account-metrics.json. The planner ranks posts on their 7-day numbers (Meta's can lag 48 hours),
and only once 10 posts reaching at least 30 accounts each are measured, with 1,000 reached in all.
It ranks by follows per 1,000 reach once there are 10 follows; before that, by engagement only.
Posts too small to rank still count in groups: each topic, format, hook and ask with at least 4 posts is compared on reach
with the other posts of its own weeks, and the planner hears of a gap only if its score is at least 1.5 (or 1/1.5)
and it's very unlikely to be chance (`src/instagram/group-reach.ts`). The score is smoothed, worked out on reach + 1, so it
isn't a literal multiple of accounts: 1 account against 2 scores 1.5.
```

**Posting schedule** (`src/instagram/calendar.ts` → `WEEKLY_SLOTS`), all at 13:00 UTC, each a named series shown as the cover kicker:

| Day | Format | Series | Pillar |
|---|---|---|---|
| Mon | carousel | Survival Maths | risk maths |
| Tue | single | Pre-Trade Check | process / myth-busting |
| Wed | carousel | Inside Zenlot / From the Founder | the week's only Zenlot post, alternating |
| Thu | single | Trader's Mind | psychology (often a hypothetical scenario) |
| Sat | carousel | Weekend Review | journaling and weekly review |
| Fri | Reel | (the source carousel's) | a carousel from that week, retold as a video |
| Sun | Discovery Reel | the series for its pillar | one lesson for people who don't follow us yet |

Founder posts ("From the Founder") are first person and use only the founder story in `src/config/zenlot.ts`. Their
caption is signed "— Otonye, founder of Zenlot" by code (`FOUNDER_SIGN_OFF`). They may show the founder's original
Excel journal once, with the `sheet` layout (`assets/founder/excel-journal.png`, his own screenshot cropped to the grid);
no other post can. On X, founder ("personal") posts are 10% of the mix and are signed the same way when they fit.

Until the account has 1,000 followers, at least 2 of the 5 posts ask people to follow, naming the series.
The steps only a person can do are in [FIRST-FOLLOWERS.md](FIRST-FOLLOWERS.md).

Year-end and new-year weeks get seasonal guidance automatically (`src/instagram/seasonal.ts`). Weeks with a US jobs
report or Fed decision get a dated risk note (`src/instagram/events.ts`), never a market view. A post that gives the
wrong date, or a market view in wording the check knows, is held, also after a hand edit; your approval is still the
real check. The dates are a fixed list: compare them with the official pages when an event week comes up. They run
to November and December 2027; the plan email says when to add more.

## Reviewing and vetoing posts

The Sunday email opens with whether anything needs fixing and the week at a glance, then shows every slide and caption.
Times are in Toronto time and UTC. To use another zone, add a variable named `EMAIL_TIME_ZONE` with an IANA name such as
`Europe/London` (GitHub → Settings → Secrets and variables → Actions → Variables). Posts then go out automatically. To change anything,
edit `content/instagram/calendar/<week>.json` on GitHub (the email links straight to it):

| You want to | Do this |
|---|---|
| Stop a post | set `"status": "skipped"` |
| Release a held post | the planner saves a post that breaks a brand, maths or advice rule as `skipped`, with the reason in `held`. Fix it, then set `"status": "scheduled"`. You'll get a fresh preview and it waits 3 hours |
| Fix a typo / reword | edit `slides[].title`, `body`, `items`, or `caption`. You'll get a fresh preview email and the post waits 3 hours before publishing |
| Move a post | change `scheduledAt` (ISO time, UTC) |
| Steer next week | run the workflow manually with **notes**, e.g. "NFP is Friday". On a Monday also tick **force**: a Monday run otherwise means the week that has just begun, and force never overwrites that week |
| Re-plan a week | run the workflow manually with **force** ticked |

Use `**double asterisks**` in slide text to highlight words in teal.
Negative figures and myth text are highlighted in the loss colour instead.

The last slide shows the post's `ctaType` as its one ask ("Follow @zenlot_app for Survival Maths"). Write slide maths in
words: `^`, `~` between figures and superscripts are held. App screens are cut between rows using `rowEnds` in
`src/instagram/screens.ts`; update those if a screenshot is replaced. Changing the templates makes every pending post
wait 3 hours after a new preview, so merge such changes after Saturday's post.

## Reels

Every week one carousel is also posted as a **Reel**, on Friday at 13:00 UTC (`REEL_SLOT` in
`src/instagram/calendar.ts`). It's the week's first carousel that's going out (normally Monday's Survival Maths),
never the Zenlot post. Its slides are laid out for 9:16, a voice reads a script over them, and the spoken words are
the on-screen captions, so it works with the sound off.

- **Script** (`src/instagram/reel-script.ts`): a separate Claude call after the week is planned, so a Reel problem
  never costs the week its plan. It writes 4-8 scenes (one slide each), up to 2 figure cards per scene, and the
  Reel's own caption and hashtags. The script gets the slides' checks (font, brand, maths, market events) and may
  only say numbers the slides show (`reelIssues` in `qa.ts`). One retry, then a Reel that still breaks a rule is
  held like any other post.
- **Voice**: OpenAI `gpt-realtime-2.1-mini` over the Realtime API, voice "ash" (a brighter male voice), read lively,
  6% faster (`REEL_VOICE` in `src/instagram/reel.ts`). It is a conversational model, so each take's own transcript
  must match the script (`readVerbatim`); a take that strays is recorded again, and after three the Reel fails.
  Gemini speech to text (`gemini-3.5-transcribe`, `hear` in `reel.ts`, needs `GEMINI_API_KEY`) times each word, which
  places each caption as its first word is spoken; where it can't match a word, that caption is placed by length. If
  the service is down, all of them are, and the run log says so. (OpenAI's `whisper-1` did this until it was retired;
  its replacements don't document word timings.) Reels publish with Meta's
  `is_ai_generated` self-disclosure, so they show the "AI info" label.
- **Video**: ffmpeg (installed by the workflow; locally set `FFMPEG_PATH`). 1080x1920, H.264, 30 fps, AAC 48 kHz,
  about -14 LUFS, moov atom first. Everything important stays clear of Instagram's header (top ~220px), caption
  and buttons (bottom ~420px and the right edge).
- **Motion** (`Motion` in `reel.ts`): every frame is drawn from the scene's timeline. Titles rise in word by word,
  big figures count up and land as the voice says them, figure cards pop in as their value is said, the slide
  punches (a quick scale bump) when a figure lands, and the caption lights the word being spoken. Scenes cut hard.
  The first scene (the hook) starts complete, so frame one already shows the whole hook. Frames are rasterized in
  parallel on all but one core: a 37-second Reel took about 80 seconds on a 10-core Mac, so expect a few minutes on
  a 4-core CI runner. Scene background images (generated, later) plug into `backdrop()`.
- **Charts** (`src/instagram/reel-chart.ts`): up to 2 scenes (never the hook) can carry an animated chart under the
  slide instead of cards. The script only names the chart and its inputs (`reel.scenes[].chart`); the code works
  out every point, so what's drawn is exact. `streak`: the balance after a run of losses, one line per risk level.
  `recovery`: each loss beside the gain needed to get back. `compare`: 2-4 of the slide's figures as bars.
  `expectancy`: a run of trades at a win rate and reward:risk, ending on the expectancy per trade. Lines draw
  across and bars grow as the voice reaches each figure, which pops in (with the pop sound) as it's said. Every
  figure a chart shows, its inputs and its results, must be on the slides, at the slides' precision ("about -40%"
  on the slide draws -40%), or `reelIssues` holds the Reel.
- **Market charts** (`market`, `src/instagram/market-data.ts`): real daily exchange rates for one pair (EUR/USD,
  GBP/USD, AUD/USD, NZD/USD, USD/JPY, USD/CAD, USD/CHF) over a past period of 2 weeks to 5 years, from the Federal
  Reserve's H.10 rates through the FRED API. One rate a day, so it's a line, not candles, and FRED runs about a
  week behind. The script is told to use one only on a slide about how a pair moved (a trend, a range, a volatile
  stretch), never to illustrate what daily rates can't show (slippage, spreads, fills, sizing, psychology), so most
  Reels have none. To give it such slides, the planner's topics (`src/instagram/taxonomy.ts`, version 2) include
  lessons about how far pairs really move (leverage on a real-sized move, a stop sized for the pair's moves, a
  pair going the wrong way for months). The planner has no rates, so its slides never quote real past rates or moves
  from memory, only illustrative numbers; the Reel's chart adds the real ones. The script picks the pair, the period and what it says the pair did (`up`, `down` or `range`); the
  code fetches the rates when the Reel is planned and again on every preview, re-preview, publish and go-live
  check. FRED's terms don't allow storing its data for this use, so the rates live in memory for one run only and
  are never written to the calendar (`calendarJson` drops them). What's saved is the pair, the period and a
  `vintage`: the day the rates were first fetched. Every later run fetches them as FRED published them that day
  (ALFRED's real-time period), so a revision can't change a Reel after its preview; a vintage that can't hold the
  period (less than 10 days after its end, FRED's publishing lag, or a date in the future) is set to today again,
  and the caption's citation is re-dated to match. A period ending less than 10 days ago is refused (QA and the
  fetch), since no vintage could hold it yet.
  Before fetching, the code checks through FRED's API that the series is still tagged "Public Domain: Citation
  Requested" and refuses any other (FRED requires the source's permission for those). Requests are paced under
  FRED's 2 a second. The rates are checked against both the trend and what any scene or the caption says the pair
  did ("EUR/USD climbed" when it fell is held; "didn't rise" and "a lower high" aren't read as claims). Up or down
  means a net move of at least 1% and at least a sixth of the low-to-high swing; a range means a net move within a
  third of the swing, or under 1%. A wrong trend, or rates that couldn't be fetched (FRED is retried), sends the
  script back with the real figures. The chart shows the first and last rate, the % move and the biggest daily
  move, and the voice may quote those; it never forecasts. The chart carries its source, and the caption ends
  with a citation in FRED's format (source, series title and ID, "retrieved from FRED, Federal Reserve Bank of St.
  Louis", the series URL and the vintage date) and FRED's "not endorsed or certified" notice, which the
  tool also logs whenever it fetches. If FRED is unreachable at publish time the chart can't be drawn, so the
  Reel's fingerprint changes and it's re-previewed rather than posted unchecked. Without `FRED_API_KEY` the script
  isn't offered market charts.
- **Backgrounds** (`src/instagram/reel-art.ts`): two AI photos from Nano Banana 2.1 (`gemini-nano-banana-2.1`,
  Gemini Interactions API, about $0.05 each). The script describes each in a sentence (`reel.art.hook` behind scene 1
  and the cover, `reel.art.rest` behind every other scene); the code adds the look (dark, moody, navy and teal, no
  text, numbers, charts, screens, logos or faces) and lays them under a dark scrim, darker behind the figures. Like
  the voice, an image is made once, when a take is recorded, kept (`madeFrom` = the prompt it was made from; R2 on
  live runs) and reused until its description changes; the descriptions are in the fingerprint. `reelIssues` holds a
  description that asks for text, numbers or charts. With no `GEMINI_API_KEY`, or if a picture can't be made, the
  Reel keeps the plain brand background and the review email says why. Every image carries Google's SynthID mark.
- **What you review is what ships**: a voice never reads a line the same way twice, so the Sunday run records the
  Reel once, uploads it to R2 and the email links to that exact video. The publisher posts that take. Editing the
  script (`reel.scenes[].say` or `cards`), the slides it shows or the look makes a new take: you get a fresh preview
  with the new video, and it waits 3 hours, like any other change.
- **Music and sound effects** (`src/instagram/reel-sound.ts`): a fixed kit in `assets/reel-audio/`, listed in
  `kit.json` (`music`: tracks with an id, file and how they were made; `sfx`: `whoosh`, `pop`, `hit`, `tick`). Each Reel gets
  one track, picked from the carousel it was made from. The bed is levelled to -27 LUFS and ducks about 8 dB
  under the voice. Effects land on the picture's beats: a whoosh into each new scene, a pop as each figure card
  appears, ticks as a big number counts up, and a hit as it lands. The hook gets none. Each whoosh starts early so
  its peak lands on the cut. The ticks follow the number on screen: about 12 steps of the roll, quick at first and
  spreading out into the landing, at least 60 ms apart, and only when the shown value changes (so "3x" ticks
  three times; "2:1" doesn't count, so it doesn't tick).
  The effects are made from scratch with ffmpeg (`npm run ig:sfx`, recipes in `src/instagram/reel-sfx.ts`): no samples
  or licences, the same bytes every run, and kit.json keeps any music listed. The music beds come from Google's Lyria
  (`lyria-3.5`) through the Gemini API (`npm run ig:music`, styles in `src/instagram/reel-music.ts`): three beds
  (`focus`, `drive`, `lift`), each about 60 seconds, instrumental and steady so they sit under the voice. It needs
  `GEMINI_API_KEY` from a Google Cloud project with billing (Lyria has no free tier; about $0.08 a bed), and runs
  locally, not in CI. A bed already in the kit is never made again unless you pass `--force <id>`, because each call
  costs money and gives a different take. Listen to each bed before committing it: the model can add vocals.
  Every bed carries Google's inaudible SynthID watermark. With no music the bed is skipped, and with no kit at all
  Reels are voice only.
- **Sound library**: sounds made ahead for future use, which change nothing in today's Reels. Five more beds are
  in `kit.json` with `active: false`: `calm` (felt piano), `grit` (boom-bap), `pulse` (synthwave), `bounce` (light
  house) and `tense` (dark minimal). They're never picked until you set them active, and that changes which bed some
  Reels get, so those make new takes. Seven more effects are in `assets/reel-audio/sfx-library/`, listed under
  `sfxLibrary` and made by `npm run ig:sfx`: `click`, `ding` (call to action), `riser` (before a reveal), `drop`
  (a fall), `glitch`, `shimmer` (a highlight) and `tension` (a low drone). Each is peak-normalized and
  comes out the same every run. To use one, add a kind to `SfxKind` and a cue in `reelSoundCues`. A kit change counts in the fingerprint, so it makes new takes. Instagram's own
  music library can't be added through the API.
- **Results**: Reels report reach, saves, shares, likes, comments and watch time, but not follows or profile
  visits; the planner sees them labelled as Reels.

To veto a Reel, set its `"status"` to `"skipped"` like any post. To fix a line, edit `reel.scenes[].say`.

## Discovery Reels

Every week, besides Friday's Reel, the planner writes a **discovery Reel**: made for people who have never seen the
account, and published on Sunday at 13:00 UTC (`src/instagram/discovery.ts`).

- **Normal or trial**: under 200 followers, or if the count can't be read when the week is planned, it's a normal
  Reel, which followers see too. From 200 it's planned as an Instagram **trial Reel**
  (`src/instagram/trial-eligibility.ts`). The preview email says which. The next two points are about trial Reels.
- **Who sees it**: a trial Reel is a normal Reel on the account, shown to non-followers first. It doesn't go to
  followers' feeds at first. It's a post, not a message: nothing is sent to anyone's inbox.
- **Graduation**: published with `trial_params: {"graduation_strategy": "SS_PERFORMANCE"}`, so Instagram shares it
  with followers by itself if it performs well with non-followers. `MANUAL` (share it yourself in the Instagram app)
  is the other option: set `"discovery": {"graduation": "MANUAL"}` on the post, which sends a fresh preview. Like
  other Reels it also sends `share_to_feed: true`, so a graduated Reel can show in the Feed tab as well as Reels.
  Checked against Meta's IG User Media reference and Content Publishing guide (v27.0) on 30 Nov 2026. They don't say
  how long a trial runs before it graduates, or name any limit on who can post one.
- **Content**: there's no carousel behind it. One model call writes its slides (4-7, cover first, cta last; no app
  screens) and its script together, for a cold viewer: a hook in the first scene, one lesson, worked numbers, and a
  follow ask naming the weekly series for its pillar ("Follow @zenlot_app for more Survival Maths"). It never names
  Zenlot. It gets every check a Reel gets (font, brand, maths, market events, numbers only from the slides), plus its
  own (`discoveryRuleIssues`). One retry, then a Reel that still breaks a rule is held like any post. It may ask for
  the same animated charts and photo backgrounds as the weekly Reel (`chartAndArtGuide` in `reel-script.ts`).
- **Market charts**: only for an idea marked `"market": true` (a lesson about how a pair really moved), and only
  with `FRED_API_KEY`. Then its rates are fetched, checked against what the voice and caption say, and credited in
  the caption, exactly as for the weekly Reel; the retry is told the real figures. Any other discovery Reel that
  draws one is sent back. Without a key, a market idea is still made, with no market chart, and the email says so.
- **Topics**: the next unused idea in `content/instagram/discovery-ideas.json`, in file order. The five risk and
  discipline ideas alternate with three price-movement ones (`"market": true`). Add ideas at the end;
  never change an id once used. An idea is used once a discovery Reel is made from it, unless you skip that Reel by
  hand or it's missed (then it comes back next week). When the list runs out, the planner picks a topic and the plan email says so.
- **More a week**: each entry in `DISCOVERY_SLOTS` (`src/instagram/calendar.ts`) is one discovery Reel a week. To post
  two, add a second day, e.g. `{ day: 'wed', hourUtc: 18 }`. Use a day and time with no other post: the post id is
  `<week>-<day>`, and the planner skips a slot whose day already has a post.
- **Results**: listed apart from the weekly Reels in the planner's summary, and only compared with each other.
  Not yet confirmed from a live post: whether Meta's insights show non-follower reach or the trial's graduation.

## Running locally

```bash
npm run ig:preview                 # render the built-in sample posts → out/instagram/sample
npm run ig:preview -- 2026-W48     # render a saved week
npm run ig:plan                    # plan next week (DRY_RUN=true writes the email to out/…/preview.html)
DRY_RUN=true npm run ig:publish -- --now 2026-11-23T13:07:00Z   # simulate a publish run
```

A dry run that reaches a Reel records its voice (OpenAI) and needs ffmpeg: `brew install ffmpeg`, or point
`FFMPEG_PATH` at a binary. The video lands in `out/instagram/<week>/`.

## One-time setup

### 1. Instagram account + Meta app (≈20 min)

Meta now sets new apps up with **Instagram API with Unified Login**. It gives a system-user token that
**never expires**, and calls go to `graph.facebook.com`. The code detects the token type automatically.
Older Instagram Login tokens (`IG…`, 60 days) still work too.

1. Make sure @zenlot_app is a **public Professional** account (Business or Creator).
2. <https://developers.facebook.com/apps> → **Create App** → use case: under **Content management**, choose
   **Manage messaging & content on Instagram** → finish the wizard.
3. In the use case, open **API setup with Unified login**. Connect a **business portfolio** (create one named "Zenlot" if needed).
4. **Roles:** add @zenlot_app with the **Instagram Tester** role, then accept the invite at
   instagram.com/accounts/manage_access/ → **Tester invites**.
5. **Step 1 – Configure your app:** **Create new configuration** with asset @zenlot_app and permissions
   `instagram_basic`, `instagram_content_publish`, `instagram_manage_insights`, `instagram_manage_comments`.
   If `instagram_manage_insights` is missing, add it first under **Permissions and features**.
   Select the configuration and save `https://info.zenlot.net/` as the redirect URL (it isn't used).
6. **Step 2 – Generate access tokens:** **Generate token** next to zenlot_app. Put it in `.env` as `IG_ACCESS_TOKEN`,
   and the number under the account name as `IG_USER_ID`.
7. Check it with `npm run ig:whoami`. It shows the account, the API host, and whether publishing is allowed.

Skip webhooks, business login and App Review. They're only needed to manage other people's accounts.

### 2. Cloudflare R2 (≈5 min)

1. Cloudflare dashboard → **R2** → **Create bucket** → name `zenlot-social`.
2. Bucket → **Settings → Public access**: either connect a custom domain (e.g. `social.zenlot.net`, recommended)
   or enable the `r2.dev` subdomain. Note the public URL.
3. R2 → **Manage API tokens** → **Create API token** → permission **Object Read & Write**, scoped to `zenlot-social`.
   Note the **Access Key ID**, **Secret Access Key**, and your **Account ID**.

### 3. GitHub repository settings

**Settings → Secrets and variables → Actions**

Secrets:

| Name | Value |
|---|---|
| `IG_USER_ID` | Instagram user ID from step 1 |
| `IG_ACCESS_TOKEN` | Instagram token from step 1 |
| `R2_ACCOUNT_ID` / `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` | from step 2 |
| `GH_SECRETS_TOKEN` | *(only for 60-day `IG…` tokens)* fine-grained PAT with **Secrets: Read and write** so the workflow can refresh the token weekly. Not needed for Unified Login system-user tokens, which never expire. |
| `SAFETY_BACKUP_EMAIL` | *(optional)* also gets the comment digest while `OWNER_AWAY` is `true` |
| `RADAR_COMPETITOR_NAMES` | *(optional)* comma-separated names kept out of saved plans |
| `XAI_API_KEY` | xAI Grok key, the second backup LLM (from console.x.ai) |
| `GEMINI_API_KEY` | *(optional)* Gemini API key (aistudio.google.com) for the Reels' caption timing and photo backgrounds; without it captions only roughly follow the voice and Reels use the plain brand background |
| `FRED_API_KEY` | *(optional)* your own free FRED API key (fred.stlouisfed.org, My Account → API Keys), per FRED's terms, for the Reels' market charts; without it Reels don't use them |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `SMTP_*`, `EMAIL_*` | already used by the other agents |

Variables:

| Name | Value |
|---|---|
| `R2_PUBLIC_BASE_URL` | e.g. `https://social.zenlot.net` |
| `R2_BUCKET` | `zenlot-social` |
| `IG_HANDLE` | the account handle shown on every slide, e.g. `@zenlot_app` |
| `EMAIL_TIME_ZONE` | optional: time zone for the times in the review emails, e.g. `Europe/London`. Default `America/Toronto` |
| `OWNER_AWAY` | `true` while you're away: nothing publishes, the comment digest continues ([INCIDENTS.md](INCIDENTS.md)) |
| `IG_LIVE` | `true` to actually publish. **Leave unset until you've reviewed a dry run.** |

### 4. Go live

Follow [GO-LIVE.md](GO-LIVE.md): run the `golive-check` job, clear every ❌, record the manual steps in
`content/go-live.json`, then set the `IG_LIVE` variable to `true`.

## LLM failover

Every agent uses the same chain (`src/services/llm-providers.ts`): **OpenAI → Claude → xAI Grok**.
Providers without a key are skipped. Each hop is logged as `[LLM_FALLBACK]` in the Action logs.

| Job | OpenAI (primary) | Claude (backup) |
|---|---|---|
| Week plan, Reel and discovery scripts | GPT-6.2 Sol (`OPENAI_MODEL_WRITING`) | Opus 5.5, schema-enforced output |
| Posts, Reddit replies, comment triage, pain-point analysis | GPT-6.1 Terra (`OPENAI_MODEL`) | Sonnet 5.5, low effort |
| Search queries, scores | GPT-6 Luna (`OPENAI_MODEL_SIMPLE`) | Haiku 5.5, low effort |

The OpenAI model IDs default to `gpt-6.2-sol`, `gpt-6.1-terra` and `gpt-6-luna`; set the variables above to
change them. OpenAI and Grok return JSON that is validated against the same schema before it is accepted.

Product facts used by every prompt live in `src/config/zenlot.ts` (from info.zenlot.net). Update it when the app changes.

## Costs

- GPT-6.2 Sol ($2 / $10 per 1M tokens): one planning call per week (~3k in / ~10k out tokens): well under $1/month.
- R2: free tier (10 GB storage, no egress fees). About 25 images/week ≈ 5 MB.
- GitHub Actions: about 22 short runs/week. Plan and publish runs install ffmpeg (about a minute) when the image lacks it.
- Reels: one voice recording a week (about 150 words) plus its word timings and the script call: a few cents a week.
  About 9 MB of video per Reel in R2.
- Reel backgrounds: two Nano Banana images per new script, about $0.10 a week (none for a re-take).
