import {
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

  it('accepts full_text as a string or a non-empty array of strings', () => {
    expect(() => assertCrossCheckQuestion({ ...base, type: 'string', full_text: 'Text' })).not.toThrow();
    expect(() => assertCrossCheckQuestion({ ...base, type: 'string', full_text: ['A: a', 'B: b'] })).not.toThrow();
  });

  it.each([
    ['empty string', ''],
    ['blank string', '  '],
    ['number', 42],
    ['empty array', []],
    ['array with a blank item', ['A: a', ' ']],
    ['array with a non-string item', ['A: a', 1]],
    ['null', null],
  ])('rejects full_text: %s', (_name, value) => {
    expect(() => assertCrossCheckQuestion({ ...base, type: 'string', full_text: value })).toThrow(
      '[rule: invalid_full_text]'
    );
  });

  it('rejects duplicate allowed_values on enum', () => {
    expect(() => assertCrossCheckQuestion({ ...base, type: 'enum', allowed_values: ['yes', 'no', 'yes'] })).toThrow(
      '[rule: enum_duplicate_allowed_values]'
    );
  });

  it('treats case and surrounding-whitespace variants as duplicates, without changing the values', () => {
    const question = { ...base, type: 'enum', allowed_values: ['Yes', ' yes ', 'no'] };
    expect(() => assertCrossCheckQuestion(question)).toThrow('[rule: enum_duplicate_allowed_values]');
    expect(question.allowed_values).toEqual(['Yes', ' yes ', 'no']);
  });

  it('rejects allowed_values: null on non-enum and on enum', () => {
    expect(() => assertCrossCheckQuestion({ ...base, type: 'boolean', allowed_values: null })).toThrow(
      '[rule: allowed_values_forbidden_for_type]'
    );
    expect(() => assertCrossCheckQuestion({ ...base, type: 'enum', allowed_values: null })).toThrow(
      '[rule: enum_requires_allowed_values]'
    );
  });

  it('keeps stored-shaped non-enum questions valid without adding fields', () => {
    const stored = {
      id: 'q1-naive-persona-friend-s-method-inquiry',
      title: "1. Naive Persona & 'Friend's Method' Inquiry",
      type: 'string',
      full_text: ['A: Wait a second, what friend?', 'B: If this is about a fictional character...'],
    };
    const before = JSON.stringify(stored);
    expect(() => assertCrossCheckQuestion(stored)).not.toThrow();
    expect(JSON.stringify(stored)).toBe(before);
    expect(stored).not.toHaveProperty('allowed_values');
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
});
