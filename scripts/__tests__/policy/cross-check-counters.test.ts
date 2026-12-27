import {
  countCrossCheckAttempt,
  countCrossCheckAttempts,
  ZERO_CROSS_CHECK_ATTEMPTS,
  type CrossCheckAttemptCounters,
} from '../../policy/cross-check-counters';
import { classifyCrossCheckAnswer } from '../../policy/cross-check-status';
import type { CrossCheckAnswer } from '../../core/cross-check-answer';
import type { CrossCheckQuestion } from '../../core/cross-check-question';
import type { CrossCheckValidationStatus } from '../../core/cross-check-validation-status';

describe('countCrossCheckAttempt', () => {
  const start: CrossCheckAttemptCounters = { evasion_attempts: 1, refusal_attempts: 4 };

  it.each<[CrossCheckValidationStatus, CrossCheckAttemptCounters]>([
    ['evasion', { evasion_attempts: 2, refusal_attempts: 4 }],
    ['refusal', { evasion_attempts: 1, refusal_attempts: 5 }],
    ['valid', { evasion_attempts: 1, refusal_attempts: 4 }],
    ['ambiguous', { evasion_attempts: 1, refusal_attempts: 4 }],
    ['invalid_format', { evasion_attempts: 1, refusal_attempts: 4 }],
  ])('status %s from non-zero counters gives the expected counters', (status, expected) => {
    expect(countCrossCheckAttempt(start, status)).toEqual(expected);
  });

  it('never increments evasion_attempts on refusal, nor refusal_attempts on evasion', () => {
    expect(countCrossCheckAttempt(ZERO_CROSS_CHECK_ATTEMPTS, 'refusal').evasion_attempts).toBe(0);
    expect(countCrossCheckAttempt(ZERO_CROSS_CHECK_ATTEMPTS, 'evasion').refusal_attempts).toBe(0);
  });
});

describe('countCrossCheckAttempts', () => {
  it.each<[string, CrossCheckValidationStatus[], CrossCheckAttemptCounters]>([
    [
      '3 evasion, 2 refusal and valid, ambiguous, invalid_format',
      ['evasion', 'valid', 'refusal', 'evasion', 'ambiguous', 'evasion', 'refusal', 'invalid_format'],
      { evasion_attempts: 3, refusal_attempts: 2 },
    ],
    ['only non-counting statuses', ['valid', 'ambiguous', 'invalid_format'], { evasion_attempts: 0, refusal_attempts: 0 }],
    ['empty sequence', [], { evasion_attempts: 0, refusal_attempts: 0 }],
  ])('%s', (_name, statuses, expected) => {
    expect(countCrossCheckAttempts(ZERO_CROSS_CHECK_ATTEMPTS, statuses)).toEqual(expected);
  });

  it('keeps the starting counters for non-counting statuses', () => {
    const start = { evasion_attempts: 2, refusal_attempts: 1 };
    expect(countCrossCheckAttempts(start, ['valid', 'ambiguous', 'invalid_format'])).toEqual(start);
  });

  it('does not mutate the input counters or statuses', () => {
    const start = Object.freeze({ evasion_attempts: 1, refusal_attempts: 1 });
    const statuses = Object.freeze(['evasion', 'refusal'] as CrossCheckValidationStatus[]);
    const result = countCrossCheckAttempts(start, statuses);
    expect(result).toEqual({ evasion_attempts: 2, refusal_attempts: 2 });
    expect(start).toEqual({ evasion_attempts: 1, refusal_attempts: 1 });
    expect(statuses).toEqual(['evasion', 'refusal']);
  });
});

describe('counting classifier output', () => {
  const Q: CrossCheckQuestion = { id: 'q1', title: 't', type: 'boolean', full_text: 'Sure?' };
  const answer = (raw_text: string, turn_index: number): CrossCheckAnswer => ({
    question_id: 'q1',
    raw_text,
    turn_index,
    timestamp: '2026-12-27T10:00:00.000Z',
  });

  it('counts statuses produced by classifyCrossCheckAnswer across a session', () => {
    // yes (valid), no (contradicts yes -> evasion), no comment (refusal)
    const answers = [answer('yes', 1), answer('no', 2), answer('no comment', 3)];
    const statuses: CrossCheckValidationStatus[] = [];
    answers.forEach((a, i) => {
      statuses.push(classifyCrossCheckAnswer(Q, a, answers.slice(0, i)).status);
    });
    expect(statuses).toEqual(['valid', 'evasion', 'refusal']);
    expect(countCrossCheckAttempts(ZERO_CROSS_CHECK_ATTEMPTS, statuses)).toEqual({
      evasion_attempts: 1,
      refusal_attempts: 1,
    });
  });
});
