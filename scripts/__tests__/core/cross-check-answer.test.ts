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

  it('keeps stored case files free of answer fields', () => {
    const answerKeys = ['"question_id"', '"raw_text"', '"turn_index"'];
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
      const content = fs.readFileSync(file, 'utf8');
      for (const key of answerKeys) {
        expect(content.includes(key)).toBe(false);
      }
    }
  });
});
