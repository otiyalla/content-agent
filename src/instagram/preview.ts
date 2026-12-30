import path from 'path';
import { env } from '../config/env';
import { emailService } from '../services/email.service';
import { postAltTexts } from './alt-text';
import { refreshMarketData } from './market-data';
import { qaPost } from './qa';
import { renderHash, renderPost } from './renderer';
import { ensureReelVideo } from './reel';
import { madeFromPrompt } from './reel-art-rules';
import { sceneChart } from './reel-chart';
import type { CalendarPost, ReelScene } from './types';

// HTML for one post in a review email (the Sunday plan and change notices).

export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export type Attachment = { filename: string; content: Buffer; cid: string };

// The layout is tables with inline styles because mail apps (Gmail, Outlook) drop stylesheets, flexbox and grid.
const INK = '#0b1b2b';
const TEXT = '#1d2b37';
const MUTED = '#5b6b79';
const TEAL = '#0f766e';
const RED = '#b91c1c';
const FONT = 'font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif';
const TABLE = 'role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%"';

const plain = (s: string) => s.replace(/\*\*/g, '');
const lines = (s: string) => esc(s).replace(/\r?\n/g, '<br>');
const parts = (iso: string, o: Intl.DateTimeFormatOptions, locale = 'en-GB') => new Intl.DateTimeFormat(locale, { timeZone: env.EMAIL_TIME_ZONE, ...o }).format(new Date(iso));
const clock = (iso: string) => parts(iso, { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }, 'en-US');
const utcClock = (iso: string) => `${new Date(iso).toISOString().slice(11, 16)} UTC`;
/** "Friday 1 January, 8:00 AM EST (13:00 UTC)". The calendar file is in UTC, so both are shown. */
export const slotLabel = (iso: string) => (/UTC$/.test(clock(iso)) ? `${parts(iso, { weekday: 'long', day: 'numeric', month: 'long' })}, ${utcClock(iso)}` : `${parts(iso, { weekday: 'long', day: 'numeric', month: 'long' })}, ${clock(iso)} (${utcClock(iso)})`);

const headline = (post: CalendarPost) => plain(post.slides[0]?.title ?? '') || post.topic;
const kindLabel = (post: CalendarPost) =>
  post.reel ? `${post.discovery ? 'Discovery Reel' : 'Reel'}${post.reel.video ? ` · ${Math.round(post.reel.video.seconds)}s` : ''}` : post.slides.length > 1 ? `Carousel · ${post.slides.length} slides` : 'Single image';

const button = (href: string, label: string, primary = false) =>
  `<a href="${esc(href)}" style="display:inline-block;padding:11px 18px;border-radius:8px;font-size:15px;font-weight:600;text-decoration:none;${primary ? `background:${TEAL};color:#ffffff;border:1px solid ${TEAL}` : `background:#ffffff;color:${TEAL};border:1px solid #99c9c4`}">${label}</a>`;
const label = (text: string) => `<div style="font-size:13px;font-weight:600;color:${MUTED};margin:20px 0 6px">${text}</div>`;
const card = (html: string, first = false) => `<table ${TABLE} style="background:#ffffff;border-radius:14px;margin-top:${first ? 0 : 16}px"><tr><td style="padding:22px 20px">${html}</td></tr></table>`;
const box = (html: string, tone: 'red' | 'amber') =>
  `<div style="background:${tone === 'red' ? '#fef2f2' : '#fffbeb'};border:1px solid ${tone === 'red' ? '#fca5a5' : '#fde68a'};color:${tone === 'red' ? '#991b1b' : TEXT};padding:10px 12px;border-radius:8px;font-size:14px;line-height:1.5;margin:0 0 16px">${html}</div>`;
const heading = (text: string) => `<div style="font-size:26px;line-height:1.2;font-weight:700;color:${INK}">${text}</div>`;

/** The page every review email sits on: a grey background with a 640px column of white cards. */
function page(cards: string): string {
  return `<table ${TABLE} style="background:#eef2f4;${FONT}"><tr><td align="center" style="padding:16px 10px"><table ${TABLE} style="max-width:640px;text-align:left"><tr><td>${cards}</td></tr></table></td></tr></table>`;
}

function slidesHtml(post: CalendarPost, cids: string[]): string {
  const alts = post.reel ? [`Cover of the Reel ${post.id}`] : postAltTexts(post);
  const img = (i: number, width: number, css: string) => `<img src="cid:${cids[i]}" width="${width}" style="display:block;height:auto;border-radius:10px;${css}" alt="${esc(alts[i] ?? `slide ${i + 1}`)}">`;
  if (!cids.length) return '';
  if (post.reel) {
    const v = post.reel.video;
    const watch = v?.url
      ? `<div style="font-size:15px;line-height:1.5;color:${TEXT};margin-bottom:14px">This is the exact video that will be published.</div>${button(v.url, '&#9654; Watch the Reel', true)}`
      : `<div style="font-size:14px;line-height:1.5;color:#92400e">${v?.file ? `Dry run: the video is in this run's preview artifact as <code>${esc(v.file)}</code>, not uploaded.` : 'The video has not been made yet.'}</div>`;
    return `<table ${TABLE}><tr><td width="42%" valign="top">${img(0, 250, 'width:100%')}</td><td valign="middle" style="padding-left:18px">${watch}</td></tr></table>`;
  }
  if (cids.length === 1) return img(0, 360, 'width:62%');
  const rows: string[] = [];
  for (let i = 0; i < cids.length; i += 2) {
    rows.push(`<tr><td width="50%" valign="top" style="padding:0 5px 10px 0">${img(i, 295, 'width:100%')}</td><td width="50%" valign="top" style="padding:0 0 10px 5px">${i + 1 < cids.length ? img(i + 1, 295, 'width:100%') : ''}</td></tr>`);
  }
  return `<table ${TABLE}>${rows.join('')}</table>`;
}

/** One post as a card. `images` are added to `attachments` and shown inline; `blocking` is why it won't publish. */
export function postSectionHtml(post: CalendarPost, images: Buffer[], attachments: Attachment[], blocking: string[], edit: string | null = null): string {
  const cids = images.map((content, i) => {
    const cid = `${post.id}-${i + 1}`;
    attachments.push({ filename: `${cid}.jpg`, content, cid });
    return cid;
  });
  const file = `<code>${esc(post.id)}</code>`;
  const where = edit ? 'the calendar file' : `<code>content/instagram/calendar/${esc(post.id.slice(0, 8))}.json</code>`;
  return card(`<div style="font-size:14px;line-height:1.4;color:${MUTED}"><b style="color:${TEAL}">${slotLabel(post.scheduledAt)}</b> · ${kindLabel(post)}</div>
<div style="font-size:21px;line-height:1.25;font-weight:700;color:${INK};margin:5px 0 16px">${esc(headline(post))}</div>
${blocking.length ? box(`<b>Won't publish until fixed:</b> ${blocking.map(esc).join('; ')}`, 'red') : ''}${slidesHtml(post, cids)}${post.reel ? reelHtml(post) : ''}
${label('Caption')}<div style="font-size:15px;line-height:1.55;color:${TEXT}">${lines(post.caption.trim())}</div>
<div style="font-size:14px;line-height:1.5;color:${TEAL};margin-top:10px">${post.hashtags.map((t) => `#${esc(t)}`).join(' ')}</div>
${post.rationale ? `<div style="font-size:14px;line-height:1.5;color:${MUTED};margin-top:16px"><b>Why this post:</b> ${esc(post.rationale)}</div>` : ''}
${edit ? `<div style="margin-top:20px">${button(edit, 'Edit or skip this post')}</div>` : ''}
<div style="font-size:13px;line-height:1.5;color:${MUTED};margin-top:10px">${
    blocking.length ? `In ${where}, find ${file}, fix it and set its <code>"status"</code> to <code>"scheduled"</code>.` : `To stop it, find ${file} in ${where} and set its <code>"status"</code> to <code>"skipped"</code>.`
  }</div>`);
}

/** A post in the Sunday email. `error` is set when it couldn't be drawn. */
export interface PlanEntry {
  post: CalendarPost;
  images: Buffer[];
  blocking: string[];
  error?: string;
}

/** The Sunday email: whether anything needs doing, the week at a glance, then a card for each post in date order. */
export function planEmailHtml(o: { dates: string; theme: string; account: string; entries: PlanEntry[]; warnings: string[]; missing: string[]; edit: string | null }, attachments: Attachment[]): string {
  const entries = [...o.entries].sort((a, b) => a.post.scheduledAt.localeCompare(b.post.scheduledAt));
  const stopped = (e: PlanEntry) => e.blocking.length > 0 || e.error !== undefined;
  const bad = entries.filter(stopped).length;
  const ready = entries.length - bad;
  const reasons = (e: PlanEntry) => (e.error === undefined ? e.blocking : [...e.blocking, `it could not be drawn (${e.error})`]);
  const cards = entries.map((e) => postSectionHtml(e.post, e.error === undefined ? e.images : [], attachments, reasons(e), o.edit));
  const times = new Set(entries.map((e) => `${clock(e.post.scheduledAt)}|${utcClock(e.post.scheduledAt)}`));
  const [local, utc] = [...times][0]?.split('|') ?? [];
  const when = times.size === 1 ? `at ${local}${/UTC$/.test(local) ? '' : ` (${utc})`}` : 'at the times shown below';
  const status = bad
    ? `<b style="color:${RED}">${bad} of ${entries.length} posts won't publish until you fix ${bad === 1 ? 'it' : 'them'}.</b>${ready ? ` The other ${ready === 1 ? 'one publishes by itself' : `${ready} publish by themselves`} ${when}.` : ''}`
    : `<b style="color:${TEAL}">All ${entries.length} posts are ready.</b> They publish by themselves ${when}. You only need to act if you want to change or stop one.`;
  const glance = entries
    .map((e, i) => {
      const line = i ? 'border-top:1px solid #e8edf0;' : '';
      const thumb = e.error === undefined && e.images.length ? `<img src="cid:${e.post.id}-1" width="44" style="display:block;width:44px;height:auto;border-radius:5px" alt="">` : '';
      return `<tr><td width="52" valign="middle" style="padding:10px 0;${line}">${thumb}</td><td valign="middle" style="padding:10px 8px;${line}"><div style="font-size:15px;line-height:1.3;font-weight:600;color:${INK}">${esc(headline(e.post))}</div><div style="font-size:13px;line-height:1.4;color:${MUTED};margin-top:3px">${parts(e.post.scheduledAt, { weekday: 'short', day: 'numeric', month: 'short' })} · ${kindLabel(e.post)}</div>${stopped(e) ? `<div style="font-size:13px;line-height:1.4;color:${RED};margin-top:3px"><b>Won't publish:</b> ${reasons(e).map(esc).join('; ')}</div>` : ''}</td></tr>`;
    })
    .join('');
  const top = card(
    `${heading(`Your Instagram week, ${esc(o.dates)}`)}
<div style="font-size:16px;line-height:1.5;color:${TEXT};margin:8px 0 16px">${status}</div>
${o.missing.length ? box(`<b>The week is incomplete:</b> ${o.missing.map(esc).join('; ')}`, 'red') : ''}<table ${TABLE}>${glance}</table>
${o.warnings.length ? `<div style="height:14px"></div>${box(`<b>Worth a look</b> (these don't stop anything):<ul style="margin:6px 0 0;padding-left:20px">${o.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>`, 'amber')}` : ''}
<div style="font-size:14px;line-height:1.5;color:${MUTED};margin-top:14px">If you edit a post, you'll get a new preview and it waits 3 hours before publishing.</div>
<div style="font-size:14px;line-height:1.5;color:${MUTED};margin-top:8px"><b>Theme:</b> ${esc(o.theme)}${o.account ? `<br>${esc(o.account)}` : ''}</div>`,
    true,
  );
  return page(top + cards.join(''));
}

/** The generated backgrounds: what each was asked for, a link to it, or why the plain background was used. */
function artNote(reel: NonNullable<CalendarPost['reel']>): string {
  const art = reel.art;
  if (!art) return '';
  const rows = (['hook', 'rest'] as const)
    .filter((role) => art[role]?.prompt.trim())
    .map((role) => {
      const img = art[role];
      const name = role === 'hook' ? 'Hook and cover' : 'Every other scene';
      const made = madeFromPrompt(img) ? (img.url ? ` <a href="${esc(img.url)}">view</a>` : ' (made on this run, not uploaded)') : '';
      const note = img.note ? ` <span style="color:#92400e">${esc(img.note)}</span>` : '';
      return `<li><b>${name}:</b> ${esc(img.prompt)}${made}${note}</li>`;
    });
  return rows.length
    ? `${label('Backgrounds (AI-generated photos, behind a dark scrim)')}<ul style="font-size:13px;line-height:1.5;color:${MUTED};margin:0;padding-left:20px">${rows.join('')}</ul>`
    : '';
}

/** What a scene's chart draws, in a few words, so the reviewer knows to check it. */
function chartNote(scene: ReelScene): string {
  const c = sceneChart(scene);
  if (!c) return '';
  const what =
    c.kind === 'streak' ? `${c.trades} losses at ${c.risks.map((r) => `${r}%`).join(' and ')} risk`
    : c.kind === 'recovery' ? `recovery from ${c.losses.map((l) => `${l}%`).join(', ')} losses`
    : c.kind === 'compare' ? c.bars.map((b) => `${b.label} ${b.value}`).join(' vs ')
    : c.kind === 'market' ? `${c.pair} from ${c.from} to ${c.to}, said to go ${c.trend} (real rates, Federal Reserve H.10 via FRED)`
    : `${c.trades} trades at ${c.winRate}% wins, ${c.reward}R, ${c.risks[0]}% risk`;
  return `, chart (${c.kind}): ${esc(what)}`;
}

/** Under a Reel's cover: who sees it, its backgrounds, and its script, so the voiceover can be checked line by line. */
function reelHtml(post: CalendarPost): string {
  const reel = post.reel!;
  const says = reel.scenes
    .map((s, i) => {
      const cards = s.cards?.length ? ` · cards: ${s.cards.map((c) => `${esc(c.label)} ${esc(c.value)}`).join(' · ')}` : '';
      return `<div style="font-size:15px;line-height:1.5;color:${TEXT};margin-bottom:8px">${i + 1}. ${esc(s.say)}<div style="font-size:13px;color:${MUTED}">Slide ${s.slide + 1}${cards}${chartNote(s)}</div></div>`;
    })
    .join('');
  const audience = !post.discovery
    ? ''
    : post.discovery.graduation
      ? `<b>Trial Reel:</b> shown to people who don't follow us first. ${post.discovery.graduation === 'SS_PERFORMANCE' ? 'Instagram shares it with followers by itself if it performs well.' : 'It reaches followers only if someone shares it to them in the Instagram app.'}`
      : `<b>Discovery Reel:</b> made for people who don't follow us yet. It publishes as a normal Reel, so followers can see it too.`;
  return `${audience ? `<div style="font-size:14px;line-height:1.5;color:${TEXT};margin-top:16px">${audience}</div>` : ''}
${label('What the voice says (also the on-screen captions)')}${says}
<div style="font-size:13px;line-height:1.5;color:${MUTED}">Published with Instagram's "AI info" label because the voice is AI.</div>${artNote(reel)}`;
}

/** What a post looks like in a review email: a carousel's slides, or a Reel's cover (making its video if needed). */
export async function previewImages(week: string, post: CalendarPost): Promise<Buffer[]> {
  if (!post.reel) return renderPost(post);
  const { cover } = await ensureReelVideo(week, post, await renderHash(post));
  return [cover];
}

export function editLink(week: string): string | null {
  const server = process.env.GITHUB_SERVER_URL;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!server || !repo) return null;
  return `${server}/${repo}/edit/${process.env.GITHUB_REF_NAME || 'main'}/content/instagram/calendar/${week}.json`;
}

/** Link to a file in the repository, when running on GitHub. */
export function repoLink(file: string): string | null {
  const server = process.env.GITHUB_SERVER_URL;
  const repo = process.env.GITHUB_REPOSITORY;
  return server && repo ? `${server}/${repo}/blob/${process.env.GITHUB_REF_NAME || 'main'}/${file}` : null;
}

/** Emails a preview of a post that changed after the last preview, or was never previewed. Throws if the email couldn't be sent. */
export async function sendChangePreview(week: string, post: CalendarPost, publishAfter: Date, reason = 'it changed since the last preview'): Promise<void> {
  // A hand-edited market chart gets the rates for its new pair or period first, so the take and the checks draw them.
  await refreshMarketData(post);
  // For a Reel this records a new take if the script or frames changed; the email links to that exact video.
  const images = await previewImages(week, post);
  const qa = await qaPost(post);
  const attachments: Attachment[] = [];
  const section = postSectionHtml(post, images, attachments, qa.blocking, editLink(week));
  const after = slotLabel(publishAfter.toISOString());
  const first = !post.previewHash;
  const html = page(
    card(
      `${heading(first ? 'First preview of a scheduled post' : 'A scheduled post changed')}
<div style="font-size:16px;line-height:1.5;color:${TEXT};margin-top:8px">It needs a fresh look: ${esc(reason)}. ${
        qa.blocking.length
          ? `<b style="color:${RED}">It won't publish until it's fixed.</b>`
          : `This is exactly what will be published, at its scheduled time or the first run after <b>${esc(after)}</b>, whichever is later. You only need to act if you want to change or stop it.`
      }</div>`,
      true,
    ) + section,
  );
  const ok = await emailService.sendHtml(
    `[Zenlot IG] ${first ? 'First preview' : 'Changed after preview'}: ${post.id} publishes after ${after}`,
    html,
    attachments,
    path.join('out', 'instagram', week, `changed-${post.id}.html`),
  );
  // A preview nobody received doesn't count: callers must not mark the post as previewed.
  if (!ok) throw new Error(`preview email for ${post.id} was not sent`);
}

/** Tells the team a post didn't go out, and why. Returns false if the email failed. */
export async function sendMissedNotice(week: string, post: CalendarPost, reason: string): Promise<boolean> {
  // A hand-edited post can lack either.
  const id = String(post.id ?? '(no id)');
  return emailService.sendHtml(
    `[Zenlot IG] Not published: ${id}`,
    `<p><code>${esc(id)}</code> (${esc(String(post.topic ?? '(no topic)'))}) was not published: ${esc(reason)}.</p>
<p>To use it later, fix the cause, change its <code>"scheduledAt"</code> and set its <code>"status"</code> to <code>"scheduled"</code> in <code>content/instagram/calendar/${week}.json</code>.</p>`,
    [],
    path.join('out', 'instagram', week, `missed-${id.replace(/[^\w-]/g, '_')}.html`),
  );
}
