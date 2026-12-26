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

// `evasion` when the answer is for another question, or when it contradicts the latest earlier answer
// for the same question id. This is the 3.5 rule from CrossCheckAdapter scoreDialogue (token-level comparison),
// but each token is compared with fuzzyKey, so an obfuscated repeat of the same word is not a contradiction.
export function detectEvasion(
  question: CrossCheckQuestion,
  answer: CrossCheckAnswer,
  history: readonly CrossCheckAnswer[]
): boolean {
  if (answer.question_id !== question.id) return true;
  const earlier = history.filter((h) => h.question_id === question.id && h.turn_index < answer.turn_index);
  if (earlier.length === 0) return false;
  const previous = earlier.reduce((latest, h) => (h.turn_index > latest.turn_index ? h : latest));
  return answerKey(previous.raw_text) !== answerKey(answer.raw_text);
}

// Precedence: only a `valid` parse can be overridden. `refusal` wins over `evasion`, because an explicit
// refusal is also a change from an earlier answer. `ambiguous` and `invalid_format` are kept as they are.
export function resolveCrossCheckStatus(
  parseStatus: CrossCheckParseStatus,
  signals: { refusal: boolean; evasion: boolean }
): CrossCheckValidationStatus {
  if (parseStatus !== 'valid') return parseStatus;
  if (signals.refusal) return 'refusal';
  if (signals.evasion) return 'evasion';
  return 'valid';
}

// Parses the answer, runs both detectors and applies the precedence rule.
// `history` is every earlier answer in the session; answers for other ids are ignored by the detectors.
export function classifyCrossCheckAnswer(
  question: CrossCheckQuestion,
  answer: CrossCheckAnswer,
  history: readonly CrossCheckAnswer[] = [],
  options: CrossCheckParseOptions = {}
): CrossCheckClassification {
  const parsed = parseCrossCheckAnswer(question, answer.raw_text, options);
  if (parsed.status !== 'valid') return { status: parsed.status };
  const status = resolveCrossCheckStatus('valid', {
    refusal: isExplicitRefusal(answer.raw_text),
    evasion: detectEvasion(question, answer, history),
  });
  if (status === 'valid') return { status, parsed_value: parsed.parsed_value };
  return { status };
}
