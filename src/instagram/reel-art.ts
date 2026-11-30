import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { env } from '../config/env';
import { storageService } from '../services/storage.service';
import type { CalendarPost, ReelImage } from './types';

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

export const ART_MODEL = 'gemini-nano-banana-2.1';
const API = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const API_REVISION = '2026-05-20';
const ART_TIMEOUT_MS = 180_000;
const W = 1080;
const H = 1920;

export type ArtRole = 'hook' | 'rest';
export const ART_ROLES: ArtRole[] = ['hook', 'rest'];

/** The look and the rules every background gets, whatever the script asked for. */
export const ART_STYLE =
  'Cinematic vertical photograph, real-looking, shallow depth of field, soft focus, low-key moody light, deep navy and ' +
  'teal tones with a few warm highlights. Calm composition with plenty of dark, empty space for text to sit on. ' +
  'Absolutely no text, letters, numbers, charts, graphs, candlesticks or readable screens anywhere, and no logos or ' +
  'brand marks on anything (devices, cups, clothing); ' +
  'no recognisable people or faces.';

/** The calm background sits behind charts and figures, so it's asked to be quieter still. */
const REST_STYLE = ' Very simple and uncluttered, dim and even, nothing that draws the eye.';

export const artPrompt = (prompt: string, role: ArtRole) => `${prompt.trim().replace(/\.?$/, '.')} ${ART_STYLE}${role === 'rest' ? REST_STYLE : ''}`;

/** Words that ask for exactly what a background must never show. */
const BANNED = /\b(text|caption|words?|letters?|numbers?|digits?|charts?|graphs?|candlesticks?|logos?|brands?|signs?|screens? (?:show|display)|ticker|price|percent)\b|\d|%|["“”]/i;

/** Problems with the script's background descriptions (they're prompts, never shown, but they must ask for a picture). */
export function artIssues(art: { hook?: string; rest?: string } | undefined): string[] {
  if (!art) return [];
  const issues: string[] = [];
  for (const role of ART_ROLES) {
    const p = (art[role] ?? '').trim();
    if (!p) continue; // none asked for: that scene keeps the brand background
    if (p.length > 300) issues.push(`Reel ${role} background: describe it in one sentence (under 300 characters)`);
    const hit = BANNED.exec(p);
    if (hit) issues.push(`Reel ${role} background asks for "${hit[0]}": backgrounds are a place or a moment, never text, numbers, charts or screens`);
  }
  return issues;
}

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
const kept = (img: ReelImage) => img.madeFrom === img.prompt;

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

export type ReelBackdrops = Partial<Record<ArtRole, string>>;

/**
 * The Reel's backgrounds as data URIs, for its frames and cover. With `make`, used only when a new take is being
 * recorded, any image whose prompt has changed (or was never made) is made now, saved, uploaded on live runs, and
 * recorded on post.reel.art. Without it, only kept images are used, so a kept take's cover matches its video.
 * Never throws: a background that can't be made is left out and noted.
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
      out[role] = dataUri(have);
      continue;
    }
    if (!opts.make) continue;
    const key = opts.key ?? env.GEMINI_API_KEY;
    if (!key) {
      img.note = 'no GEMINI_API_KEY, so the plain brand background was used';
      continue;
    }
    try {
      console.log(`  🖼  Making the Reel's ${role} background...`);
      const jpeg = fitImage(await makeImage(img.prompt, role, key, fetchFn));
      // Uploaded first: it's only recorded as kept once it's everywhere a later run will look for it, so a take
      // recorded without it (the upload failed) never gets a cover with it.
      let url: string | undefined;
      if (opts.live) {
        const sha = crypto.createHash('sha256').update(jpeg).digest('hex').slice(0, 12);
        url = await storageService.upload(`instagram/${week}/${post.id}/reel-art-${role}-${sha}.jpg`, jpeg, 'image/jpeg');
      }
      const file = path.join('out', 'instagram', week, `${post.id}-art-${role}.jpg`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, jpeg);
      Object.assign(img, { file, madeFrom: img.prompt, url });
      if (!url) delete img.url;
      delete img.note;
      out[role] = dataUri(jpeg);
    } catch (err) {
      for (const k of ['file', 'madeFrom', 'url'] as const) delete img[k];
      img.note = `couldn't be made (${err instanceof Error ? err.message : String(err)}), so the plain brand background was used`;
      console.warn(`  [Reel] ${role} background ${img.note}`);
    }
  }
  return out;
}

/** The scene's background: the hook image behind the first scene, the shared one behind the rest. */
export const backdropFor = (backdrops: ReelBackdrops, index: number): string | undefined => (index === 0 ? backdrops.hook : backdrops.rest);
