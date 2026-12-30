import path from 'path';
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

export function postSectionHtml(
  post: CalendarPost,
  images: Buffer[],
  attachments: Attachment[],
  blocking: string[],
  cidPrefix = post.id,
): string {
  const alts = post.reel ? [`Cover of the Reel ${post.id}`] : postAltTexts(post);
  const imgs = images
    .map((content, i) => {
      const cid = `${cidPrefix}-${i + 1}`;
      attachments.push({ filename: `${cid}.jpg`, content, cid });
      return `<img src="cid:${cid}" width="180" style="border-radius:8px;margin:0 6px 6px 0" alt="${esc(alts[i] ?? `slide ${i + 1}`)}">`;
    })
    .join('');
  const when = new Date(post.scheduledAt).toUTCString().replace(':00 GMT', ' UTC');
  const qaHtml = blocking.length
    ? `<div style="background:#fef2f2;border:1px solid #fca5a5;color:#991b1b;padding:8px 10px;border-radius:6px;font-size:13px;margin-bottom:8px"><b>Won't publish until fixed:</b> ${blocking.map(esc).join('; ')}</div>`
    : '';
  return `<div style="margin:28px 0;padding-top:16px;border-top:1px solid #e5e7eb">
<h3 style="margin:0 0 4px">${when} — ${esc(post.topic)}</h3>${qaHtml}
<div style="color:#667;font-size:13px;margin-bottom:10px">${post.pillar} · ${post.reel ? `${post.discovery ? 'Discovery ' : ''}Reel${post.reel.video ? `, ${post.reel.video.seconds}s` : ''}${post.discovery ? '' : `, made from <code>${esc(post.reel.from)}</code>`}` : post.slides.length > 1 ? `carousel, ${post.slides.length} slides` : post.slides[0].layout} · id <code>${post.id}</code></div>
<div>${imgs}</div>${post.reel ? reelHtml(post) : ''}
<pre style="white-space:pre-wrap;font-family:inherit;background:#f8fafc;padding:12px;border-radius:8px;font-size:14px">${esc(post.caption)}

${post.hashtags.map((t) => `#${t}`).join(' ')}</pre>
<div style="color:#667;font-size:12px"><b>Why:</b> ${esc(post.rationale)}</div></div>`;
}

/** What a scene's chart draws, in a few words, so the reviewer knows to check it. */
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
    ? `<div style="font-size:13px;color:#667;margin:4px 0">Backgrounds (AI-generated photos, behind a dark scrim):</div><ul style="font-size:13px;margin-top:2px">${rows.join('')}</ul>`
    : '';
}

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

/** The Reel's watch link and its script, so the voiceover can be checked line by line. */
function reelHtml(post: CalendarPost): string {
  const reel = post.reel!;
  const v = reel.video;
  const watch = v?.url
    ? `<p style="font-size:15px"><a href="${esc(v.url)}"><b>▶ Watch the Reel</b></a> (${v.seconds}s, the exact video that will be published)</p>`
    : `<p style="font-size:14px;color:#92400e">${v?.file ? `Dry run: the video is in this run's preview artifact as <code>${esc(v.file)}</code>, not uploaded.` : 'The video has not been made yet.'}</p>`;
  const lines = reel.scenes
    .map((s) => `<li><span style="color:#667">slide ${s.slide + 1}${s.cards?.length ? `, cards: ${s.cards.map((c) => `${esc(c.label)} ${esc(c.value)}`).join(' · ')}` : ''}${chartNote(s)}:</span> ${esc(s.say)}</li>`)
    .join('');
  const trial = post.discovery?.graduation
    ? `<p style="background:#eef6ff;border:1px solid #bfdbfe;padding:8px 10px;border-radius:6px;font-size:13px;margin:6px 0"><b>Trial Reel:</b> shown to people who don't follow us first. ${post.discovery.graduation === 'SS_PERFORMANCE' ? 'Instagram shares it with followers by itself if it performs well.' : 'It reaches followers only if someone shares it to them in the Instagram app.'}</p>`
    : post.discovery
    ? `<p style="background:#eef6ff;border:1px solid #bfdbfe;padding:8px 10px;border-radius:6px;font-size:13px;margin:6px 0"><b>Discovery Reel:</b> made for people who don't follow us yet. It publishes as a normal Reel, so followers can see it too.</p>`
    : '';
  return `${watch}${trial}${artNote(reel)}
<div style="font-size:13px;color:#667;margin:4px 0">Voiceover (also the on-screen captions). Published with Instagram's "AI info" label because the voice is AI.</div>
<ol style="font-size:14px;margin-top:4px">${lines}</ol>`;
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
  const section = postSectionHtml(post, images, attachments, qa.blocking);
  const after = publishAfter.toUTCString().replace(':00 GMT', ' UTC');
  const edit = editLink(week);
  const first = !post.previewHash;
  const html = `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;max-width:900px;color:#111">
<h2 style="margin-bottom:4px">${first ? 'First preview of a scheduled Instagram post' : 'A scheduled Instagram post changed'}</h2>
<p style="background:#fff7ed;border:1px solid #fed7aa;padding:10px 12px;border-radius:8px;font-size:14px">
<code>${esc(post.id)}</code> needs a fresh look: ${esc(reason)}. This is exactly what will be published,
at its scheduled time or the first run after <b>${esc(after)}</b>, whichever is later. To stop it, set its <code>"status"</code> to <code>"skipped"</code>
${edit ? `in <a href="${edit}">the calendar file</a>` : `in <code>content/instagram/calendar/${week}.json</code>`}.</p>
${section}</div>`;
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
