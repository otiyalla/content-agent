import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { env } from '../config/env';
import { storageService } from '../services/storage.service';
import { ART_MODEL, ART_ROLES, artPrompt, madeFromPrompt, type ArtRole } from './reel-art-rules';
import type { CalendarPost, ReelImage } from './types';

export { ART_MODEL, ART_ROLES, ART_STYLE, artIssues, artPrompt, type ArtRole } from './reel-art-rules';

// ---------------------------------------------------------------------------
// The Reel's generated backgrounds (Nano Banana 2.1, through the Gemini Interactions API): a striking photo
// behind the hook (and the cover), and one calm photo shared by every other scene, so the figures and charts on
// top stay easy to read. The script describes each place in a sentence; ART_STYLE adds the look and the rules.
//
// They're never text, numbers, charts or screens: the type and the maths are drawn by the renderer, on top of a
// dark scrim. Every image carries Google's invisible SynthID watermark.
//
// Like the voice, an image isn't reproducible, so the prompt goes into the Reel's fingerprint and the image is
// made once, when a take is recorded, then kept (R2 on live runs) and reused by every later take until its
// prompt changes. With no GEMINI_API_KEY, or if making one fails, the Reel keeps the plain brand background and
// the preview says why. About $0.05 an image (2K).
// ---------------------------------------------------------------------------

const API = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const API_REVISION = '2026-05-20';
const ART_TIMEOUT_MS = 180_000;
const W = 1080;
const H = 1920;

/** The image in an Interactions API answer: the model's output step, never its interim "thought" images. */
export function imageFrom(response: unknown): Buffer {
  const steps = (response as { steps?: Array<{ type?: string; content?: Array<{ type?: string; data?: string; text?: string }> }> })?.steps ?? [];
  for (const step of steps) {
    if (step.type !== 'model_output') continue;
    for (const block of step.content ?? []) if (block.type === 'image' && block.data) return Buffer.from(block.data, 'base64');
  }
  const text = steps.filter((s) => s.type === 'model_output').flatMap((s) => s.content ?? []).map((b) => b.text).filter(Boolean).join(' ');
  throw new Error(`Nano Banana returned no image${text ? `: ${text.slice(0, 200)}` : ''}`);
}

/** Makes one background: the full prompt in, a 9:16 2K JPEG out. */
export async function makeImage(prompt: string, role: ArtRole, key: string, fetchFn: typeof fetch = fetch): Promise<Buffer> {
  const res = await fetchFn(API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Api-Revision': API_REVISION, 'x-goog-api-key': key },
    body: JSON.stringify({ model: ART_MODEL, input: artPrompt(prompt, role), response_format: { type: 'image', aspect_ratio: '9:16', image_size: '2K', mime_type: 'image/jpeg' } }),
    signal: AbortSignal.timeout(ART_TIMEOUT_MS),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`Nano Banana failed (${res.status}): ${JSON.stringify((body as { error?: unknown })?.error ?? body).slice(0, 300)}`);
  return imageFrom(body);
}

/** The image cropped to the Reel's 1080x1920 frame and re-encoded small, so every frame can carry it cheaply. */
export function fitImage(data: Buffer): Buffer {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reel-art-'));
  try {
    const src = path.join(dir, 'in');
    const out = path.join(dir, 'out.jpg');
    fs.writeFileSync(src, data);
    execFileSync(env.FFMPEG_PATH || 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', src, '-vf', `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}`, '-q:v', '4', out]);
    return fs.readFileSync(out);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const dataUri = (jpeg: Buffer) => `data:image/jpeg;base64,${jpeg.toString('base64')}`;
const kept = (img: ReelImage) => madeFromPrompt(img);

/** A kept image's bytes: from this machine if it made it, else from R2. Undefined if it's not there or can't be read. */
async function keptBytes(img: ReelImage, fetchFn: typeof fetch): Promise<Buffer | undefined> {
  if (!kept(img)) return undefined;
  try {
    if (img.file && fs.existsSync(img.file)) return fs.readFileSync(img.file);
    if (!img.url) return undefined;
    const res = await fetchFn(img.url);
    return res.ok ? Buffer.from(await res.arrayBuffer()) : undefined;
  } catch {
    return undefined; // an optional background never stops a Reel
  }
}

/** Uploads a background to R2 under a content-addressed key and returns its URL. */
function uploadArt(week: string, id: string, role: ArtRole, jpeg: Buffer): Promise<string> {
  const sha = crypto.createHash('sha256').update(jpeg).digest('hex').slice(0, 12);
  return storageService.upload(`instagram/${week}/${id}/reel-art-${role}-${sha}.jpg`, jpeg, 'image/jpeg');
}

/**
 * A background the take being recorded goes without: it stops counting as kept, so an image is kept only while
 * the latest take has it (a later cover can't show a photo its video doesn't).
 */
function forget(img: ReelImage, note: string): void {
  for (const k of ['file', 'madeFrom', 'url'] as const) delete img[k];
  img.note = note;
  console.warn(`  [Reel] background ${note}`);
}

export type ReelBackdrops = Partial<Record<ArtRole, string>>;

/**
 * The Reel's backgrounds as data URIs, for its frames and cover. With `make`, used only when a new take is being
 * recorded, any image whose prompt has changed (or was never made) is made now, saved, uploaded on live runs, and
 * recorded on post.reel.art. Without it, only kept images are used, so a kept take's cover matches its video.
 * On live runs a kept image that was only made locally (a dry run) is uploaded as it's used.
 * A background that can't be made is left out and noted; the one throw is a kept take whose background can't
 * be uploaded on a live run (its video already shows it), so the run stops and retries rather than publish a
 * mismatched cover.
 */
export async function reelBackdrops(
  week: string,
  post: CalendarPost,
  opts: { make: boolean; live?: boolean; key?: string; fetchFn?: typeof fetch },
): Promise<ReelBackdrops> {
  const art = post.reel?.art;
  if (!art) return {};
  const fetchFn = opts.fetchFn ?? fetch;
  const out: ReelBackdrops = {};
  for (const role of ART_ROLES) {
    const img = art[role];
    if (!img?.prompt?.trim()) continue;
    const have = await keptBytes(img, fetchFn);
    if (have) {
      // Made on a dry run, now used live: put it on R2 too, so a later run (on a fresh runner) can draw the same cover.
      if (opts.live && !img.url) {
        try {
          img.url = await uploadArt(week, post.id, role, have);
        } catch (err) {
          // A recorded take already has this photo in it: stop (the run retries) rather than pair it with a plain cover.
          if (!opts.make) throw new Error(`couldn't upload the Reel's ${role} background: ${err instanceof Error ? err.message : String(err)}`);
          forget(img, `couldn't be uploaded (${err instanceof Error ? err.message : String(err)}), so the plain brand background was used`);
          continue;
        }
      }
      out[role] = dataUri(have);
      continue;
    }
    if (!opts.make) continue;
    const key = opts.key ?? env.GEMINI_API_KEY;
    if (!key) {
      forget(img, 'no GEMINI_API_KEY, so the plain brand background was used');
      continue;
    }
    try {
      console.log(`  🖼  Making the Reel's ${role} background...`);
      const jpeg = fitImage(await makeImage(img.prompt, role, key, fetchFn));
      // Uploaded first: it's only recorded as kept once it's everywhere a later run will look for it, so a take
      // recorded without it (the upload failed) never gets a cover with it.
      const url = opts.live ? await uploadArt(week, post.id, role, jpeg) : undefined;
      const file = path.join('out', 'instagram', week, `${post.id}-art-${role}.jpg`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, jpeg);
      Object.assign(img, { file, madeFrom: img.prompt, url });
      if (!url) delete img.url;
      delete img.note;
      out[role] = dataUri(jpeg);
    } catch (err) {
      forget(img, `couldn't be made (${err instanceof Error ? err.message : String(err)}), so the plain brand background was used`);
    }
  }
  return out;
}

/** The scene's background: the hook image behind the first scene, the shared one behind the rest. */
export const backdropFor = (backdrops: ReelBackdrops, index: number): string | undefined => (index === 0 ? backdrops.hook : backdrops.rest);
