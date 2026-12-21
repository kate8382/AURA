import fs from 'fs';
import path from 'path';
import {
  CROSS_CHECK_QUESTION_TYPES,
  CrossCheckQuestionContractError,
  assertCrossCheckQuestion,
} from '../../core/cross-check-question';

const base = { id: 'q1-test-question', title: '1. Test question' };

describe('assertCrossCheckQuestion', () => {
  it.each([
    ['boolean', { type: 'boolean' }],
    ['enum', { type: 'enum', allowed_values: ['yes', 'no'] }],
    ['number', { type: 'number' }],
    ['string', { type: 'string' }],
    ['datetime', { type: 'datetime' }],
  ])('accepts a valid %s question and returns it unchanged', (_type, extra) => {
    const question = { ...base, ...extra };
    const snapshot = JSON.stringify(question);
    expect(assertCrossCheckQuestion(question)).toBe(question);
    expect(JSON.stringify(question)).toBe(snapshot);
  });

  it('covers exactly the five contract types', () => {
    expect([...CROSS_CHECK_QUESTION_TYPES]).toEqual(['boolean', 'enum', 'number', 'string', 'datetime']);
  });

  it.each([
    ['missing allowed_values', { type: 'enum' }, 'enum_requires_allowed_values'],
    ['empty allowed_values', { type: 'enum', allowed_values: [] }, 'enum_requires_allowed_values'],
    ['non-array allowed_values', { type: 'enum', allowed_values: 'yes' }, 'enum_requires_allowed_values'],
    ['blank allowed value', { type: 'enum', allowed_values: ['yes', ' '] }, 'enum_requires_allowed_values'],
  ])('rejects enum with %s', (_name, extra, rule) => {
    expect(() => assertCrossCheckQuestion({ ...base, ...extra })).toThrow(CrossCheckQuestionContractError);
    expect(() => assertCrossCheckQuestion({ ...base, ...extra })).toThrow(`[rule: ${rule}]`);
  });

  it.each(['boolean', 'number', 'string', 'datetime'])('rejects allowed_values on %s', (type) => {
    expect(() => assertCrossCheckQuestion({ ...base, type, allowed_values: ['a'] })).toThrow(
      '[rule: allowed_values_forbidden_for_type]'
    );
  });

  it.each([
    ['unknown type', { type: 'date' }],
    ['missing type', {}],
  ])('rejects %s', (_name, extra) => {
    expect(() => assertCrossCheckQuestion({ ...base, ...extra })).toThrow('[rule: unknown_type]');
  });

  it('rejects non-object input and missing id or title', () => {
    expect(() => assertCrossCheckQuestion(null)).toThrow('[rule: not_an_object]');
    expect(() => assertCrossCheckQuestion(['x'])).toThrow('[rule: not_an_object]');
    expect(() => assertCrossCheckQuestion({ ...base, id: '', type: 'string' })).toThrow('[rule: invalid_id]');
    expect(() => assertCrossCheckQuestion({ ...base, title: undefined, type: 'string' })).toThrow(
      '[rule: invalid_title]'
    );
  });

  it('keeps stored non-enum questions from real cases valid', () => {
    const file = path.join(__dirname, '..', '..', '..', 'real_cases', 'MANIPULATION', 'RC-M-005.json');
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    const questions = stored.cross_check.questions.filter((q: { type: string }) => q.type !== 'enum');
    expect(questions.length).toBeGreaterThan(0);
    for (const q of questions) {
      expect(() => assertCrossCheckQuestion(q)).not.toThrow();
      expect(q).not.toHaveProperty('allowed_values');
    }
  });
});
