import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { REEL_AUDIO_DIR, WHOOSH_PEAK, type KitTrack, type SfxKind } from './reel-sound';

// ---------------------------------------------------------------------------
// The Reel's sound effects, made from scratch with ffmpeg: no samples, nothing
// licensed, so they're ours outright. Each one is a formula (tones, seeded noise,
// filters and envelopes), so running this again makes byte-for-byte the same files
// on the same ffmpeg; change a recipe and the new sound shows up in the fingerprint.
//
//   whoosh: pink noise through a band-pass that sweeps up, swelling in and
//           panning left to right, for the cut between scenes
//   pop:    a short sine "bloop" that drops in pitch, as a figure card appears
//   hit:    a sub thump with a noise transient and a short room, as a big number lands
//   tick:   a tiny bright click, one each time a counting figure shows a new value
//
// It also makes a library of effects that nothing uses yet (SFX_LIBRARY, in sfx-library/), for future motion.
//
// Run: npm run ig:sfx   (writes assets/reel-audio/sfx-*.wav, sfx-library/*.wav and kit.json, keeping any music listed there)
// ---------------------------------------------------------------------------

const RATE = 48000;
const FFMPEG = () => process.env.FFMPEG_PATH || 'ffmpeg';

interface Recipe {
  /** A few words on how it's made, kept in kit.json as the file's source. */
  source: string;
  /** ffmpeg arguments after the global flags, up to (not including) the output file. */
  args: (tmp: string) => string[];
  /** Library only: the peak it's normalized to, in dBFS (default -3). Dense or long sounds sit lower. */
  peakDb?: number;
}

/** f(t) = base + extra·e^(−t/tau) as a phase, so a tone can glide down in pitch without clicks. */
const glide = (base: number, extra: number, tau: number) => `2*PI*(${base}*t+${extra * tau}*(1-exp(-t/${tau})))`;

const WHOOSH_LEN = 0.5;

/**
 * A command file that retunes the named band-passes every 20 ms over `len` seconds, from `from` Hz to `to` Hz
 * on an exponential curve (so it sounds even), for asendcmd.
 */
function sweepCmd(tmp: string, name: string, filters: string[], from: number, to: number, len: number): string {
  const steps = Math.round(len / 0.02);
  const lines: string[] = [];
  for (let i = 0; i <= steps; i++) {
    const f = (from * Math.pow(to / from, i / steps)).toFixed(1);
    lines.push(`${(i * 0.02).toFixed(2)} ${filters.map((id) => `[enter] bandpass@${id} f ${f}`).join(', ')};`);
  }
  const file = path.join(tmp, `${name}-sweep.cmd`);
  fs.writeFileSync(file, lines.join('\n'));
  return file.replace(/\\/g, '/');
}

export const SFX_RECIPES: Record<SfxKind, Recipe> = {
  whoosh: {
    source: 'ffmpeg: pink noise (seed 3), two band-passes sweeping 350 Hz to 4.2 kHz, swell to its peak then fast decay, pan left to right',
    args: (tmp) => {
      const cmd = sweepCmd(tmp, 'whoosh', ['a', 'b'], 350, 4200, WHOOSH_LEN);
      const swell = `if(lt(t,${WHOOSH_PEAK}),pow(t/${WHOOSH_PEAK},2),exp(-(t-${WHOOSH_PEAK})/0.05))`;
      return [
        '-f', 'lavfi', '-i', `anoisesrc=c=pink:seed=3:r=${RATE}:d=${WHOOSH_LEN}:a=1`,
        '-af',
        `asendcmd=f=${cmd},bandpass@a=f=350:width_type=q:w=1.4,bandpass@b=f=350:width_type=q:w=1.4,` +
          `volume='${swell}':eval=frame,` +
          `aeval='val(0)*(1-0.5*t/${WHOOSH_LEN})|val(0)*(0.5+0.5*t/${WHOOSH_LEN})':c=stereo,` +
          `loudnorm=I=-20:TP=-3:LRA=11,aresample=${RATE},afade=t=out:st=${WHOOSH_LEN - 0.04}:d=0.04`,
      ];
    },
  },
  pop: {
    source: 'ffmpeg: sine gliding 1220 Hz to 520 Hz (tau 25 ms), 2 ms attack, 45 ms decay',
    args: () => [
      '-f', 'lavfi',
      '-i', `aevalsrc='0.9*sin(${glide(520, 700, 0.025)})*(1-exp(-t/0.002))*exp(-t/0.045)':s=${RATE}:d=0.25`,
      '-af', 'highpass=f=150,afade=t=out:st=0.2:d=0.05,aformat=channel_layouts=stereo',
    ],
  },
  hit: {
    source: 'ffmpeg: sine gliding 168 Hz to 48 Hz (tau 45 ms, 280 ms decay) + pink noise transient (seed 7, 2.5 kHz low-pass, 35 ms decay) + short echo',
    args: () => [
      '-f', 'lavfi',
      '-i', `aevalsrc='0.95*sin(${glide(48, 120, 0.045)})*(1-exp(-t/0.003))*exp(-t/0.28)':s=${RATE}:d=0.9`,
      '-f', 'lavfi', '-i', `anoisesrc=c=pink:seed=7:r=${RATE}:d=0.9:a=0.6`,
      '-filter_complex',
      `[1]lowpass=f=2500,volume='exp(-t/0.035)':eval=frame[n];` +
        `[0][n]amix=inputs=2:normalize=0,aecho=0.8:0.5:45|90:0.25|0.12,alimiter=limit=0.9,` +
        `afade=t=out:st=0.7:d=0.2,aformat=channel_layouts=stereo`,
    ],
  },
  tick: {
    source: 'ffmpeg: 2.4 kHz sine, 0.5 ms attack, 6 ms decay, high-passed; one per step as a figure counts up',
    args: () => [
      '-f', 'lavfi', '-i', `aevalsrc='0.7*sin(2*PI*2400*t)*(1-exp(-t/0.0005))*exp(-t/0.006)':s=${RATE}:d=0.06`,
      '-af', 'highpass=f=600,aformat=channel_layouts=stereo',
    ],
  },
};

/**
 * More effects, made the same way but not yet tied to a beat in the picture: a library to reach for when a new
 * motion needs a sound. They're listed in kit.json under sfxLibrary and change nothing in today's Reels.
 */
export const SFX_LIBRARY: Record<string, Recipe> = {
  click: {
    source: 'ffmpeg: band-passed white noise burst (seed 11, 3 kHz, 3 ms decay) + 1.8 kHz sine (12 ms decay); a UI tap',
    args: () => [
      '-f', 'lavfi', '-i', `anoisesrc=c=white:seed=11:r=${RATE}:d=0.08:a=1`,
      '-f', 'lavfi', '-i', `aevalsrc='0.35*sin(2*PI*1800*t)*exp(-t/0.012)':s=${RATE}:d=0.08`,
      '-filter_complex', `[0]bandpass=f=3000:width_type=q:w=2,volume='3*exp(-t/0.003)':eval=frame[n];[n][1]amix=inputs=2:normalize=0,alimiter=limit=0.8,aformat=channel_layouts=stereo`,
    ],
  },
  ding: {
    source: 'ffmpeg: bell from inharmonic sines (880 Hz, ×2.76, ×5.4) with 0.9/0.35/0.12 s decays + short echo; for a call to action',
    args: () => [
      '-f', 'lavfi',
      '-i', `aevalsrc='(0.5*sin(2*PI*880*t)*exp(-t/0.9)+0.25*sin(2*PI*2428.8*t)*exp(-t/0.35)+0.1*sin(2*PI*4752*t)*exp(-t/0.12))*(1-exp(-t/0.002))':s=${RATE}:d=1.6`,
      '-af', 'aecho=0.8:0.6:70|140:0.2|0.1,afade=t=out:st=1.3:d=0.3,alimiter=limit=0.8,aformat=channel_layouts=stereo',
    ],
  },
  riser: {
    source: 'ffmpeg: pink noise (seed 5) through band-passes sweeping 200 Hz to 6 kHz over 1.4 s + sine rising 220 to 880 Hz, swelling, cut at the top; before a reveal',
    args: (tmp) => {
      const len = 1.4;
      const cmd = sweepCmd(tmp, 'riser', ['a', 'b'], 200, 6000, len);
      // Both sources live inside one filter graph, so frames arrive in a fixed order and the sweep lands on the same samples every run.
      return [
        '-filter_complex',
        `anoisesrc=c=pink:seed=5:r=${RATE}:d=${len}:a=1,asendcmd=f=${cmd},bandpass@a=f=200:width_type=q:w=1.2,bandpass@b=f=200:width_type=q:w=1.2,volume=4[n];` +
          `aevalsrc='0.25*sin(2*PI*${((220 * len) / Math.log(4)).toFixed(4)}*(pow(4,t/${len})-1))':s=${RATE}:d=${len}[s];` +
          `[n][s]amix=inputs=2:normalize=0,volume='pow(t/${len},2.2)':eval=frame,` +
          `aeval='val(0)*(1-0.3*t/${len})|val(0)*(0.7+0.3*t/${len})':c=stereo,alimiter=limit=0.85,afade=t=out:st=${len - 0.015}:d=0.015`,
      ];
    },
  },
  drop: {
    source: 'ffmpeg: pink noise (seed 9) through band-passes sweeping 5 kHz down to 250 Hz + sine gliding 140 to 40 Hz; a downward whoosh for a fall',
    args: (tmp) => {
      const len = 0.7;
      const cmd = sweepCmd(tmp, 'drop', ['a', 'b'], 5000, 250, len);
      return [
        '-filter_complex',
        `anoisesrc=c=pink:seed=9:r=${RATE}:d=${len}:a=1,asendcmd=f=${cmd},bandpass@a=f=5000:width_type=q:w=1.4,bandpass@b=f=5000:width_type=q:w=1.4,volume='4*if(lt(t,0.05),t/0.05,exp(-(t-0.05)/0.2))':eval=frame[n];` +
          `aevalsrc='0.6*sin(${glide(40, 100, 0.12)})*exp(-t/0.35)':s=${RATE}:d=${len}[s];` +
          `[n][s]amix=inputs=2:normalize=0,alimiter=limit=0.85,afade=t=out:st=${len - 0.1}:d=0.1,aformat=channel_layouts=stereo`,
      ];
    },
  },
  glitch: {
    peakDb: -9,
    source: 'ffmpeg: 330 Hz square wave gated into 7 uneven stutters over 0.3 s, bit-crushed; a digital glitch',
    args: () => [
      '-f', 'lavfi',
      '-i', `aevalsrc='0.4*sgn(sin(2*PI*330*t+3*sin(2*PI*23*t)))*gt(sin(2*PI*(18*t+6*t*t)),0.2)':s=${RATE}:d=0.3`,
      '-af', 'acrusher=bits=6:mode=lin:samples=6,lowpass=f=6000,afade=t=out:st=0.25:d=0.05,alimiter=limit=0.7,aformat=channel_layouts=stereo',
    ],
  },
  shimmer: {
    peakDb: -6,
    source: 'ffmpeg: four high sines (2.6-5.2 kHz) with fast tremolo, 0.5 s decay, wide echo; a sparkle on a highlight',
    args: () => [
      '-f', 'lavfi',
      '-i', `aevalsrc='(sin(2*PI*2637*t)+0.7*sin(2*PI*3136*t)+0.5*sin(2*PI*3951*t)+0.35*sin(2*PI*5274*t))*0.18*(0.6+0.4*sin(2*PI*14*t))*(1-exp(-t/0.01))*exp(-t/0.5)':s=${RATE}:d=1.4`,
      '-af', `aeval='val(0)*(0.6+0.4*sin(2*PI*1.5*t))|val(0)*(0.6+0.4*cos(2*PI*1.5*t))':c=stereo,aecho=0.8:0.5:90|180:0.3|0.15,afade=t=out:st=1.1:d=0.3,alimiter=limit=0.7`,
    ],
  },
  tension: {
    peakDb: -6,
    source: 'ffmpeg: detuned low sines (55 / 55.6 / 110.3 Hz) + low-passed brown noise (seed 13), 0.4 s fade in, 0.6 s fade out; under a risk moment',
    args: () => [
      '-f', 'lavfi', '-i', `aevalsrc='0.35*sin(2*PI*55*t)+0.3*sin(2*PI*55.6*t)+0.12*sin(2*PI*110.3*t)':s=${RATE}:d=2`,
      '-f', 'lavfi', '-i', `anoisesrc=c=brown:seed=13:r=${RATE}:d=2:a=0.5`,
      '-filter_complex', `[1]lowpass=f=400[n];[0][n]amix=inputs=2:normalize=0,afade=t=in:d=0.4,afade=t=out:st=1.4:d=0.6,alimiter=limit=0.8,aformat=channel_layouts=stereo`,
    ],
  },
};

/** The loudest sample in a file, in dBFS. */
function peakOf(file: string): number {
  // volumedetect reports on stderr.
  const { stderr } = spawnSync(FFMPEG(), ['-hide_banner', '-i', file, '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' });
  const m = /max_volume:\s*(-?[\d.]+) dB/.exec(stderr ?? '');
  if (!m) throw new Error(`couldn't measure the peak of ${file}`);
  return Number(m[1]);
}

/** The same ffmpeg arguments with a final gain added to the last filter chain (-af or -filter_complex). */
function withGain(args: string[], db: number): string[] {
  const i = Math.max(args.lastIndexOf('-af'), args.lastIndexOf('-filter_complex'));
  if (i < 0) return [...args, '-af', `volume=${db.toFixed(2)}dB`];
  const out = [...args];
  out[i + 1] = `${out[i + 1]},volume=${db.toFixed(2)}dB`;
  return out;
}

/** Writes the effects into `dir` and lists them in its kit.json, keeping any music already there. */
export function makeSfx(dir = REEL_AUDIO_DIR): Record<SfxKind, string> {
  fs.mkdirSync(dir, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reel-sfx-'));
  const files = {} as Record<SfxKind, string>;
  const sources: KitTrack[] = [];
  const library: KitTrack[] = [];
  // -bitexact keeps encoder tags out of the file, so the same recipe gives the same bytes.
  const render = (recipe: Recipe, file: string) => {
    try {
      execFileSync(FFMPEG(), ['-hide_banner', '-loglevel', 'error', '-y', ...recipe.args(tmp),
        '-ar', String(RATE), '-c:a', 'pcm_s16le', '-fflags', '+bitexact', '-flags:a', '+bitexact', path.join(dir, file)], { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      const e = err as NodeJS.ErrnoException & { stderr?: Buffer };
      if (e.code === 'ENOENT') throw new Error(`ffmpeg is not installed (or set FFMPEG_PATH); it's needed to make the Reel effects`);
      throw new Error(`ffmpeg failed making ${file}: ${e.stderr?.toString().trim().split('\n').slice(-3).join(' | ') ?? err}`);
    }
  };
  try {
    for (const [kind, recipe] of Object.entries(SFX_RECIPES) as [SfxKind, Recipe][]) {
      const file = `sfx-${kind}.wav`;
      render(recipe, file);
      files[kind] = file;
      sources.push({ id: `sfx-${kind}`, file, source: recipe.source });
    }
    fs.mkdirSync(path.join(dir, 'sfx-library'), { recursive: true });
    for (const [id, recipe] of Object.entries(SFX_LIBRARY)) {
      const file = `sfx-library/${id}.wav`;
      render(recipe, file);
      // Second pass: measure the peak and scale to the recipe's target, so library sounds come out level with each other.
      const peak = peakOf(path.join(dir, file));
      const gain = (recipe.peakDb ?? -3) - peak;
      if (Math.abs(gain) > 0.05) render({ ...recipe, args: (t) => [...withGain(recipe.args(t), gain)] }, file);
      library.push({ id, file, source: recipe.source });
    }
    // A recipe that was removed or renamed takes its old file with it.
    const keep = new Set(Object.keys(SFX_LIBRARY).map((id) => `${id}.wav`));
    for (const f of fs.readdirSync(path.join(dir, 'sfx-library'))) if (f.endsWith('.wav') && !keep.has(f)) fs.rmSync(path.join(dir, 'sfx-library', f));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  const manifest = path.join(dir, 'kit.json');
  const prev = fs.existsSync(manifest) ? JSON.parse(fs.readFileSync(manifest, 'utf8')) : {};
  const kit = { ...prev, music: prev.music ?? [], sfx: files, sfxSources: sources, sfxLibrary: library };
  fs.writeFileSync(manifest, JSON.stringify(kit, null, 2) + '\n');
  return files;
}

if (require.main === module) {
  const files = makeSfx();
  for (const [kind, file] of Object.entries(files)) console.log(`${kind}: ${path.join(REEL_AUDIO_DIR, file)}`);
  console.log(`library: ${Object.keys(SFX_LIBRARY).join(', ')} in ${path.join(REEL_AUDIO_DIR, 'sfx-library')}`);
  console.log(`kit: ${path.join(REEL_AUDIO_DIR, 'kit.json')}`);
}
