// Closed set of validation statuses for a parsed cross-check answer (v0.4.0, #228).
// This is the only place where these statuses are declared. The parser (2.x) and the audit
// validator (1.6) import from here. Runtime only: it is not used by the case validator and
// does not change real_cases/, synthetic_cases/ or existing audit records.

export const CROSS_CHECK_VALIDATION_STATUSES = [
  // Parsed to the declared question type.
  'valid',
  // More than one reading, or a partial multi-part answer. Does NOT count toward evasion_attempts.
  'ambiguous',
  // Contradicts an earlier answer to the same question id.
  'evasion',
  // Explicit refusal to answer.
  'refusal',
  // Cannot be parsed to the declared type. This is a technical parsing outcome, not a behavioural verdict.
  // Dialogue/session layers (2.x, 4.1) should ask a clarifying question in a human format
  // (for example, with a YYYY-MM-DD example) instead of blocking the user or counting evasion_attempts.
  'invalid_format',
] as const;

export type CrossCheckValidationStatus = (typeof CROSS_CHECK_VALIDATION_STATUSES)[number];

export const isCrossCheckValidationStatus = (value: unknown): value is CrossCheckValidationStatus =>
  typeof value === 'string' &&
  (CROSS_CHECK_VALIDATION_STATUSES as readonly string[]).includes(value);

const assertNever = (value: never): never => {
  throw new Error(`Unhandled cross-check validation status: ${String(value)}`);
};

// Exhaustive switch: adding or removing a status fails `tsc --noEmit` on `assertNever`.
export const describeCrossCheckValidationStatus = (status: CrossCheckValidationStatus): string => {
  switch (status) {
    case 'valid':
      return 'parsed to the declared type';
    case 'ambiguous':
      return 'more than one reading or a partial multi-part answer; not counted toward evasion_attempts';
    case 'evasion':
      return 'contradicts an earlier answer to the same question id';
    case 'refusal':
      return 'explicit refusal';
    case 'invalid_format':
      return 'cannot be parsed to the declared type; ask a clarifying question, do not count evasion_attempts';
    default:
      return assertNever(status);
  }
};
