import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { REEL_AUDIO_DIR, type KitTrack } from './reel-sound';

// ---------------------------------------------------------------------------
// The Reel's music beds, generated once with Google's Lyria through the Gemini API
// and kept in the kit (assets/reel-audio/music/, listed in kit.json). Each Reel
// gets one bed, picked from the carousel it was made from (reel-sound.ts).
//
// Generation isn't repeatable, and each call costs money (paid tier only), so a bed
// that's already in the kit is never made again unless you ask for it by id with
// --force. Every output carries Google's inaudible SynthID watermark.
//
// Beds marked active: false are a library: in the kit, but never picked for a Reel until you set them active in
// kit.json (which changes which bed some Reels get, so they make new takes).
//
// Run: npm run ig:music                 (makes any bed below that the kit doesn't have yet)
//      npm run ig:music -- --force drive  (makes that one again, replacing it)
// Needs GEMINI_API_KEY (a key on a project with billing). Listen to every bed before
// it goes out: the model can slip vocals in even when asked not to.
// ---------------------------------------------------------------------------

export const MUSIC_MODEL = 'lyria-3.5';
const API = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const API_REVISION = '2026-05-20';
const MUSIC_TIMEOUT_MS = 180_000;

/** What every bed must be: a bed under a lively voice, not a song. */
const BED_RULES =
  'Instrumental only, no vocals, no singing, no spoken words, no vocal chops. ' +
  'Background music for a short spoken-word video about trading: it sits under a voice, so keep a steady, even energy ' +
  'from start to finish, with no big build-ups, drops, breakdowns or silences, and no prominent lead melody in the ' +
  'midrange where the voice is. About 60 seconds long, ending on a clean final bar.';

export interface BedSpec {
  id: string;
  /** The style; BED_RULES is added to every one. */
  style: string;
  /** False makes it a library bed: kept in the kit but not picked for Reels until you set it active. */
  active?: boolean;
}

export const BEDS: BedSpec[] = [
  {
    id: 'focus',
    style: 'Warm, modern lo-fi electronic at 92 BPM in A minor: soft Rhodes chords, mellow rounded kick, brushed snare, gentle vinyl texture, deep sub bass. Calm, focused, quietly confident.',
  },
  {
    id: 'drive',
    style: 'Minimal modern electronic at 110 BPM in F minor: pulsing filtered synth bass, tight kick, crisp closed hi-hats, airy pad underneath. Purposeful, sharp and forward-moving, like a market open.',
  },
  {
    id: 'lift',
    style: 'Light, optimistic tech-pop instrumental at 100 BPM in D major: bright plucked synths, warm pad, clean punchy kick, claps on 2 and 4, round bass. Positive and clear without being cheesy.',
  },
  // The library: made now, used later. They stay out of rotation (active: false) so today's Reels keep their beds.
  {
    id: 'calm',
    active: false,
    style: 'Reflective ambient instrumental at 80 BPM in E-flat major: soft felt piano chords, slow warm pad, very light shaker, gentle sub bass. Patient and grounded, for talk about mindset and discipline.',
  },
  {
    id: 'grit',
    active: false,
    style: 'Dusty boom-bap lo-fi hip-hop instrumental at 88 BPM in C minor: punchy swung drums, upright bass, muted jazz guitar chords, vinyl crackle. Honest, street-smart and unpolished.',
  },
  {
    id: 'pulse',
    active: false,
    style: 'Retro synthwave instrumental at 105 BPM in B minor: arpeggiated analog synths, gated snare, driving eighth-note bass, wide warm pads. Nostalgic and energetic, like a night drive.',
  },
  {
    id: 'bounce',
    active: false,
    style: 'Light deep-house instrumental at 120 BPM in G minor: soft four-on-the-floor kick, offbeat open hats, muted chord stabs, rolling bass. Upbeat and easy, good for quick tips.',
  },
  {
    id: 'tense',
    active: false,
    style: 'Dark minimal electronic instrumental at 96 BPM in D minor: muted sixteenth-note synth bass, soft rim clicks, low cello drones, filtered noise swells kept subtle. Serious and alert, for stories about risk and losses.',
  },
];

export const bedPrompt = (bed: BedSpec) => `${bed.style} ${BED_RULES}`;

export function musicRequest(bed: BedSpec) {
  return { model: MUSIC_MODEL, input: bedPrompt(bed) };
}

/** The audio in an Interactions API response (base64 in steps[type=model_output].content[type=audio].data). */
export function audioFrom(response: unknown): { data: Buffer; mime: string } {
  const steps = (response as { steps?: { type?: string; content?: { type?: string; data?: string; mime_type?: string }[] }[] })?.steps ?? [];
  for (const step of steps) {
    if (step.type !== 'model_output') continue;
    for (const block of step.content ?? []) {
      if (block.type === 'audio' && block.data) return { data: Buffer.from(block.data, 'base64'), mime: block.mime_type ?? 'audio/mpeg' };
    }
  }
  const text = steps.flatMap((s) => s.content ?? []).filter((b) => b.type === 'text').map((b) => (b as { text?: string }).text).join(' ');
  throw new Error(`Lyria returned no audio${text ? `: ${text.slice(0, 200)}` : ''}`);
}

const extFor = (mime: string) => (/wav/.test(mime) ? 'wav' : /ogg/.test(mime) ? 'ogg' : 'mp3');

/** kit.json with `track` added (replacing one with the same id), everything else kept. */
export function withTrack(kit: { music?: KitTrack[]; [k: string]: unknown }, track: KitTrack) {
  const music = (kit.music ?? []).filter((t) => t.id !== track.id);
  return { ...kit, music: [...music, track].sort((a, b) => a.id.localeCompare(b.id)) };
}

/** A file's length in seconds, read with ffmpeg itself (not every ffmpeg comes with ffprobe), or undefined. */
export function seconds(file: string): number | undefined {
  // ffmpeg with no output exits non-zero, but prints the input's duration first.
  const { stderr } = spawnSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-hide_banner', '-i', file], { encoding: 'utf8' });
  const m = /Duration: (\d+):(\d+):([\d.]+)/.exec(stderr ?? '');
  return m ? Math.round((Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 10) / 10 : undefined;
}

export async function makeMusic(opts: { key: string; force?: string[]; dir?: string; fetchFn?: typeof fetch }): Promise<KitTrack[]> {
  const dir = opts.dir ?? REEL_AUDIO_DIR;
  const doFetch = opts.fetchFn ?? fetch;
  const unknown = (opts.force ?? []).filter((id) => !BEDS.some((b) => b.id === id));
  if (unknown.length) throw new Error(`No bed called ${unknown.join(', ')}. The beds are: ${BEDS.map((b) => b.id).join(', ')}`);
  const manifest = path.join(dir, 'kit.json');
  let kit = fs.existsSync(manifest) ? JSON.parse(fs.readFileSync(manifest, 'utf8')) : { music: [], sfx: {} };
  const have = new Set(((kit.music ?? []) as KitTrack[]).filter((t) => fs.existsSync(path.join(dir, t.file))).map((t) => t.id));
  const made: KitTrack[] = [];
  fs.mkdirSync(path.join(dir, 'music'), { recursive: true });

  for (const bed of BEDS) {
    if (have.has(bed.id) && !opts.force?.includes(bed.id)) continue;
    const res = await doFetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Api-Revision': API_REVISION, 'x-goog-api-key': opts.key },
      body: JSON.stringify(musicRequest(bed)),
      // A bed takes 20-60 s; past this something's stuck.
      signal: AbortSignal.timeout(MUSIC_TIMEOUT_MS),
    }).catch((err: Error) => {
      if (err.name === 'TimeoutError') throw new Error(`Lyria took more than ${MUSIC_TIMEOUT_MS / 1000}s on "${bed.id}"; nothing was saved for it. Try again.`);
      throw err;
    });
    const body = await res.json().catch((err: Error) => {
      // The timeout covers reading the answer too: say so, rather than "no audio".
      if (err.name === 'TimeoutError' || err.name === 'AbortError') throw new Error(`Lyria took more than ${MUSIC_TIMEOUT_MS / 1000}s on "${bed.id}"; nothing was saved for it. Try again.`);
      return null;
    });
    if (!res.ok) throw new Error(`Lyria request for "${bed.id}" failed (${res.status}): ${JSON.stringify((body as { error?: unknown })?.error ?? body).slice(0, 300)}`);
    const audio = audioFrom(body);
    const file = `music/${bed.id}.${extFor(audio.mime)}`;
    for (const old of fs.readdirSync(path.join(dir, 'music')).filter((f) => f.startsWith(`${bed.id}.`))) fs.rmSync(path.join(dir, 'music', old));
    fs.writeFileSync(path.join(dir, file), audio.data);
    // A bed already in the kit keeps its place in or out of rotation (someone may have switched it on by hand).
    const before = ((kit.music ?? []) as KitTrack[]).find((t) => t.id === bed.id);
    const active = before ? before.active !== false : bed.active !== false;
    const track: KitTrack = {
      id: bed.id,
      file,
      source: `${MUSIC_MODEL} (Gemini API), ${new Date().toISOString().slice(0, 10)}: ${bedPrompt(bed)}`,
      ...(active ? {} : { active: false }),
    };
    kit = withTrack(kit, track);
    fs.writeFileSync(manifest, JSON.stringify(kit, null, 2) + '\n'); // after each bed, so a later failure keeps what was paid for
    made.push(track);
  }
  return made;
}

if (require.main === module) {
  require('../config/load-dotenv');
  const key = process.env.GEMINI_API_KEY;
  if (!key) {
    console.error('GEMINI_API_KEY is not set. Add a Gemini API key from a Google Cloud project with billing to .env.');
    process.exit(1);
  }
  const args = process.argv.slice(2);
  const force = args.includes('--force') ? args.filter((a) => a !== '--force') : [];
  makeMusic({ key, force })
    .then((made) => {
      if (!made.length) console.log('Every bed is already in the kit. Use --force <id> to make one again.');
      for (const t of made) {
        const len = seconds(path.join(REEL_AUDIO_DIR, t.file));
        console.log(`${t.id}: ${path.join(REEL_AUDIO_DIR, t.file)} (${len === undefined ? 'length unknown' : `${len}s`})`);
      }
      if (made.length) console.log('Listen to each one before it goes out: check for vocals and for a steady level.');
    })
    .catch((e) => {
      console.error(e instanceof Error ? e.message : e);
      process.exit(1);
    });
}
