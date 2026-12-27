// Canonical comparison of cross-check answers (v0.4.0, #276). Shared by the status layer (cross-check-status.ts, #235)
// and the 3.5 contradiction rule in CrossCheckAdapter. Pure and dependency-free apart from fuzzy-normalize.

import { fuzzyKey, unicodeTokenize } from './fuzzy-normalize';

export type CanonicalAnswer = { text: string; value?: string | number | boolean };

// Types whose parsed values form a closed set. Equal parsed values are the same answer (`yes`, `y`, `correct`).
const VALUE_TYPES: ReadonlySet<string> = new Set(['boolean', 'enum']);

// Whole-text key for refusal and evasion comparison. Each word gets fuzzyKey on its own, so obfuscated
// letters are folded (`N0 C0mment` -> `no coment`) while word boundaries are kept (`no co mment` stays distinct).
// Running fuzzyKey on the joined text would delete the spaces between words and glue them together.
export function answerKey(text: string): string {
  return unicodeTokenize(text.normalize('NFKC').replace(/['\u2019]/g, '')).map((t) => fuzzyKey(t)).join(' ');
}

// Boolean and enum answers compare by `value` when both sides have one (a parse result); otherwise by answerKey.
// The caller sets `value` only for types that parse to a closed set, so `type` is checked here as well.
export function isSameCanonicalAnswer(type: string, previous: CanonicalAnswer, current: CanonicalAnswer): boolean {
  if (VALUE_TYPES.has(type) && previous.value !== undefined && current.value !== undefined) {
    return previous.value === current.value;
  }
  return answerKey(previous.text) === answerKey(current.text);
}
