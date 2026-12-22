import {
  CROSS_CHECK_VALIDATION_STATUSES,
  describeCrossCheckValidationStatus,
  isCrossCheckValidationStatus,
} from '../../core/cross-check-validation-status';

describe('cross-check validation statuses', () => {
  it('has exactly the five documented statuses', () => {
    expect([...CROSS_CHECK_VALIDATION_STATUSES].sort()).toEqual(
      ['ambiguous', 'evasion', 'invalid_format', 'refusal', 'valid'],
    );
  });

  it('has no duplicate entries', () => {
    expect(new Set(CROSS_CHECK_VALIDATION_STATUSES).size).toBe(CROSS_CHECK_VALIDATION_STATUSES.length);
  });

  it('describes each status with its rule', () => {
    expect(describeCrossCheckValidationStatus('valid')).toBe('parsed to the declared type');
    expect(describeCrossCheckValidationStatus('ambiguous')).toContain('not counted toward evasion_attempts');
    expect(describeCrossCheckValidationStatus('evasion')).toBe('contradicts an earlier answer to the same question id');
    expect(describeCrossCheckValidationStatus('refusal')).toBe('explicit refusal');
    expect(describeCrossCheckValidationStatus('invalid_format')).toContain('do not count evasion_attempts');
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
