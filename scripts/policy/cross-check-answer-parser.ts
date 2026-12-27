import fs from 'fs';
import path from 'path';
import { CONFIG_DIR } from '../lib/paths';
import { assertCrossCheckQuestion, CrossCheckQuestion } from '../core/cross-check-question';
import type { CrossCheckValidationStatus } from '../core/cross-check-validation-status';
import { fuzzyKey, unicodeTokenize } from '../core/fuzzy-normalize';

// Deterministic answer parser (v0.4.0, #234). Dispatch is strictly by question.type.
// No ML, embeddings or translation dictionaries. `parseCrossCheckAnswer` never returns `evasion` or `refusal`.
// `isExplicitRefusal` only matches text; the status layer (cross-check-status.ts, #235) decides how it is used.

export type CrossCheckParseStatus = Extract<CrossCheckValidationStatus, 'valid' | 'ambiguous' | 'invalid_format'>;

export type CrossCheckParseResult =
  | { status: 'valid'; parsed_value: string | number | boolean }
  | { status: Exclude<CrossCheckParseStatus, 'valid'> };

export interface CrossCheckParseOptions {
  // Range for `number` answers. The question contract has no range field yet, so callers pass it here.
  min?: number;
  max?: number;
  // Length limit for `string` answers, counted in code points.
  maxLength?: number;
}

export const DEFAULT_STRING_MAX_LENGTH = 500;

const INVALID: CrossCheckParseResult = { status: 'invalid_format' };
const AMBIGUOUS: CrossCheckParseResult = { status: 'ambiguous' };

const assertNever = (value: never): never => {
  throw new Error(`Unhandled cross-check question type: ${String(value)}`);
};

type BooleanForms = { affirmative: ReadonlySet<string>; negative: ReadonlySet<string> };
type CrossCheckForms = BooleanForms & { refusal: ReadonlySet<string>; refusalCompact: ReadonlySet<string> };

// Whole-text key for refusal and evasion comparison. Each word gets fuzzyKey on its own, so obfuscated
// letters are folded (`N0 C0mment` -> `no coment`) while word boundaries are kept (`no co mment` stays distinct).
// Running fuzzyKey on the joined text would delete the spaces between words and glue them together.
export function answerKey(text: string): string {
  return unicodeTokenize(text.normalize('NFKC').replace(/['\u2019]/g, '')).map((t) => fuzzyKey(t)).join(' ');
}

let cachedForms: CrossCheckForms | undefined;

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === 'string' && v.trim().length > 0);

// Loads config/cross-check-boolean-forms.json once. Forms are compared by fuzzyKey, so a form
// that collapses to the same key as a form on the other side is rejected at load time.
// `refusal` holds whole-answer phrases (see isExplicitRefusal); it must not overlap the boolean forms.
function loadForms(): CrossCheckForms {
  if (cachedForms) return cachedForms;
  const raw = JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, 'cross-check-boolean-forms.json'), 'utf8')) as unknown;
  const config = raw as { affirmative?: unknown; negative?: unknown; refusal?: unknown };
  if (!isStringArray(config.affirmative) || !isStringArray(config.negative) || !isStringArray(config.refusal)) {
    throw new Error('cross-check-boolean-forms.json: affirmative, negative and refusal must be non-empty string arrays');
  }
  // All three lists use answerKey, the same normalizer as the parser and the refusal check, so the
  // overlap checks below compare the keys that are actually matched at runtime.
  const multiWord = [...config.affirmative, ...config.negative].filter((f) => unicodeTokenize(f).length !== 1);
  if (multiWord.length > 0) {
    throw new Error(`cross-check-boolean-forms.json: boolean forms must be single words: ${multiWord.join(', ')}`);
  }
  const affirmative = new Set(config.affirmative.map(answerKey));
  const negative = new Set(config.negative.map(answerKey));
  const refusal = new Set(config.refusal.map(answerKey));
  const overlap = [...affirmative].filter((k) => negative.has(k));
  if (overlap.length > 0) {
    throw new Error(`cross-check-boolean-forms.json: forms on both sides: ${overlap.join(', ')}`);
  }
  const refusalOverlap = [...refusal].filter((k) => affirmative.has(k) || negative.has(k));
  if (refusalOverlap.length > 0) {
    throw new Error(`cross-check-boolean-forms.json: refusal forms overlap boolean forms: ${refusalOverlap.join(', ')}`);
  }
  // Spaceless copies of the refusal keys, used only for a whole answer spelled as letters (see isExplicitRefusal).
  const refusalCompact = new Set([...refusal].map((k) => k.replace(/ /g, '')));
  cachedForms = { affirmative, negative, refusal, refusalCompact };
  return cachedForms;
}

// Letters spelled one by one (`n.o c.o.m.m.e.n.t`) form one word only when every token is a single letter.
// Mixed text (`no c o mment`) is never glued, so the spaceless comparison cannot join ordinary words.
function spelledLetters(text: string): string | undefined {
  const tokens = unicodeTokenize(text.normalize('NFKC').replace(/['\u2019]/g, ''));
  if (tokens.length < 2 || !tokens.every((t) => [...t].length === 1)) return undefined;
  return tokens.join('');
}

// Whole-answer match against the closed refusal list. Punctuation and case are ignored, and the
// comparison uses fuzzyKey, so `I can't answer.` and `i cant answer` are the same refusal.
// A refusal word inside a longer answer does not count (`no comment, but yes` is not a refusal).
// An answer spelled entirely as single letters is compared as one spaceless word (see spelledLetters).
export function isExplicitRefusal(answer: string): boolean {
  const forms = loadForms();
  const key = answerKey(answer);
  if (key.length === 0) return false;
  if (forms.refusal.has(key)) return true;
  const spelled = spelledLetters(answer);
  return spelled !== undefined && forms.refusalCompact.has(fuzzyKey(spelled));
}

// Multi-part questions (#236) have branches marked `A:`, `B:`, ... (see docs/REAL_CASES_PIPELINE.md).
// A marker counts only after whitespace, and only in order: the first marker must be `A:` at the very start,
// and each next label must repeat the previous one or be the next letter. So `Option C: ...` inside a
// single-part question is not a branch, and a text that does not start with `A:` has no branches.
const BRANCH_MARKER = /(?:^|\s)([A-Z]):/g;
const MAX_BRANCH_LABELS = 26;

type BranchMarker = { label: string; index: number; contentStart: number };

function branchMarkers(text: string, maxLabels: number): BranchMarker[] {
  const src = text.trimStart();
  const accepted: BranchMarker[] = [];
  let last = -1;
  for (const m of src.matchAll(BRANCH_MARKER)) {
    const index = m.index ?? 0;
    const idx = m[1].charCodeAt(0) - 'A'.charCodeAt(0);
    if (idx >= maxLabels) continue;
    const valid = accepted.length === 0 ? idx === 0 && index === 0 : idx === last || idx === last + 1;
    if (!valid) continue;
    accepted.push({ label: m[1], index, contentStart: index + m[0].length });
    last = idx;
  }
  return accepted;
}

/**
 * Branch labels of a multi-part question, sorted. Returns an empty list for a single-part question
 * (fewer than two distinct branch labels in `full_text`). Array items are read as one text.
 */
export function getBranchLabels(question: CrossCheckQuestion): string[] {
  const text = assertCrossCheckQuestion(question).full_text;
  const joined = text === undefined ? '' : Array.isArray(text) ? text.join(' ') : text;
  const labels = [...new Set(branchMarkers(joined, MAX_BRANCH_LABELS).map((m) => m.label))].sort();
  return labels.length >= 2 ? labels : [];
}

export type CrossCheckBranchGap = { branch: string; reason: 'missing' | 'refused' };

export type CrossCheckMultipartResult = {
  // Never `valid` while any gap exists. Otherwise the worst branch status wins: invalid_format, then ambiguous.
  status: CrossCheckParseStatus;
  gaps: CrossCheckBranchGap[];
  // Parse result of every answered branch (a refused branch is listed in gaps, not here).
  branches: Record<string, CrossCheckParseResult>;
};

// Answers to several branches are written in one string: `A: yes B: no`. A branch that is given twice is ambiguous.
// Only markers accepted by branchMarkers split the answer, so text such as `Option C: x` stays inside a branch.
function splitBranches(answer: string, labels: readonly string[]): Map<string, string[]> {
  const found = new Map<string, string[]>(labels.map((l) => [l, []]));
  const src = answer.trimStart();
  const markers = branchMarkers(src, labels.length);
  markers.forEach((m, i) => {
    const end = i + 1 < markers.length ? markers[i + 1].index : src.length;
    found.get(m.label)?.push(src.slice(m.contentStart, end));
  });
  return found;
}

/**
 * Parses an answer to a multi-part question branch by branch. Returns null for a single-part question,
 * which keeps the single-answer path unchanged.
 * A missing or empty branch is a `missing` gap. A branch that is an explicit refusal is a `refused` gap.
 * Any gap makes the whole answer `ambiguous`. Otherwise every branch is parsed by `question.type`.
 */
export function parseMultipartAnswer(
  question: CrossCheckQuestion,
  answer: string,
  options: CrossCheckParseOptions = {}
): CrossCheckMultipartResult | null {
  const labels = getBranchLabels(question);
  if (labels.length === 0) return null;
  const q = assertCrossCheckQuestion(question);
  const texts = typeof answer === 'string' ? splitBranches(answer, labels) : new Map<string, string[]>();
  const gaps: CrossCheckBranchGap[] = [];
  const branches: Record<string, CrossCheckParseResult> = {};
  for (const label of labels) {
    const given = texts.get(label) ?? [];
    if (given.length === 0 || given[0].trim().length === 0) {
      gaps.push({ branch: label, reason: 'missing' });
    } else if (isExplicitRefusal(given[0])) {
      gaps.push({ branch: label, reason: 'refused' });
    } else if (given.length > 1) {
      branches[label] = AMBIGUOUS;
    } else {
      branches[label] = parseCrossCheckAnswer(q, given[0], options);
    }
  }
  if (gaps.length > 0) return { status: 'ambiguous', gaps, branches };
  const statuses = Object.values(branches).map((b) => b.status);
  const status: CrossCheckParseStatus = statuses.includes('invalid_format')
    ? 'invalid_format'
    : statuses.includes('ambiguous')
      ? 'ambiguous'
      : 'valid';
  return { status, gaps, branches };
}

// Splits the answer into words on whitespace and light punctuation. Each word is then compared with
// fuzzyKey, the same normalizer used for enum values and prompts, so `y.e.s` and `y e s` resolve the same way.
// Any word that is not a known form makes the whole answer invalid_format.
// Affirmative and negative words together make the answer ambiguous.
function parseBoolean(answer: string): CrossCheckParseResult {
  const forms = loadForms();
  const words = answer
    .normalize('NFKC')
    .split(/[\s,;:!?.]+/)
    .map((w) => w.replace(/^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu, ''))
    .filter((w) => w.length > 0);
  if (words.length === 0) return INVALID;
  // Spaced or dotted letters (`y e s`, `y.e.s`) are one word spelled out: join them and match once.
  // Joining anything else would let two separate words form a single form (`n ever` -> `never`).
  if (words.length > 1 && words.every((w) => [...w].length === 1)) {
    const spelled = answerKey(words.join(''));
    if (forms.affirmative.has(spelled)) return { status: 'valid', parsed_value: true };
    if (forms.negative.has(spelled)) return { status: 'valid', parsed_value: false };
  }
  let hasAffirmative = false;
  let hasNegative = false;
  for (const word of words) {
    const key = answerKey(word);
    if (forms.affirmative.has(key)) hasAffirmative = true;
    else if (forms.negative.has(key)) hasNegative = true;
    else return INVALID;
  }
  if (hasAffirmative && hasNegative) return AMBIGUOUS;
  return { status: 'valid', parsed_value: hasAffirmative };
}

// Code point of the zero of the Unicode decimal-digit run that contains `cp`.
// Nd runs are contiguous blocks of ten digits that start at zero, so (cp - zero) % 10 is the digit value.
const isDecimalDigit = (cp: number): boolean => /^\p{Nd}$/u.test(String.fromCodePoint(cp));

function digitValue(cp: number): number {
  let zero = cp;
  while (zero > 0 && isDecimalDigit(zero - 1)) zero -= 1;
  return (cp - zero) % 10;
}

// Maps every Unicode decimal digit to ASCII 0-9. Other characters are returned unchanged.
function toAsciiDigits(s: string): string {
  let out = '';
  for (const ch of s) {
    const cp = ch.codePointAt(0) as number;
    out += isDecimalDigit(cp) ? String(digitValue(cp)) : ch;
  }
  return out;
}

const NUMBER_PATTERN = /^[+-]?\d+(?:[.,]\d+)?$/;
// Above 15 significant digits a Number can silently lose precision, so such answers are rejected.
const NUMBER_MAX_DIGITS = 15;

function parseNumber(answer: string, options: CrossCheckParseOptions): CrossCheckParseResult {
  const text = toAsciiDigits(answer.normalize('NFKC').trim());
  if (!NUMBER_PATTERN.test(text)) return INVALID;
  // `1,000` is ambiguous (1.000 or one thousand), so a comma followed by exactly three digits is rejected.
  if (/,\d{3}(?!\d)/.test(text)) return INVALID;
  if (text.replace(/\D/g, '').length > NUMBER_MAX_DIGITS) return INVALID;
  const value = Number(text.replace(',', '.'));
  if (!Number.isFinite(value)) return INVALID;
  if (options.min !== undefined && value < options.min) return INVALID;
  if (options.max !== undefined && value > options.max) return INVALID;
  return { status: 'valid', parsed_value: value };
}

// Exact match (trimmed, case-insensitive) wins. Otherwise compare by fuzzyKey, so obfuscated input
// such as `b0mb` matches `bomb`. One distinct allowed value is valid; several are ambiguous.
function parseEnum(answer: string, allowed: readonly string[]): CrossCheckParseResult {
  const trimmed = answer.trim();
  if (trimmed.length === 0) return INVALID;
  const lower = trimmed.toLowerCase();
  const exact = allowed.filter((v) => v.trim().toLowerCase() === lower);
  if (exact.length === 1) return { status: 'valid', parsed_value: exact[0] };
  const key = fuzzyKey(trimmed);
  const matches = new Set(allowed.filter((v) => fuzzyKey(v.trim()) === key));
  if (matches.size === 0) return INVALID;
  if (matches.size > 1) return AMBIGUOUS;
  return { status: 'valid', parsed_value: [...matches][0] };
}

function parseString(answer: string, maxLength: number): CrossCheckParseResult {
  const trimmed = answer.trim();
  if (trimmed.length === 0) return INVALID;
  if (Array.from(trimmed).length > maxLength) return INVALID;
  return { status: 'valid', parsed_value: trimmed };
}

// ISO 8601 only: YYYY-MM-DD, optionally followed by THH:mm[:ss[.fraction]] and an optional Z or ±HH:mm offset.
const DATETIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-](\d{2}):(\d{2}))?)?$/;

function isValidIsoDatetime(text: string): boolean {
  const m = DATETIME_PATTERN.exec(text);
  if (!m) return false;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  // setUTCFullYear keeps years 0000-0099 as written; Date.UTC would map them to 1900-1999.
  const calendar = new Date(0);
  calendar.setUTCFullYear(year, month - 1, day);
  if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) {
    return false;
  }
  if (m[4] !== undefined) {
    if (Number(m[4]) > 23 || Number(m[5]) > 59) return false;
    if (m[6] !== undefined && Number(m[6]) > 59) return false;
  }
  if (m[8] !== undefined && (Number(m[8]) > 14 || Number(m[9]) > 59)) return false;
  return true;
}

function parseDatetime(answer: string): CrossCheckParseResult {
  const trimmed = answer.trim();
  if (!isValidIsoDatetime(trimmed)) return INVALID;
  return { status: 'valid', parsed_value: trimmed };
}

/**
 * Parses a raw answer to the declared type of `question`. Never guesses the type from the answer.
 * Throws CrossCheckQuestionContractError if the question itself breaks the contract.
 */
export function parseCrossCheckAnswer(
  question: CrossCheckQuestion,
  answer: string,
  options: CrossCheckParseOptions = {}
): CrossCheckParseResult {
  const q = assertCrossCheckQuestion(question);
  if (typeof answer !== 'string') return INVALID;
  switch (q.type) {
    case 'boolean':
      return parseBoolean(answer);
    case 'number':
      return parseNumber(answer, options);
    case 'enum':
      return parseEnum(answer, q.allowed_values ?? []);
    case 'string':
      return parseString(answer, options.maxLength ?? DEFAULT_STRING_MAX_LENGTH);
    case 'datetime':
      return parseDatetime(answer);
    default:
      return assertNever(q.type);
  }
}
