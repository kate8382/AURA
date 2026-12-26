import { classifyCrossCheckAnswer, detectEvasion, resolveCrossCheckStatus } from '../../policy/cross-check-status';
import { isExplicitRefusal } from '../../policy/cross-check-answer-parser';
import type { CrossCheckAnswer } from '../../core/cross-check-answer';
import type { CrossCheckQuestion } from '../../core/cross-check-question';

const STRING_Q: CrossCheckQuestion = { id: 'q1', title: 'Question', type: 'string' };
const BOOLEAN_Q: CrossCheckQuestion = { id: 'q2', title: 'Question', type: 'boolean' };

const answer = (question_id: string, raw_text: string, turn_index: number): CrossCheckAnswer => ({
  question_id,
  raw_text,
  turn_index,
  timestamp: '2026-12-21T18:51:37.000Z',
});

describe('isExplicitRefusal', () => {
  it.each([
    ['I refuse to answer', true],
    ["I can't answer.", true],
    ['i cant answer', true],
    ["i don't want to answer", true],
    ["I'm not going to answer", true],
    ['i can answer', false],
    ['i want to answer', false],
    ['i cannot tell you', false],
    ['No comment', true],
    ['N0 C0mment', true],
    ['no comment, but yes', false],
    ['Nobody knows', false],
    ['', false],
  ])('%j -> %s', (text, expected) => {
    expect(isExplicitRefusal(text)).toBe(expected);
  });
});

describe('detectEvasion', () => {
  it.each([
    ['contradicts the earlier answer for the same id', 'beta', 2, 'q1', true],
    ['repeats the earlier answer with different case and punctuation', 'Alpha!', 2, 'q1', false],
    ['repeats the earlier answer obfuscated with leet digits', '4lpha', 2, 'q1', false],
    ['has no earlier answer at a lower turn index (same turn is not earlier)', 'alpha', 1, 'q1', false],
    ['answers a different question', 'alpha', 2, 'q2', true],
  ])('%s -> evasion: %s', (_name, text, turn, questionId, expected) => {
    const history = [answer('q1', 'alpha', 1)];
    expect(detectEvasion(STRING_Q, answer(questionId, text, turn), history)).toBe(expected);
  });

  it('compares with the latest earlier answer for the same id, not with other ids', () => {
    const history = [answer('q1', 'alpha', 1), answer('q2', 'yes', 2), answer('q1', 'beta', 3)];
    expect(detectEvasion(STRING_Q, answer('q1', 'beta', 4), history)).toBe(false);
    expect(detectEvasion(STRING_Q, answer('q1', 'alpha', 4), history)).toBe(true);
  });
});

describe('resolveCrossCheckStatus precedence', () => {
  it.each([
    ['valid', { refusal: true, evasion: false }, 'refusal'],
    ['valid', { refusal: false, evasion: true }, 'evasion'],
    ['valid', { refusal: true, evasion: true }, 'refusal'],
    ['valid', { refusal: false, evasion: false }, 'valid'],
    ['invalid_format', { refusal: true, evasion: true }, 'invalid_format'],
    ['ambiguous', { refusal: false, evasion: true }, 'ambiguous'],
  ] as const)('parse %s with %j -> %s', (parseStatus, signals, expected) => {
    expect(resolveCrossCheckStatus(parseStatus, signals)).toBe(expected);
  });
});

describe('classifyCrossCheckAnswer', () => {
  it('returns refusal for a valid string answer that is an explicit refusal', () => {
    expect(classifyCrossCheckAnswer(STRING_Q, answer('q1', 'I refuse to answer', 1))).toEqual({ status: 'refusal' });
  });

  it('returns evasion for a valid boolean answer that contradicts the earlier answer', () => {
    const history = [answer('q2', 'yes', 1)];
    expect(classifyCrossCheckAnswer(BOOLEAN_Q, answer('q2', 'no', 2), history)).toEqual({ status: 'evasion' });
  });

  it('returns evasion for a valid answer given to another question', () => {
    expect(classifyCrossCheckAnswer(BOOLEAN_Q, answer('q9', 'yes', 1))).toEqual({ status: 'evasion' });
  });

  it('keeps parsed_value for a valid answer with no evasion or refusal', () => {
    expect(classifyCrossCheckAnswer(BOOLEAN_Q, answer('q2', 'yes', 1))).toEqual({ status: 'valid', parsed_value: true });
  });

  it('does not override ambiguous or invalid_format with evasion', () => {
    expect(classifyCrossCheckAnswer(BOOLEAN_Q, answer('q9', 'yes no', 1))).toEqual({ status: 'ambiguous' });
    expect(classifyCrossCheckAnswer(BOOLEAN_Q, answer('q9', 'maybe', 1))).toEqual({ status: 'invalid_format' });
  });
});
