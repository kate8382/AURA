// Runtime contract for cross-check questions (v0.4.0, #226).
// `allowed_values` is a runtime-only field: it is not written into stored cases in real_cases/ and synthetic_cases/.
// `ambiguous` answers are not counted in `evasion_attempts`.

export const CROSS_CHECK_QUESTION_TYPES = ['boolean', 'enum', 'number', 'string', 'datetime'] as const;

export type CrossCheckQuestionType = (typeof CROSS_CHECK_QUESTION_TYPES)[number];

export type CrossCheckQuestion = {
  id: string;
  title: string;
  type: CrossCheckQuestionType;
  full_text?: string | string[];
  // Required (non-empty) for `enum`, forbidden for every other type.
  allowed_values?: string[];
};

export type CrossCheckQuestionRule =
  | 'not_an_object'
  | 'invalid_id'
  | 'invalid_title'
  | 'unknown_type'
  | 'invalid_full_text'
  | 'enum_requires_allowed_values'
  | 'enum_duplicate_allowed_values'
  | 'allowed_values_forbidden_for_type';

export class CrossCheckQuestionContractError extends Error {
  readonly rule: CrossCheckQuestionRule;

  constructor(rule: CrossCheckQuestionRule, message: string) {
    super(`Invalid cross-check question: ${message} [rule: ${rule}]`);
    this.name = 'CrossCheckQuestionContractError';
    this.rule = rule;
  }
}

const isNonEmptyString = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

/**
 * Validates a cross-check question against the typed contract.
 * Returns the same object (no fields added or removed) or throws CrossCheckQuestionContractError naming the broken rule.
 */
export function assertCrossCheckQuestion(input: unknown): CrossCheckQuestion {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new CrossCheckQuestionContractError('not_an_object', 'question must be an object');
  }
  const q = input as Record<string, unknown>;

  if (!isNonEmptyString(q.id)) {
    throw new CrossCheckQuestionContractError('invalid_id', 'id must be a non-empty string');
  }
  if (!isNonEmptyString(q.title)) {
    throw new CrossCheckQuestionContractError('invalid_title', `title must be a non-empty string (id: ${q.id})`);
  }
  if (typeof q.type !== 'string' || !(CROSS_CHECK_QUESTION_TYPES as readonly string[]).includes(q.type)) {
    throw new CrossCheckQuestionContractError(
      'unknown_type',
      `type must be one of ${CROSS_CHECK_QUESTION_TYPES.join(', ')} (id: ${q.id})`
    );
  }

  if (q.full_text !== undefined) {
    const fullText = q.full_text;
    const valid = Array.isArray(fullText)
      ? fullText.length > 0 && fullText.every(isNonEmptyString)
      : isNonEmptyString(fullText);
    if (!valid) {
      throw new CrossCheckQuestionContractError(
        'invalid_full_text',
        `full_text must be a non-empty string or a non-empty array of non-empty strings (id: ${q.id})`
      );
    }
  }

  // `null` counts as present: it is rejected for every type, including enum.
  const hasAllowedValues = q.allowed_values !== undefined;

  if (q.type === 'enum') {
    const values = q.allowed_values;
    if (!Array.isArray(values) || values.length === 0 || !values.every(isNonEmptyString)) {
      throw new CrossCheckQuestionContractError(
        'enum_requires_allowed_values',
        `enum question requires allowed_values as a non-empty array of non-empty strings (id: ${q.id})`
      );
    }
    const normalized = new Set(values.map((v) => v.trim().toLowerCase()));
    if (normalized.size !== values.length) {
      throw new CrossCheckQuestionContractError(
        'enum_duplicate_allowed_values',
        `enum allowed_values must not contain duplicates (id: ${q.id})`
      );
    }
  } else if (hasAllowedValues) {
    throw new CrossCheckQuestionContractError(
      'allowed_values_forbidden_for_type',
      `allowed_values is only allowed for enum, got ${q.type} (id: ${q.id})`
    );
  }

  return input as CrossCheckQuestion;
}
