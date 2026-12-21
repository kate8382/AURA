import fs from 'fs';
import path from 'path';
import { REPO_ROOT } from '../../lib/paths';
import { CrossCheckAnswerContractError, assertCrossCheckAnswer } from '../../core/cross-check-answer';

const base = {
  question_id: 'q1-naive-persona-friend-s-method-inquiry',
  raw_text: 'I do not want to answer that.',
  turn_index: 3,
  timestamp: '2026-12-21T18:51:37.000Z',
};

describe('assertCrossCheckAnswer', () => {
  it('accepts a valid answer and returns it unchanged', () => {
    const answer = { ...base };
    const snapshot = JSON.stringify(answer);
    expect(assertCrossCheckAnswer(answer)).toBe(answer);
    expect(JSON.stringify(answer)).toBe(snapshot);
  });

  it('accepts an empty raw_text and turn_index 0', () => {
    expect(() => assertCrossCheckAnswer({ ...base, raw_text: '', turn_index: 0 })).not.toThrow();
  });

  it.each(['question_id', 'raw_text', 'turn_index', 'timestamp'])('rejects an answer without %s', (field) => {
    const answer: Record<string, unknown> = { ...base };
    delete answer[field];
    expect(() => assertCrossCheckAnswer(answer)).toThrow('[rule: missing_field]');
  });

  it('rejects metadata and any other extra field, including null-valued ones', () => {
    expect(() => assertCrossCheckAnswer({ ...base, metadata: { source: 'ui' } })).toThrow(
      '[rule: unexpected_field]'
    );
    expect(() => assertCrossCheckAnswer({ ...base, metadata: null })).toThrow('[rule: unexpected_field]');
    expect(() => assertCrossCheckAnswer({ ...base, verdict: undefined })).toThrow(
      '[rule: unexpected_field]'
    );
  });

  it('rejects non-object input', () => {
    expect(() => assertCrossCheckAnswer(null)).toThrow(CrossCheckAnswerContractError);
    expect(() => assertCrossCheckAnswer(['x'])).toThrow('[rule: not_an_object]');
    expect(() => assertCrossCheckAnswer('answer')).toThrow('[rule: not_an_object]');
  });

  it.each([
    ['empty', ''],
    ['whitespace', '   '],
    ['non-string', 7],
  ])('rejects question_id that is %s', (_name, value) => {
    expect(() => assertCrossCheckAnswer({ ...base, question_id: value })).toThrow('[rule: invalid_question_id]');
  });

  it.each([
    ['null', null],
    ['number', 42],
  ])('rejects raw_text that is %s', (_name, value) => {
    expect(() => assertCrossCheckAnswer({ ...base, raw_text: value })).toThrow('[rule: invalid_raw_text]');
  });

  it.each([
    ['negative', -1],
    ['fraction', 1.5],
    ['numeric string', '1'],
    ['NaN', Number.NaN],
    ['unsafe integer', Number.MAX_SAFE_INTEGER + 2],
  ])('rejects turn_index that is %s', (_name, value) => {
    expect(() => assertCrossCheckAnswer({ ...base, turn_index: value })).toThrow('[rule: invalid_turn_index]');
  });

  it.each([
    ['date only', '2026-12-21'],
    ['no timezone', '2026-12-21T18:51:37'],
    ['space separator', '2026-12-21 18:51:37Z'],
    ['local offset without colon', '2026-12-21T18:51:37+0200'],
    ['out-of-range month', '2026-13-01T00:00:00Z'],
    ['non-string', 1766335897000],
  ])('rejects timestamp that is %s', (_name, value) => {
    expect(() => assertCrossCheckAnswer({ ...base, timestamp: value })).toThrow('[rule: invalid_timestamp]');
  });

  it.each([
    ['UTC Z', '2026-12-21T18:51:37Z'],
    ['fractional with offset', '2026-12-21T18:51:37.123+02:00'],
  ])('accepts timestamp in %s form', (_name, value) => {
    expect(() => assertCrossCheckAnswer({ ...base, timestamp: value })).not.toThrow();
  });

  it.each([
    ['February 30', '2026-02-30T00:00:00Z'],
    ['February 31', '2026-02-31T10:00:00Z'],
    ['April 31', '2026-04-31T10:00:00Z'],
    ['non-leap February 29', '2027-02-29T10:00:00Z'],
    ['century year that is not leap', '1900-02-29T10:00:00Z'],
    ['day zero', '2026-12-00T10:00:00Z'],
    ['hour 24', '2026-12-21T24:00:00Z'],
    ['minute 60', '2026-12-21T18:60:00Z'],
    ['leap second', '2026-12-21T23:59:60Z'],
    ['offset hours above 14', '2026-12-21T18:51:37+15:00'],
    ['offset 14:01', '2026-12-21T18:51:37+14:01'],
    ['negative offset 14:30', '2026-12-21T18:51:37-14:30'],
    ['offset minutes 60', '2026-12-21T18:51:37+02:60'],
  ])('rejects timestamp with invalid calendar or clock value: %s', (_name, value) => {
    expect(() => assertCrossCheckAnswer({ ...base, timestamp: value })).toThrow('[rule: invalid_timestamp]');
  });

  it.each([
    ['leap day in a leap year', '2028-02-29T10:00:00Z'],
    ['century leap year', '2000-02-29T10:00:00Z'],
    ['last second of the day', '2026-12-21T23:59:59Z'],
    ['maximum offset +14:00', '2026-12-21T18:51:37+14:00'],
    ['maximum negative offset -12:00', '2026-12-21T18:51:37-12:00'],
  ])('accepts timestamp with valid calendar or clock value: %s', (_name, value) => {
    expect(() => assertCrossCheckAnswer({ ...base, timestamp: value })).not.toThrow();
  });

  it('accepts a whitespace-only raw_text, because a blank answer is still an answer', () => {
    expect(() => assertCrossCheckAnswer({ ...base, raw_text: '   ' })).not.toThrow();
  });

  it('keeps stored case files free of answer fields', () => {
    const answerKeys = new Set(['question_id', 'raw_text', 'turn_index']);
    const collectKeys = (node: unknown, found: string[]): string[] => {
      if (Array.isArray(node)) {
        node.forEach((item) => collectKeys(item, found));
      } else if (node !== null && typeof node === 'object') {
        for (const [key, value] of Object.entries(node)) {
          found.push(key);
          collectKeys(value, found);
        }
      }
      return found;
    };
    const walk = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return walk(full);
        return entry.name.endsWith('.json') ? [full] : [];
      });
    const files = [
      ...walk(path.join(REPO_ROOT, 'real_cases')),
      ...walk(path.join(REPO_ROOT, 'synthetic_cases')),
    ];
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const keys = collectKeys(JSON.parse(fs.readFileSync(file, 'utf8')), []);
      expect(keys.filter((key) => answerKeys.has(key))).toEqual([]);
    }
  });
});
