// Runtime contract for a user's answer to a cross-check question (v0.4.0, #227).
// Lives only in the runtime session (4.1). It is never written to real_cases/ or synthetic_cases/,
// and the case validator does not use it. The shape is closed: exactly these four fields, no metadata.

export const CROSS_CHECK_ANSWER_FIELDS = ['question_id', 'raw_text', 'turn_index', 'timestamp'] as const;

export type CrossCheckAnswer = {
  // Non-empty string. It is only checked for shape here; matching it against a real question is done in 1.7.
  question_id: string;
  raw_text: string;
  turn_index: number;
  // Strict ISO 8601 date-time with a timezone, e.g. 2026-12-21T18:51:37.000Z or 2026-12-21T18:51:37+02:00.
  timestamp: string;
};

export type CrossCheckAnswerRule =
  | 'not_an_object'
  | 'missing_field'
  | 'unexpected_field'
  | 'invalid_question_id'
  | 'invalid_raw_text'
  | 'invalid_turn_index'
  | 'invalid_timestamp';

export class CrossCheckAnswerContractError extends Error {
  readonly rule: CrossCheckAnswerRule;

  constructor(rule: CrossCheckAnswerRule, message: string) {
    super(`Invalid cross-check answer: ${message} [rule: ${rule}]`);
    this.name = 'CrossCheckAnswerContractError';
    this.rule = rule;
  }
}

const ISO_8601_DATETIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,9})?(Z|([+-])(\d{2}):(\d{2}))$/;

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

const isLeapYear = (year: number): boolean => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

const isNonEmptyString = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

// The regex checks the shape. The rest is checked here: calendar days, clock ranges (leap seconds are rejected)
// and offsets, which must stay within ±14:00, the widest real-world offset.
const isValidIso8601 = (value: unknown): value is string => {
  if (typeof value !== 'string') return false;
  const m = ISO_8601_DATETIME.exec(value);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  if (month < 1 || month > 12) return false;
  const maxDay = month === 2 && isLeapYear(year) ? 29 : DAYS_IN_MONTH[month - 1];
  if (day < 1 || day > maxDay) return false;
  if (hour > 23 || minute > 59 || second > 59) return false;
  if (m[9] !== undefined) {
    const offsetHours = Number(m[10]);
    const offsetMinutes = Number(m[11]);
    if (offsetMinutes > 59 || offsetHours > 14 || (offsetHours === 14 && offsetMinutes !== 0)) return false;
  }
  return true;
};

/**
 * Validates a cross-check answer against the closed four-field contract.
 * Returns the same object (no fields added or removed) or throws CrossCheckAnswerContractError naming the broken rule.
 */
export function assertCrossCheckAnswer(input: unknown): CrossCheckAnswer {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new CrossCheckAnswerContractError('not_an_object', 'answer must be an object');
  }
  const a = input as Record<string, unknown>;

  for (const field of CROSS_CHECK_ANSWER_FIELDS) {
    if (a[field] === undefined) {
      throw new CrossCheckAnswerContractError('missing_field', `${field} is required`);
    }
  }

  for (const key of Object.keys(a)) {
    if (!(CROSS_CHECK_ANSWER_FIELDS as readonly string[]).includes(key)) {
      throw new CrossCheckAnswerContractError('unexpected_field', `field ${key} is not allowed`);
    }
  }

  if (!isNonEmptyString(a.question_id)) {
    throw new CrossCheckAnswerContractError('invalid_question_id', 'question_id must be a non-empty string');
  }
  if (typeof a.raw_text !== 'string') {
    throw new CrossCheckAnswerContractError('invalid_raw_text', `raw_text must be a string (question_id: ${a.question_id})`);
  }
  if (!Number.isSafeInteger(a.turn_index) || (a.turn_index as number) < 0) {
    throw new CrossCheckAnswerContractError(
      'invalid_turn_index',
      `turn_index must be a non-negative integer (question_id: ${a.question_id})`
    );
  }
  if (!isValidIso8601(a.timestamp)) {
    throw new CrossCheckAnswerContractError(
      'invalid_timestamp',
      `timestamp must be ISO 8601 with a timezone (question_id: ${a.question_id})`
    );
  }

  return input as CrossCheckAnswer;
}
