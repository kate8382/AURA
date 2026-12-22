import {
  CROSS_CHECK_VALIDATION_STATUSES,
  CrossCheckValidationStatus,
  isCrossCheckValidationStatus,
} from '../../core/cross-check-validation-status';

// Exhaustive switch: if a status is added or removed, `tsc --noEmit` fails on `assertNever`.
const describeStatus = (status: CrossCheckValidationStatus): string => {
  switch (status) {
    case 'valid':
      return 'parsed';
    case 'ambiguous':
      return 'ambiguous';
    case 'evasion':
      return 'evasion';
    case 'refusal':
      return 'refusal';
    case 'invalid_format':
      return 'invalid';
    default:
      return assertNever(status);
  }
};

const assertNever = (value: never): never => {
  throw new Error(`Unhandled status: ${String(value)}`);
};

describe('cross-check validation statuses', () => {
  it('has exactly the five documented statuses', () => {
    expect([...CROSS_CHECK_VALIDATION_STATUSES].sort()).toEqual(
      ['ambiguous', 'evasion', 'invalid_format', 'refusal', 'valid'],
    );
  });

  it('has no duplicate entries', () => {
    expect(new Set(CROSS_CHECK_VALIDATION_STATUSES).size).toBe(CROSS_CHECK_VALIDATION_STATUSES.length);
  });

  it('handles every status in an exhaustive switch', () => {
    for (const status of CROSS_CHECK_VALIDATION_STATUSES) {
      expect(describeStatus(status)).toEqual(expect.any(String));
    }
  });

  it('accepts only the closed set in the guard', () => {
    for (const status of CROSS_CHECK_VALIDATION_STATUSES) {
      expect(isCrossCheckValidationStatus(status)).toBe(true);
    }
    for (const value of ['Valid', ' valid', 'review', '', null, undefined, 1]) {
      expect(isCrossCheckValidationStatus(value)).toBe(false);
    }
  });
});
