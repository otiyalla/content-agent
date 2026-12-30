import type { CalendarPost } from './types';

// What small posts can still teach. One post reaching 7 accounts says nothing, but a kind of post that beats the rest
// of its week again and again does. So groups of posts (topic, format, hook, ask) are compared on 7-day reach, each
// post only against the others of its own week, because the account's reach drifts from week to week.
// A group is reported only if shuffling the posts within their weeks almost never gives a gap as large.

export const MIN_GROUP_POSTS = 4; // fewer can't show a pattern
export const MIN_GROUP_GAP = 1.5; // smallest score worth reporting (or 1/1.5 for a group that trails)
const CHANCE = 0.05; // of any false finding in one report, shared between all the groups tested
const SHUFFLES = 20_000;

export interface GroupReach {
  /** What the posts share. Several when they always go together, e.g. topic "process" is always the checklist. */
  names: string[];
  posts: number;
  /**
   * Smoothed relative reach against the other posts of the same weeks: the geometric mean ratio of (reach + 1).
   * 1 is no difference. Not a literal multiple of accounts, least of all near zero: 1 account against 2 scores 1.5.
   */
  score: number;
}

const kinds = (p: CalendarPost): string[] => [
  `topic ${p.pillar}`,
  `format ${p.slides.length > 1 ? 'carousel' : p.slides[0]?.layout ?? 'unknown'}`,
  ...(p.hookType ? [`hook ${p.hookType}`] : []),
  ...(p.ctaType ? [`ask ${p.ctaType}`] : []),
];

/** The same numbers give the same report on every run (mulberry32). */
function seeded(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The groups big enough to test, and the ones that clearly reached more or fewer accounts. Feed posts only. */
export function compareGroups(posts: CalendarPost[]): { tested: number; clear: GroupReach[] } {
  const byWeek = new Map<string, CalendarPost[]>();
  for (const p of posts) {
    if (p.status !== 'published' || p.reel || typeof p.insightSnapshots?.['7d']?.reach !== 'number') continue;
    const week = p.id.slice(0, 8);
    byWeek.set(week, [...(byWeek.get(week) ?? []), p]);
  }
  const weeks = [...byWeek.values()].filter((w) => w.length > 1); // a week of one post has nothing to compare with
  const all = weeks.flat();
  // Logs, so double and half are equally far from the usual. +1 because a reach of 0 has no log.
  const logs = weeks.map((w) => w.map((p) => Math.log(p.insightSnapshots!['7d']!.reach! + 1)));

  const members = new Map<string, Set<number>>();
  all.forEach((p, i) => kinds(p).forEach((k) => members.set(k, (members.get(k) ?? new Set()).add(i))));
  const groups = new Map<string, { names: string[]; inWeek: number[][] }>();
  for (const [name, set] of members) {
    const key = [...set].join();
    const same = groups.get(key);
    if (same) {
      same.names.push(name);
      continue;
    }
    // Positions within each week. A week made up only of this group (or without it) compares nothing.
    let at = 0;
    const inWeek = weeks.map((w) => {
      const own = w.flatMap((_, i) => (set.has(at + i) ? [i] : []));
      at += w.length;
      return own.length === w.length ? [] : own;
    });
    if (inWeek.flat().length >= MIN_GROUP_POSTS) groups.set(key, { names: [name], inWeek });
  }

  // "Lists do worse" and "everything but lists does better" are one finding: keep the smaller group.
  const size = (inWeek: number[][]) => inWeek.flat().length;
  const rest = (inWeek: number[][]) => inWeek.map((own, w) => (own.length ? weeks[w].flatMap((_, i) => (own.includes(i) ? [] : [i])) : []));
  const list = [...groups.values()];
  const tests = list.filter((t, k) => {
    const mirror = list.findIndex((u) => JSON.stringify(u.inWeek) === JSON.stringify(rest(t.inWeek)));
    if (mirror < 0) return true;
    const by = size(list[mirror].inWeek) - size(t.inWeek);
    return by > 0 || (by === 0 && k < mirror);
  });
  // Mean gap, in logs, between a group's posts and the other posts of their weeks. Each week weighs in by in*out/all,
  // the same for a group and its mirror, so the mirror's gap is exactly the negative and its chance is the same.
  const gap = (values: number[][], inWeek: number[][]) => {
    let sum = 0;
    let weights = 0;
    inWeek.forEach((own, w) => {
      if (!own.length) return;
      const others = values[w].length - own.length;
      const mine = own.reduce((a, i) => a + values[w][i], 0);
      const theirs = values[w].reduce((a, b) => a + b, 0) - mine;
      const weight = (own.length * others) / values[w].length;
      sum += weight * (mine / own.length - theirs / others);
      weights += weight;
    });
    return sum / weights;
  };
  const real = tests.map((t) => gap(logs, t.inWeek));
  const asLarge = tests.map(() => 0);
  const random = seeded(1);
  const shuffled = logs.map((w) => [...w]);
  for (let s = 0; tests.length && s < SHUFFLES; s++) {
    for (const w of shuffled) {
      for (let i = w.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [w[i], w[j]] = [w[j], w[i]];
      }
    }
    tests.forEach((t, k) => {
      if (Math.abs(gap(shuffled, t.inWeek)) >= Math.abs(real[k]) - 1e-9) asLarge[k]++;
    });
  }
  const clear = tests
    .map((t, k) => ({ names: t.names, posts: size(t.inWeek), score: Math.exp(real[k]), chance: (asLarge[k] + 1) / (SHUFFLES + 1) }))
    .filter((g) => g.chance <= CHANCE / tests.length && Math.abs(Math.log(g.score)) >= Math.log(MIN_GROUP_GAP))
    .sort((a, b) => b.score - a.score)
    .map(({ names, posts: n, score }) => ({ names, posts: n, score }));
  return { tested: tests.length, clear };
}

/** The comparison in words for the planner. Empty until there is a group big enough to test. */
export function groupReachLines(posts: CalendarPost[]): string[] {
  const { tested, clear } = compareGroups(posts);
  if (!tested) return [];
  const intro = `Kinds of post compared on 7-day reach, each post against the others of its own week (small posts count here; ${tested} group${tested === 1 ? '' : 's'} with at least ${MIN_GROUP_POSTS} posts):`;
  if (!clear.length) return [intro, '- No kind of post clearly reached more or fewer accounts than the rest. Don\'t favour or avoid one because of its reach.'];
  return [
    intro,
    ...clear.map((g) => `- ${g.names.join(' + ')}: reached clearly ${g.score > 1 ? 'more' : 'fewer'} accounts, relative-reach score ${g.score.toFixed(2)} (${g.posts} posts).`),
    'The score is smoothed: 1 means the same as the other posts of those weeks, and above 1 means more. It is worked out on reach + 1, so with small numbers it is not a literal multiple of accounts; don\'t quote it as one.',
    'These gaps are too steady to be chance, so you may lean on them where a slot leaves you a choice. They don\'t say why: posts of one kind often share a weekday. They are about reach, not follows. Keep the pillar mix, and keep trying other kinds.',
  ];
}
