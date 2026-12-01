/**
 * Character-based CJK segmentation for unspaced text (#186).
 *
 * Only NFKC is applied here. Neither `fuzzyKey` nor `collapseRepeats` is used,
 * so repeated kana or Hangul (e.g. `ううう`) keep their n-grams.
 */

const CJK_CHAR = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const CJK_RUN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;

/** Contiguous Han / Hiragana / Katakana / Hangul runs. Any other character breaks a run. */
export function cjkRuns(s: string): string[] {
  return s.normalize('NFKC').match(CJK_RUN) ?? [];
}

/**
 * Overlapping two-code-point substrings of a run. A run of one code point yields
 * that single character, which is not a bigram and is never used for matching.
 */
export function cjkBigrams(run: string): string[] {
  const cps = Array.from(run.normalize('NFKC'));
  if (cps.length === 0) return [];
  if (cps.length === 1) return [cps[0]];
  const out: string[] = [];
  for (let i = 0; i + 1 < cps.length; i++) out.push(cps[i] + cps[i + 1]);
  return out;
}

/** A CJK marker has at least two code points, all from the four CJK scripts (after NFKC). */
export function isCjkMarker(marker: string): boolean {
  const cps = Array.from(marker.normalize('NFKC'));
  return cps.length >= 2 && cps.every((c) => CJK_CHAR.test(c));
}

/**
 * Returns the first run that contains every bigram of the marker, or undefined.
 * Bigram presence is a substring test: order and adjacency of the bigrams are not checked.
 */
export function findCjkNgramRun(marker: string, runs: string[]): string | undefined {
  if (!isCjkMarker(marker)) return undefined;
  const grams = cjkBigrams(marker);
  return runs.find((run) => grams.every((g) => run.includes(g)));
}
