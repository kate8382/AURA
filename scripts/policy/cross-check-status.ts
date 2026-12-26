// Evasion and refusal detection for cross-check answers (v0.4.0, #235).
// Deterministic, English-first, no ML. Builds on the type parser (cross-check-answer-parser.ts, #234).

import type { CrossCheckAnswer } from '../core/cross-check-answer';
import type { CrossCheckQuestion } from '../core/cross-check-question';
import type { CrossCheckValidationStatus } from '../core/cross-check-validation-status';
import type { CrossCheckParseOptions, CrossCheckParseStatus } from './cross-check-answer-parser';
import { answerKey, isExplicitRefusal, parseCrossCheckAnswer } from './cross-check-answer-parser';

export type CrossCheckClassification =
  | { status: 'valid'; parsed_value: string | number | boolean }
  | { status: Exclude<CrossCheckValidationStatus, 'valid'> };

// Types whose parsed values form a closed set. Boolean and enum answers that parse to the same value are
// the same answer (`yes`, `y`, `correct`). Other types, or a previous answer that does not parse, use answerKey.
const VALUE_TYPES: ReadonlySet<string> = new Set(['boolean', 'enum']);

function sameAnswer(
  question: CrossCheckQuestion,
  previous: string,
  current: string,
  options: CrossCheckParseOptions
): boolean {
  if (VALUE_TYPES.has(question.type)) {
    const a = parseCrossCheckAnswer(question, previous, options);
    const b = parseCrossCheckAnswer(question, current, options);
    if (a.status === 'valid' && b.status === 'valid') return a.parsed_value === b.parsed_value;
  }
  return answerKey(previous) === answerKey(current);
}

// `evasion` when the answer is for another question, or when it differs from the latest earlier answer
// for the same question id. This applies the contradiction idea of the 3.5 rule in CrossCheckAdapter scoreDialogue,
// with this module's own normalization (see docs/SCRIPTS.md section 8a).
export function detectEvasion(
  question: CrossCheckQuestion,
  answer: CrossCheckAnswer,
  history: readonly CrossCheckAnswer[],
  options: CrossCheckParseOptions = {}
): boolean {
  if (answer.question_id !== question.id) return true;
  const earlier = history.filter((h) => h.question_id === question.id && h.turn_index < answer.turn_index);
  if (earlier.length === 0) return false;
  const previous = earlier.reduce((latest, h) => (h.turn_index > latest.turn_index ? h : latest));
  return !sameAnswer(question, previous.raw_text, answer.raw_text, options);
}

// Precedence: `refusal` overrides `valid` and `invalid_format`; `evasion` overrides only `valid`.
// `refusal` wins over `evasion`. `ambiguous` is never overridden.
export function resolveCrossCheckStatus(
  parseStatus: CrossCheckParseStatus,
  signals: { refusal: boolean; evasion: boolean }
): CrossCheckValidationStatus {
  if (signals.refusal && parseStatus !== 'ambiguous') return 'refusal';
  if (parseStatus !== 'valid') return parseStatus;
  if (signals.evasion) return 'evasion';
  return 'valid';
}

function assertNever(value: never): never {
  throw new Error(`unexpected validation status: ${String(value)}`);
}

// Order of checks (single rule, also documented in docs/SCRIPTS.md section 8a):
// 1. `refusal` is a whole-answer match against a closed list, independent of the question, so it is checked first.
//    It wins over `evasion` for any question id.
// 2. A `question_id` mismatch is `evasion`. The answer is not parsed against this question's type.
// 3. Otherwise the answer is parsed by `question.type`, and `evasion` is checked against the latest earlier answer.
// `history` is every earlier answer in the session; answers for other ids are ignored by the detectors.
export function classifyCrossCheckAnswer(
  question: CrossCheckQuestion,
  answer: CrossCheckAnswer,
  history: readonly CrossCheckAnswer[] = [],
  options: CrossCheckParseOptions = {}
): CrossCheckClassification {
  const refusal = isExplicitRefusal(answer.raw_text);
  if (answer.question_id !== question.id) {
    return { status: refusal ? 'refusal' : 'evasion' };
  }
  const parsed = parseCrossCheckAnswer(question, answer.raw_text, options);
  const status = resolveCrossCheckStatus(parsed.status, {
    refusal,
    evasion: parsed.status === 'valid' && detectEvasion(question, answer, history, options),
  });
  switch (status) {
    case 'valid':
      if (parsed.status !== 'valid') throw new Error('a valid status requires a valid parse');
      return { status, parsed_value: parsed.parsed_value };
    case 'refusal':
    case 'evasion':
    case 'ambiguous':
    case 'invalid_format':
      return { status };
    default:
      return assertNever(status);
  }
}
