// ---------------------------------------------------------------------------
// The rules for a Reel's generated backgrounds (reel-art.ts makes them): the house look every prompt gets, and the
// checks on the script's descriptions. Nothing here needs configuration or a service, so QA (loaded by the
// renderer and by credential-free commands like ig:reshare) can use it without any API key set.
// ---------------------------------------------------------------------------

export const ART_MODEL = 'gemini-nano-banana-2.1';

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

/**
 * Whether a kept image was made from this description, compared as the fingerprint sees it (artPrompt), so an edit
 * that doesn't change the take (a full stop, spaces) doesn't drop the photo that take shows.
 */
export const madeFromPrompt = (img: { prompt: string; madeFrom?: string }) =>
  img.madeFrom !== undefined && artPrompt(img.madeFrom, 'hook') === artPrompt(img.prompt, 'hook');
