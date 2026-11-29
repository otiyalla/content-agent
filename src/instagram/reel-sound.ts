import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

// ---------------------------------------------------------------------------
// The Reel's sound beyond the voice: a music bed that ducks under the voice, and
// short sound effects on the beats the picture already has (a whoosh on each cut,
// a pop as a figure card appears, a hit as a big number lands).
//
// The sounds are a fixed kit in assets/reel-audio/, generated once (ElevenLabs
// music and sound effects, on a plan that licenses commercial use) and listed in
// kit.json. Nothing is generated per Reel, so every take of a Reel sounds the same
// apart from the voice, and a kit change shows up in the fingerprint like any
// other change. With no kit, Reels are voice only.
// ---------------------------------------------------------------------------

export const REEL_AUDIO_DIR = path.join(process.cwd(), 'assets', 'reel-audio');

export type SfxKind = 'whoosh' | 'pop' | 'hit' | 'tick';
export const SFX_KINDS: SfxKind[] = ['whoosh', 'pop', 'hit', 'tick'];

/** Seconds into the whoosh where it's loudest; the whoosh starts this long before a cut so its peak lands on it. */
export const WHOOSH_PEAK = 0.32;

export interface KitTrack {
  id: string;
  /** Relative to the kit folder. */
  file: string;
  /** How it was made (model and prompt), kept for the licence trail. */
  source?: string;
  /** False keeps a track in the library without putting it in rotation. Missing means in rotation. */
  active?: boolean;
}

export interface SoundKit {
  dir: string;
  music: KitTrack[];
  sfx: Partial<Record<SfxKind, string>>;
}

/** A sound effect at a moment in the Reel, in seconds from the start. */
export interface SoundCue {
  kind: SfxKind;
  at: number;
}

/**
 * The mix levels. The bed is levelled to MUSIC_LUFS, then pushed down by up to about 10 dB while the voice
 * speaks (sidechain), and rises back in the gaps. Effects sit well under the voice. The whole mix is then
 * normalized to Reels loudness (-14 LUFS) in reel.ts.
 */
export const MIX = {
  musicLufs: -27,
  duck: { threshold: 0.02, ratio: 8, attack: 15, release: 380 },
  fadeIn: 0.4,
  fadeOut: 1.2,
  sfxDb: { whoosh: -13, pop: -15, hit: -11, tick: -21 } as Record<SfxKind, number>,
} as const;

const warnedMissing = new Set<string>();

/** The kit in `dir`, or null if there isn't one. Throws if a sound Reels use is missing; a missing library bed is left out. */
export function loadKit(dir = REEL_AUDIO_DIR): SoundKit | null {
  const manifest = path.join(dir, 'kit.json');
  if (!fs.existsSync(manifest)) return null;
  const raw = JSON.parse(fs.readFileSync(manifest, 'utf8')) as { music?: KitTrack[]; sfx?: Partial<Record<SfxKind, string>> };
  const missing = (file?: string) => !!file && !fs.existsSync(path.join(dir, file));
  const music = raw.music ?? [];
  const kit: SoundKit = { dir, music: music.filter((t) => t.active !== false || !missing(t.file)), sfx: raw.sfx ?? {} };
  // Sounds Reels use must be there. A library bed nobody uses yet is only left out, so it can't break every Reel.
  for (const file of [...music.filter((t) => t.active !== false).map((t) => t.file), ...Object.values(kit.sfx)]) {
    if (missing(file)) throw new Error(`Reel sound kit: ${file} is listed in kit.json but missing from ${dir}`);
  }
  for (const t of music.filter((t) => t.active === false && missing(t.file))) {
    const key = path.join(dir, t.file);
    if (warnedMissing.has(key)) continue; // once a run, not once a Reel
    warnedMissing.add(key);
    console.warn(`  [Reel] library bed ${t.id} (${t.file}) is missing; left out`);
  }
  return kit;
}

/**
 * The bed for a Reel, picked from `seed` (the carousel it was made from) among the tracks in rotation, so the same
 * Reel always gets the same track. Library tracks (active: false) are never picked, so adding them changes nothing.
 */
export function pickTrack(kit: SoundKit, seed: string): KitTrack | undefined {
  const rotation = kit.music.filter((t) => t.active !== false);
  if (!rotation.length) return undefined;
  const n = crypto.createHash('sha256').update(seed).digest().readUInt32BE(0);
  return rotation[n % rotation.length];
}

const fileHashes = new Map<string, string>();
const hashFile = (file: string) => {
  let h = fileHashes.get(file);
  if (!h) {
    h = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 16);
    fileHashes.set(file, h);
  }
  return h;
};

/** What a Reel's sound is made of, for its fingerprint: the mix levels, its track and the effects, by content. */
export function soundSignature(kit: SoundKit | null, seed: string): unknown {
  if (!kit) return null;
  const track = pickTrack(kit, seed);
  return {
    mix: MIX,
    music: track ? { id: track.id, sha: hashFile(path.join(kit.dir, track.file)) } : null,
    sfx: Object.fromEntries(SFX_KINDS.filter((k) => kit.sfx[k]).map((k) => [k, hashFile(path.join(kit.dir, kit.sfx[k]!))])),
  };
}

/**
 * ffmpeg inputs and filters that mix the voice bus with the bed and the effects.
 * `voice` is the label of the finished voice bus; `first` is the index the first input added here will get.
 * Returns the extra input arguments, the filter lines, and the label of the mixed result (before loudness).
 */
export function soundMix(o: { kit: SoundKit | null; seed: string; voice: string; first: number; total: number; cues: SoundCue[] }): {
  inputs: string[];
  filters: string[];
  out: string;
} {
  const { kit, total } = o;
  const track = kit && pickTrack(kit, o.seed);
  const cues = kit ? o.cues.filter((c) => kit.sfx[c.kind] && c.at >= 0 && c.at < total - 0.05) : [];
  if (!track && !cues.length) return { inputs: [], filters: [`${o.voice}anull[mix]`], out: '[mix]' };

  const inputs: string[] = [];
  const filters: string[] = [];
  const stereo = 'aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo';
  const parts = [`[vox]`];
  // The key is padded to the Reel's length so the bed keeps playing (undimmed) after the last line.
  filters.push(`${o.voice}${stereo},asplit=2[vox][key0]`, `[key0]apad=whole_dur=${total.toFixed(3)}[key]`);
  let next = o.first;

  if (track) {
    // Looped if it's shorter than the Reel, levelled, faded at both ends, and ducked by the voice.
    inputs.push('-stream_loop', '-1', '-i', path.join(kit!.dir, track.file));
    const d = MIX.duck;
    filters.push(
      `[${next++}:a]${stereo},atrim=0:${total.toFixed(3)},asetpts=N/SR/TB,loudnorm=I=${MIX.musicLufs}:TP=-3:LRA=11,${stereo},` +
        `afade=t=in:d=${MIX.fadeIn},afade=t=out:st=${Math.max(0, total - MIX.fadeOut).toFixed(3)}:d=${MIX.fadeOut}[music]`,
      `[music][key]sidechaincompress=threshold=${d.threshold}:ratio=${d.ratio}:attack=${d.attack}:release=${d.release}[bed]`,
    );
    parts.push('[bed]');
  } else {
    filters.push('[key]anullsink');
  }

  // One input per kind of effect, split into a copy per cue (a count-up alone can have a dozen ticks).
  let n = 0;
  for (const kind of SFX_KINDS) {
    const at = cues.filter((c) => c.kind === kind).map((c) => c.at);
    if (!at.length) continue;
    inputs.push('-i', path.join(kit!.dir, kit!.sfx[kind]!));
    const copies = at.map((_, i) => `[${kind}${i}]`);
    filters.push(`[${next++}:a]${stereo},volume=${MIX.sfxDb[kind]}dB${at.length > 1 ? `,asplit=${at.length}` : ''}${copies.join('')}`);
    at.forEach((t, i) => {
      filters.push(`${copies[i]}adelay=${Math.round(t * 1000)}:all=1[fx${n}]`);
      parts.push(`[fx${n++}]`);
    });
  }
  filters.push(`${parts.join('')}amix=inputs=${parts.length}:normalize=0:duration=longest[mix]`);
  return { inputs, filters, out: '[mix]' };
}
