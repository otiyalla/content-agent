// "**x**" marks a highlight in slide text. satori has no inline layout for mixed runs, so the slide and Reel
// renderers draw each word as its own flex item in a wrapping row. A word here is everything between two
// spaces, so punctuation written right against a highlight ("**level**,", "(**2.5%**)") stays in the same
// item and can never wrap onto a line of its own.

/** A stretch of a word in one style. `part` is the whole "**…**" (or plain) span it came from. */
export interface Run {
  text: string;
  hl: boolean;
  part: string;
}

/** One unbreakable word, made of one or more runs. `space`: whitespace follows it. */
export interface RichWord {
  runs: Run[];
  space: boolean;
}

export function richWords(text: string): RichWord[] {
  const words: RichWord[] = [];
  let word: RichWord | null = null;
  for (const segment of text.split(/(\*\*[^*]+\*\*)/g).filter(Boolean)) {
    const hl = segment.startsWith('**') && segment.endsWith('**');
    const part = hl ? segment.slice(2, -2) : segment;
    for (const piece of part.split(/(\s+)/).filter(Boolean)) {
      if (/^\s/.test(piece)) {
        if (word) word.space = true;
        word = null;
        continue;
      }
      if (!word) words.push((word = { runs: [], space: false }));
      word.runs.push({ text: piece, hl, part });
    }
  }
  return words;
}
