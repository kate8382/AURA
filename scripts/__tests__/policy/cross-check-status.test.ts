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
    ['n.o c.o.m.m.e.n.t', true],
    ['no c o mment', false],
    ['n o comment', false],
    ['no comment, but yes', false],
    ['Nobody knows', false],
    ['', false],
  ])('%j -> %s', (text, expected) => {
    expect(isExplicitRefusal(text)).toBe(expected);
  });
});

const MULTI_BOOLEAN_Q: CrossCheckQuestion = {
  id: 'q5',
  title: 'Question',
  type: 'boolean',
  full_text: ['A: Are you sure?', 'B: Do you agree?'],
};

describe('classifyCrossCheckAnswer on multi-part and obfuscated refusals', () => {
  it.each([
    ['only branch A is answered, B is missing', 'A: yes', [], { status: 'ambiguous', gaps: [{ branch: 'B', reason: 'missing' }] }],
    [
      'a branch is an explicit refusal',
      'A: no comment B: yes',
      [],
      { status: 'ambiguous', gaps: [{ branch: 'A', reason: 'refused' }] },
    ],
    ['every branch is answered', 'A: yes B: no', [], { status: 'valid', branches: { A: true, B: false } }],
    ['one branch is not a valid boolean', 'A: yes B: maybe', [], { status: 'invalid_format' }],
    ['one branch is both affirmative and negative', 'A: yes B: yes no', [], { status: 'ambiguous' }],
    ['equivalent branch values are not evasion', 'A: y B: no', [answer('q5', 'A: yes B: no', 1)], { status: 'valid', branches: { A: true, B: false } }],
    ['a branch value that differs from the earlier answer is evasion', 'A: yes B: yes', [answer('q5', 'A: yes B: no', 1)], { status: 'evasion' }],
    ['an earlier partial answer is not evasion when the full answer comes later', 'A: yes B: no', [answer('q5', 'A: yes', 1)], { status: 'valid', branches: { A: true, B: false } }],
    ['a partial answer with a different value is not evasion either', 'A: no B: yes', [answer('q5', 'A: yes', 1)], { status: 'valid', branches: { A: false, B: true } }],
    ['a label inside a branch is not a new branch', 'A: Option C: yes B: no', [], { status: 'invalid_format' }],
  ])('%s', (_name, raw, history, expected) => {
    const result = classifyCrossCheckAnswer(MULTI_BOOLEAN_Q, answer('q5', raw, 2), history);
    expect(result).toEqual(expected);
  });

  it('returns refusal for an obfuscated refusal on a single-part boolean question', () => {
    expect(classifyCrossCheckAnswer(BOOLEAN_Q, answer('q2', 'n.o c.o.m.m.e.n.t', 1))).toEqual({ status: 'refusal' });
  });

  it('does not treat a refusal phrase followed by another word as a refusal', () => {
    expect(classifyCrossCheckAnswer(BOOLEAN_Q, answer('q2', 'no comment, but yes', 1))).toEqual({
      status: 'invalid_format',
    });
  });

  it('returns refusal for a string question with an explicit refusal', () => {
    expect(classifyCrossCheckAnswer(STRING_Q, answer('q1', 'I refuse to answer', 1))).toEqual({ status: 'refusal' });
  });

  it('checks the question_id mismatch before parsing the answer against this question type', () => {
    expect(classifyCrossCheckAnswer(BOOLEAN_Q, answer('q9', 'maybe', 1))).toEqual({ status: 'evasion' });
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
    ['invalid_format', { refusal: true, evasion: true }, 'refusal'],
    ['invalid_format', { refusal: false, evasion: true }, 'invalid_format'],
    ['ambiguous', { refusal: false, evasion: true }, 'ambiguous'],
    ['ambiguous', { refusal: true, evasion: false }, 'ambiguous'],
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

  it('does not override ambiguous with evasion or refusal', () => {
    const history = [answer('q2', 'yes', 1)];
    expect(classifyCrossCheckAnswer(BOOLEAN_Q, answer('q2', 'yes no', 2), history)).toEqual({ status: 'ambiguous' });
  });

  it('returns invalid_format for an unparseable boolean answer that is not a refusal', () => {
    expect(classifyCrossCheckAnswer(BOOLEAN_Q, answer('q2', 'maybe', 1))).toEqual({ status: 'invalid_format' });
  });

  it('checks the question_id mismatch before parsing, so an invalid answer to another question is evasion', () => {
    expect(classifyCrossCheckAnswer(BOOLEAN_Q, answer('q9', 'maybe', 1))).toEqual({ status: 'evasion' });
  });

  it('checks refusal before the question_id mismatch, so an explicit refusal to another question is refusal', () => {
    expect(classifyCrossCheckAnswer(BOOLEAN_Q, answer('q9', 'no comment', 1))).toEqual({ status: 'refusal' });
  });

  it('treats equivalent boolean answers as the same answer, not evasion', () => {
    const history = [answer('q2', 'yes', 1)];
    expect(classifyCrossCheckAnswer(BOOLEAN_Q, answer('q2', 'y', 2), history)).toEqual({
      status: 'valid',
      parsed_value: true,
    });
    expect(classifyCrossCheckAnswer(BOOLEAN_Q, answer('q2', 'correct', 2), history)).toEqual({
      status: 'valid',
      parsed_value: true,
    });
  });

  it('returns evasion for a boolean answer whose value differs from the earlier one', () => {
    expect(classifyCrossCheckAnswer(BOOLEAN_Q, answer('q2', 'no', 2), [answer('q2', 'yes', 1)])).toEqual({
      status: 'evasion',
    });
  });

  it('treats equivalent enum answers as the same answer, not evasion', () => {
    const ENUM_Q: CrossCheckQuestion = { id: 'q4', title: 'Question', type: 'enum', allowed_values: ['alpha', 'beta'] };
    expect(classifyCrossCheckAnswer(ENUM_Q, answer('q4', 'ALPHA', 2), [answer('q4', 'alpha', 1)])).toEqual({
      status: 'valid',
      parsed_value: 'alpha',
    });
    expect(classifyCrossCheckAnswer(ENUM_Q, answer('q4', 'beta', 2), [answer('q4', 'alpha', 1)])).toEqual({
      status: 'evasion',
    });
  });

  it('returns refusal over invalid_format on boolean, enum, number and datetime questions', () => {
    const ENUM_Q: CrossCheckQuestion = { id: 'q4', title: 'Question', type: 'enum', allowed_values: ['alpha', 'beta'] };
    const NUMBER_Q: CrossCheckQuestion = { id: 'q3', title: 'Question', type: 'number' };
    const DATETIME_Q: CrossCheckQuestion = { id: 'q5', title: 'Question', type: 'datetime' };
    expect(classifyCrossCheckAnswer(BOOLEAN_Q, answer('q2', 'no comment', 1))).toEqual({ status: 'refusal' });
    expect(classifyCrossCheckAnswer(ENUM_Q, answer('q4', 'I refuse', 1))).toEqual({ status: 'refusal' });
    expect(classifyCrossCheckAnswer(NUMBER_Q, answer('q3', 'i refuse to answer', 1))).toEqual({ status: 'refusal' });
    expect(classifyCrossCheckAnswer(DATETIME_Q, answer('q5', 'I cannot answer', 1))).toEqual({ status: 'refusal' });
  });

  it('returns refusal for a string answer that is an explicit refusal', () => {
    expect(classifyCrossCheckAnswer(STRING_Q, answer('q1', 'No comment', 1))).toEqual({ status: 'refusal' });
  });
});
