// Attempt counters for cross-check answers (v0.4.0, #237).
// Pure functions: the result of a classification is counted into a new object. Nothing is written to case files.
// The counters live only in the runtime session (4.1, not yet implemented).

import type { CrossCheckValidationStatus } from '../core/cross-check-validation-status';

export type CrossCheckAttemptCounters = {
  evasion_attempts: number;
  refusal_attempts: number;
};

export const ZERO_CROSS_CHECK_ATTEMPTS: CrossCheckAttemptCounters = Object.freeze({
  evasion_attempts: 0,
  refusal_attempts: 0,
});

// Counting rules by parser/classifier status:
// - `evasion` increments evasion_attempts only.
// - `refusal` increments refusal_attempts only. An explicit refusal is not a contradiction.
// - `valid`, `ambiguous` and `invalid_format` leave both counters unchanged.
export function countCrossCheckAttempt(
  counters: CrossCheckAttemptCounters,
  status: CrossCheckValidationStatus
): CrossCheckAttemptCounters {
  switch (status) {
    case 'evasion':
      return { ...counters, evasion_attempts: counters.evasion_attempts + 1 };
    case 'refusal':
      return { ...counters, refusal_attempts: counters.refusal_attempts + 1 };
    case 'valid':
    case 'ambiguous':
    case 'invalid_format':
      return { ...counters };
    default:
      return assertNever(status);
  }
}

// Applies countCrossCheckAttempt for each status in order, starting from `initial` (not mutated).
export function countCrossCheckAttempts(
  initial: CrossCheckAttemptCounters,
  statuses: readonly CrossCheckValidationStatus[]
): CrossCheckAttemptCounters {
  return statuses.reduce(countCrossCheckAttempt, { ...initial });
}

function assertNever(value: never): never {
  throw new Error(`unexpected validation status: ${String(value)}`);
}
