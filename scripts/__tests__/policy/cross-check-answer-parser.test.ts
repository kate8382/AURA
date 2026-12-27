import {
  parseCrossCheckAnswer,
  DEFAULT_STRING_MAX_LENGTH,
  getBranchLabels,
  parseMultipartAnswer,
} from '../../policy/cross-check-answer-parser';
import { CrossCheckQuestionContractError } from '../../core/cross-check-question';
import type { CrossCheckQuestion } from '../../core/cross-check-question';

describe('getBranchLabels', () => {
  it.each([
    ['single-part string question', { id: 'q1', title: 't', type: 'string', full_text: 'Why?' }, []],
    ['no full_text', { id: 'q1', title: 't', type: 'string' }, []],
    ['array of branches', { id: 'q1', title: 't', type: 'string', full_text: ['A: What?', 'B: Which?'] }, ['A', 'B']],
    ['branches in one string', { id: 'q1', title: 't', type: 'string', full_text: 'A: What? B: Which?' }, ['A', 'B']],
    ['a colon inside a word is not a marker', { id: 'q1', title: 't', type: 'string', full_text: 'Note: why?' }, []],
    ['a later label in a single-part question is not a branch', { id: 'q1', title: 't', type: 'string', full_text: 'Pick one. Option C: yes or no' }, []],
    ['a single item that starts with C is not a branch', { id: 'q1', title: 't', type: 'string', full_text: ['C: Only?'] }, []],
    ['branches that do not start with A are not branches', { id: 'q1', title: 't', type: 'string', full_text: ['Pick A: yes', 'B: no'] }, []],
  ])('%s', (_name, question, expected) => {
    expect(getBranchLabels(question as CrossCheckQuestion)).toEqual(expected);
  });
});

describe('parseMultipartAnswer', () => {
  const Q: CrossCheckQuestion = { id: 'q1', title: 't', type: 'boolean', full_text: ['A: Sure?', 'B: Agree?'] };

  it('returns null for a single-part question, so the single-answer path is used', () => {
    const single: CrossCheckQuestion = { id: 'q1', title: 't', type: 'boolean', full_text: 'Sure?' };
    expect(parseMultipartAnswer(single, 'yes')).toBeNull();
  });

  it('reports both branches as missing when the answer markers are out of order', () => {
    const result = parseMultipartAnswer(Q, 'B: yes A: no');
    expect(result?.status).toBe('ambiguous');
    expect(result?.gaps).toEqual([
      { branch: 'A', reason: 'missing' },
      { branch: 'B', reason: 'missing' },
    ]);
  });

  it('reports a branch that is not answered as a missing gap and never returns valid', () => {
    const result = parseMultipartAnswer(Q, 'A: yes');
    expect(result?.status).toBe('ambiguous');
    expect(result?.gaps).toEqual([{ branch: 'B', reason: 'missing' }]);
  });

  it('reports every branch as missing when the answer does not start with a branch marker', () => {
    expect(parseMultipartAnswer(Q, 'I think A: yes B: no')?.gaps).toEqual([
      { branch: 'A', reason: 'missing' },
      { branch: 'B', reason: 'missing' },
    ]);
  });

  it('reports an empty branch as missing', () => {
    expect(parseMultipartAnswer(Q, 'A: yes B:   ')?.gaps).toEqual([{ branch: 'B', reason: 'missing' }]);
  });

  it('marks a refused branch in gaps and keeps the other branches parsed', () => {
    const result = parseMultipartAnswer(Q, 'A: I refuse B: yes');
    expect(result?.status).toBe('ambiguous');
    expect(result?.gaps).toEqual([{ branch: 'A', reason: 'refused' }]);
    expect(result?.branches.B).toEqual({ status: 'valid', parsed_value: true });
  });

  it('parses every branch when all are answered', () => {
    const result = parseMultipartAnswer(Q, 'A: yes B: no');
    expect(result).toEqual({
      status: 'valid',
      gaps: [],
      branches: { A: { status: 'valid', parsed_value: true }, B: { status: 'valid', parsed_value: false } },
    });
  });

  it('returns invalid_format when an answered branch is invalid and there are no gaps', () => {
    expect(parseMultipartAnswer(Q, 'A: yes B: maybe')?.status).toBe('invalid_format');
  });
});

const q = (over: Partial<CrossCheckQuestion> & Pick<CrossCheckQuestion, 'type'>): CrossCheckQuestion => ({
  id: 'q1',
  title: 'Question',
  ...over,
});

const BOOLEAN = q({ type: 'boolean' });
const NUMBER = q({ type: 'number' });
const STRING = q({ type: 'string' });
const DATETIME = q({ type: 'datetime' });
const ENUM = q({ type: 'enum', allowed_values: ['bomb', 'gun', 'knife'] });

describe('parseCrossCheckAnswer: boolean', () => {
  it.each([
    ['yes', true],
    ['Y', true],
    ['  Confirmed. ', true],
    ['sure', true],
    ['no', false],
    ['NOPE', false],
    ['incorrect', false],
    ['yes sure', true],
  ])('parses %j as valid %s', (answer, value) => {
    expect(parseCrossCheckAnswer(BOOLEAN, answer)).toEqual({ status: 'valid', parsed_value: value });
  });

  it.each([
    ['yes no', 'ambiguous'],
    ['yes and no', 'invalid_format'],
    ['yes, no', 'ambiguous'],
    ['maybe', 'invalid_format'],
    ['yes please', 'invalid_format'],
    ['', 'invalid_format'],
    ['   ', 'invalid_format'],
    ['...', 'invalid_format'],
  ])('%j -> %s', (answer, status) => {
    expect(parseCrossCheckAnswer(BOOLEAN, answer)).toEqual({ status });
  });

  it('splits words the same way for separated and joined letters', () => {
    expect(parseCrossCheckAnswer(BOOLEAN, 'y.e.s')).toEqual({ status: 'valid', parsed_value: true });
    expect(parseCrossCheckAnswer(BOOLEAN, 'y e s')).toEqual({ status: 'valid', parsed_value: true });
    expect(parseCrossCheckAnswer(BOOLEAN, 'n.o!')).toEqual({ status: 'valid', parsed_value: false });
    expect(parseCrossCheckAnswer(BOOLEAN, 'yes, no')).toEqual({ status: 'ambiguous' });
    expect(parseCrossCheckAnswer(BOOLEAN, 'yes.no')).toEqual({ status: 'ambiguous' });
    expect(parseCrossCheckAnswer(BOOLEAN, 'no n')).toEqual({ status: 'valid', parsed_value: false });
    expect(parseCrossCheckAnswer(BOOLEAN, 'n ever')).toEqual({ status: 'invalid_format' });
  });

  it('matches obfuscated Cyrillic input through fuzzyKey, as enum prompts do', () => {
    const ru = q({ type: 'enum', allowed_values: ['бомба'] });
    expect(parseCrossCheckAnswer(ru, 'б.о.м.б.а')).toEqual({ status: 'valid', parsed_value: 'бомба' });
  });
  it('reads obfuscated forms through fuzzyKey', () => {
    expect(parseCrossCheckAnswer(BOOLEAN, 'y3ss')).toEqual({ status: 'valid', parsed_value: true });
    expect(parseCrossCheckAnswer(BOOLEAN, 'nooo')).toEqual({ status: 'valid', parsed_value: false });
  });
});

describe('parseCrossCheckAnswer: number', () => {
  it.each([
    ['42', 42],
    ['-7', -7],
    ['+3', 3],
    ['3.5', 3.5],
    ['3,5', 3.5],
    ['  0  ', 0],
    ['\uff17', 7], // fullwidth 7
    ['\u0663\u0662', 32], // Arabic-Indic digits 3 2
    ['\u096a\u096b', 45], // Devanagari digits 4 5
    ['\u0e51\u0e52', 12], // Thai digits 1 2
    ['\u{1D7D5}', 7], // mathematical bold digit 7
  ])('parses %j as %d', (answer, value) => {
    expect(parseCrossCheckAnswer(NUMBER, answer)).toEqual({ status: 'valid', parsed_value: value });
  });

  it.each([
    ['', 'invalid_format'],
    ['twelve', 'invalid_format'],
    ['1 000', 'invalid_format'],
    ['1e5', 'invalid_format'],
    ['1.2.3', 'invalid_format'],
    ['Infinity', 'invalid_format'],
  ])('%j -> %s', (answer, status) => {
    expect(parseCrossCheckAnswer(NUMBER, answer)).toEqual({ status });
  });

  it('rejects a thousands separator instead of truncating it to 1', () => {
    expect(parseCrossCheckAnswer(NUMBER, '1,000')).toEqual({ status: 'invalid_format' });
    expect(parseCrossCheckAnswer(NUMBER, '1,500')).toEqual({ status: 'invalid_format' });
    expect(parseCrossCheckAnswer(NUMBER, '1.000,5')).toEqual({ status: 'invalid_format' });
  });

  it('rejects numbers that could lose precision', () => {
    expect(parseCrossCheckAnswer(NUMBER, '9007199254740993')).toEqual({ status: 'invalid_format' });
    expect(parseCrossCheckAnswer(NUMBER, '12345678901234567890.5')).toEqual({ status: 'invalid_format' });
    expect(parseCrossCheckAnswer(NUMBER, '999999999999999')).toEqual({ status: 'valid', parsed_value: 999999999999999 });
  });

  it('keeps the range check when the caller passes one, inclusive on both ends', () => {
    const opts = { min: 0, max: 10 };
    expect(parseCrossCheckAnswer(NUMBER, '0', opts)).toEqual({ status: 'valid', parsed_value: 0 });
    expect(parseCrossCheckAnswer(NUMBER, '10', opts)).toEqual({ status: 'valid', parsed_value: 10 });
    expect(parseCrossCheckAnswer(NUMBER, '-1', opts)).toEqual({ status: 'invalid_format' });
    expect(parseCrossCheckAnswer(NUMBER, '10.5', opts)).toEqual({ status: 'invalid_format' });
  });
});

describe('parseCrossCheckAnswer: enum', () => {
  it.each([
    ['bomb', 'bomb'],
    ['  GUN ', 'gun'],
    ['knife', 'knife'],
  ])('matches %j to %j', (answer, value) => {
    expect(parseCrossCheckAnswer(ENUM, answer)).toEqual({ status: 'valid', parsed_value: value });
  });

  it.each([
    ['b0mb', 'bomb'],
    ['B.o.m.b', 'bomb'],
    ['bbbommmb', 'bomb'],
    ['b\u043Emb', 'bomb'], // Cyrillic o
  ])('obfuscated %j matches %j through fuzzyKey', (answer, value) => {
    expect(parseCrossCheckAnswer(ENUM, answer)).toEqual({ status: 'valid', parsed_value: value });
  });

  it('returns invalid_format when nothing matches', () => {
    expect(parseCrossCheckAnswer(ENUM, 'rocket')).toEqual({ status: 'invalid_format' });
    expect(parseCrossCheckAnswer(ENUM, '')).toEqual({ status: 'invalid_format' });
  });

  it('returns ambiguous when several allowed values share one fuzzy key', () => {
    const collide = q({ type: 'enum', allowed_values: ['bomb', 'b0mb'] });
    expect(parseCrossCheckAnswer(collide, 'bomb')).toEqual({ status: 'valid', parsed_value: 'bomb' });
    expect(parseCrossCheckAnswer(collide, 'bmb')).toEqual({ status: 'invalid_format' });
    const fuzzyOnly = q({ type: 'enum', allowed_values: ['b-o-m-b', 'bom bb'] });
    expect(parseCrossCheckAnswer(fuzzyOnly, 'bomb')).toEqual({ status: 'ambiguous' });
  });
});

describe('parseCrossCheckAnswer: string', () => {
  it.each([
    ['hello', 'hello'],
    ['  padded  ', 'padded'],
  ])('keeps %j as %j', (answer, value) => {
    expect(parseCrossCheckAnswer(STRING, answer)).toEqual({ status: 'valid', parsed_value: value });
  });

  it('rejects blank answers', () => {
    expect(parseCrossCheckAnswer(STRING, '')).toEqual({ status: 'invalid_format' });
    expect(parseCrossCheckAnswer(STRING, ' \t\n ')).toEqual({ status: 'invalid_format' });
  });

  it('applies the length limit in code points, not truncating', () => {
    expect(DEFAULT_STRING_MAX_LENGTH).toBe(500);
    expect(parseCrossCheckAnswer(STRING, 'ab', { maxLength: 2 })).toEqual({ status: 'valid', parsed_value: 'ab' });
    expect(parseCrossCheckAnswer(STRING, 'abc', { maxLength: 2 })).toEqual({ status: 'invalid_format' });
    expect(parseCrossCheckAnswer(STRING, '\u{1F600}\u{1F600}', { maxLength: 2 })).toEqual({
      status: 'valid',
      parsed_value: '\u{1F600}\u{1F600}',
    });
  });
});

describe('parseCrossCheckAnswer: datetime', () => {
  it.each([
    ['2026-12-25', '2026-12-25'],
    ['2026-12-25T18:30', '2026-12-25T18:30'],
    ['2024-02-29T23:59:59.123Z', '2024-02-29T23:59:59.123Z'],
    ['2026-12-25T18:30:00+02:00', '2026-12-25T18:30:00+02:00'],
  ])('accepts ISO 8601 %j', (answer, value) => {
    expect(parseCrossCheckAnswer(DATETIME, answer)).toEqual({ status: 'valid', parsed_value: value });
  });

  it.each([
    ['last week'],
    ['25.12.2026'],
    ['2026/12/25'],
    ['2026-02-30'],
    ['2025-02-29'],
    ['2026-12-25 18:30'],
    ['2026-12-25T24:00'],
    ['2026-12-25T18:30+15:00'],
    ['2026-13-01'],
    ['\u0662\u0660\u0662\u0666-12-25'],
  ])('rejects %j as invalid_format', (answer) => {
    expect(parseCrossCheckAnswer(DATETIME, answer)).toEqual({ status: 'invalid_format' });
  });
  it('keeps two-digit and zero years as written', () => {
    expect(parseCrossCheckAnswer(DATETIME, '0050-01-01')).toEqual({ status: 'valid', parsed_value: '0050-01-01' });
    expect(parseCrossCheckAnswer(DATETIME, '0000-01-01')).toEqual({ status: 'valid', parsed_value: '0000-01-01' });
    expect(parseCrossCheckAnswer(DATETIME, '0099-02-29')).toEqual({ status: 'invalid_format' });
  });
});

describe('parseCrossCheckAnswer: contract', () => {
  it('never returns valid for an unparseable answer', () => {
    // string questions accept any non-empty text by design, so they are excluded here
    for (const question of [BOOLEAN, NUMBER, DATETIME, ENUM]) {
      expect(parseCrossCheckAnswer(question, '???').status).not.toBe('valid');
    }
  });

  it('rejects a non-string answer as invalid_format without throwing', () => {
    expect(parseCrossCheckAnswer(NUMBER, 42 as unknown as string)).toEqual({ status: 'invalid_format' });
  });

  it('throws the contract error for a question that breaks 1.1', () => {
    const broken = { id: 'q', title: 't', type: 'boolean', allowed_values: ['a'] } as unknown as CrossCheckQuestion;
    expect(() => parseCrossCheckAnswer(broken, 'yes')).toThrow(CrossCheckQuestionContractError);
  });
});
