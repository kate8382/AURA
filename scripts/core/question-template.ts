import fs from 'fs';
import path from 'path';
import { CONFIG_DIR } from '../lib/paths';
import {
  assertCrossCheckQuestion,
  CrossCheckQuestionContractError,
  CrossCheckQuestionRule,
  CrossCheckQuestionType,
} from './cross-check-question';
import type { GenerationRequest } from './select-stored-question';

// Question template for a generation request (3.5). Pure: no LLM, no I/O except loadLeadingQuestionRules.
// `signal_id` is runtime-only and is never written into stored questions (see 1.1).

export type QuestionTemplateRule = 'unknown_signal' | 'id_unavailable' | 'rules_config_invalid';

export class QuestionTemplateError extends Error {
  readonly rule: QuestionTemplateRule;

  constructor(rule: QuestionTemplateRule, message: string) {
    super(`Question template: ${message} [rule: ${rule}]`);
    this.name = 'QuestionTemplateError';
    this.rule = rule;
  }
}

// Question metadata on a signal in config/signal-mapping.json. Both fields are optional.
export interface SignalQuestionMapping {
  description?: string;
  question_type?: string;
  allowed_values?: readonly string[];
}

export interface SignalMappingWithQuestions {
  signals: Record<string, SignalQuestionMapping & { triggers?: readonly string[] }>;
}

export interface QuestionTemplate {
  id: string;
  title: string;
  type: CrossCheckQuestionType;
  allowed_values?: string[];
  signal_id: string;
}

export interface LeadingQuestionRules {
  leadingPrefixes: readonly string[];
  answerHints: readonly string[];
}

export type QuestionValidationRule =
  | CrossCheckQuestionRule
  | 'id_changed'
  | 'type_changed'
  | 'allowed_values_changed'
  | 'names_expected_value'
  | 'leading_prefix'
  | 'contains_answer_hint';

export interface QuestionValidationFailure {
  rule: QuestionValidationRule;
  message: string;
}

export type FilledQuestionResult = { ok: true } | { ok: false; failures: QuestionValidationFailure[] };

export const LEADING_QUESTION_RULES_PATH = path.join(CONFIG_DIR, 'leading-question-rules.json');

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// Unicode NFC, typographic apostrophes to ASCII, lowercase, single spaces.
function normalizeText(value: string): string {
  return value.normalize('NFC').replace(/[\u2018\u2019]/g, "'").toLowerCase().replace(/\s+/g, ' ').trim();
}

// Whole-phrase match on normalized text: the phrase must not be glued to letters or digits.
function containsPhrase(normalizedText: string, normalizedPhrase: string, anchorStart = false): boolean {
  if (normalizedPhrase.length === 0) return false;
  const escaped = normalizedPhrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const start = anchorStart ? '^' : '(?:^|[^\\p{L}\\p{N}])';
  return new RegExp(`${start}${escaped}(?:$|[^\\p{L}\\p{N}])`, 'u').test(normalizedText);
}

function toNormalizedList(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const items = value.map((v) => (typeof v === 'string' ? normalizeText(v) : ''));
  return items.every((v) => v.length > 0) ? items : null;
}

/**
 * Loads the leading-question dictionary (prefixes and answer hints). Throws QuestionTemplateError
 * (`rules_config_invalid`) when the file is missing, is not JSON, or has the wrong shape.
 */
export function loadLeadingQuestionRules(filePath: string = LEADING_QUESTION_RULES_PATH): LeadingQuestionRules {
  const fail = (reason: string): never => {
    throw new QuestionTemplateError('rules_config_invalid', `${filePath} ${reason}`);
  };
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (e) {
    fail(`cannot be read as JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!isRecord(raw)) {
    throw new QuestionTemplateError('rules_config_invalid', `${filePath} must be a JSON object`);
  }
  const prefixes = toNormalizedList(raw.leading_prefixes);
  const hints = toNormalizedList(raw.answer_hints);
  if (!prefixes) fail('leading_prefixes must be a non-empty array of non-empty strings');
  if (!hints) fail('answer_hints must be a non-empty array of non-empty strings');
  return { leadingPrefixes: prefixes!, answerHints: hints! };
}

// Candidate shaped like a cross-check question, so the 1.1 guard validates signal metadata.
function toQuestionCandidate(signalId: string, signal: SignalQuestionMapping): Record<string, unknown> {
  const candidate: Record<string, unknown> = {
    id: signalId,
    title: signal.description?.trim() ? signal.description : signalId,
    type: signal.question_type ?? 'string',
  };
  if (signal.allowed_values !== undefined) candidate.allowed_values = signal.allowed_values;
  return candidate;
}

/**
 * Returns an error message when the signal's question metadata breaks the 1.1 contract, otherwise null.
 * Signals without question metadata are valid.
 */
export function checkSignalQuestionMetadata(signalId: string, signal: unknown): string | null {
  if (!isRecord(signal) || (signal.question_type === undefined && signal.allowed_values === undefined)) return null;
  try {
    assertCrossCheckQuestion(toQuestionCandidate(signalId, signal as SignalQuestionMapping));
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/**
 * Builds a question template for one gap. Type defaults to `string` when the signal has no question_type.
 * The id is `q<N>-<signal-slug>` with N one above the largest existing `q<N>-` id of the case.
 */
export function buildQuestionTemplate(
  request: GenerationRequest,
  signalMapping: SignalMappingWithQuestions,
  existingQuestionIds: readonly string[] = [],
): QuestionTemplate {
  const signal = signalMapping.signals[request.signalId];
  if (!isRecord(signal)) {
    throw new QuestionTemplateError('unknown_signal', `signal ${request.signalId} is not in the signal mapping`);
  }
  const candidate = assertCrossCheckQuestion(toQuestionCandidate(request.signalId, signal));

  const slug = request.signalId
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (slug.length === 0) {
    throw new QuestionTemplateError('id_unavailable', `cannot build a question id from signal ${request.signalId}`);
  }
  let next = 1;
  for (const id of existingQuestionIds) {
    const match = /^q([1-9][0-9]*)-/.exec(id);
    if (match) next = Math.max(next, Number(match[1]) + 1);
  }

  return {
    id: `q${next}-${slug}`,
    title: candidate.title,
    type: candidate.type,
    ...(candidate.allowed_values !== undefined ? { allowed_values: [...(candidate.allowed_values as string[])] } : {}),
    signal_id: request.signalId,
  };
}

/**
 * Checks a filled question against its template. Type, allowed_values and id must match the template.
 * Every title and full_text line (including A:/B: branches) is checked for leading wording.
 * Returns all failures with their rule codes; never throws for a bad question.
 */
export function validateFilledQuestion(
  template: QuestionTemplate,
  filled: unknown,
  rules: LeadingQuestionRules,
): FilledQuestionResult {
  try {
    assertCrossCheckQuestion(filled);
  } catch (e) {
    if (e instanceof CrossCheckQuestionContractError) {
      return { ok: false, failures: [{ rule: e.rule, message: e.message }] };
    }
    throw e;
  }
  const q = filled as Record<string, unknown>;
  const failures: QuestionValidationFailure[] = [];

  if (q.id !== template.id) {
    failures.push({ rule: 'id_changed', message: `id must stay ${template.id}, got ${String(q.id)}` });
  }
  if (q.type !== template.type) {
    failures.push({ rule: 'type_changed', message: `type must stay ${template.type}, got ${String(q.type)}` });
  }
  const expectedValues = template.allowed_values;
  const filledValues = q.allowed_values as string[] | undefined;
  const sameValues =
    expectedValues === undefined
      ? filledValues === undefined
      : filledValues !== undefined &&
        filledValues.length === expectedValues.length &&
        filledValues.every((v, i) => v === expectedValues[i]);
  if (!sameValues) {
    failures.push({ rule: 'allowed_values_changed', message: 'allowed_values must match the template' });
  }

  const sources: [string, string][] = [['title', String(q.title)]];
  if (typeof q.full_text === 'string') sources.push(['full_text', q.full_text]);
  if (Array.isArray(q.full_text)) q.full_text.forEach((line, i) => sources.push([`full_text[${i}]`, String(line)]));

  const namedValues =
    template.type === 'enum' ? template.allowed_values ?? [] : template.type === 'boolean' ? ['true', 'false'] : [];

  for (const [where, text] of sources) {
    const normalized = normalizeText(text);
    // A:/B: branch labels precede the sentence; the prefix rule looks at the sentence itself.
    const sentence = normalized.replace(/^[a-z]\s*:\s*/, '');
    for (const value of namedValues) {
      if (containsPhrase(normalized, normalizeText(value))) {
        failures.push({ rule: 'names_expected_value', message: `${where} names the value "${value}"` });
      }
    }
    for (const prefix of rules.leadingPrefixes) {
      if (containsPhrase(sentence, normalizeText(prefix), true)) {
        failures.push({ rule: 'leading_prefix', message: `${where} starts with leading wording "${prefix}"` });
      }
    }
    for (const hint of rules.answerHints) {
      if (containsPhrase(normalized, hint)) {
        failures.push({ rule: 'contains_answer_hint', message: `${where} contains answer hint "${hint}"` });
      }
    }
  }

  return failures.length === 0 ? { ok: true } : { ok: false, failures };
}
