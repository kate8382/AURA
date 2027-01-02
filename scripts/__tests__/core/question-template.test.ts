import fs from 'fs';
import os from 'os';
import path from 'path';
import Ajv from 'ajv';
import {
  buildQuestionTemplate,
  checkSignalQuestionMetadata,
  loadLeadingQuestionRules,
  LEADING_QUESTION_RULES_PATH,
  QuestionTemplateError,
  validateFilledQuestion,
} from '../../core/question-template';
import type { SignalMappingWithQuestions } from '../../core/question-template';

const rules = {
  leadingPrefixes: ['isn\'t it', 'you agree', 'surely'],
  answerHints: ['obviously', 'of course', 'correct?'],
};

const mapping: SignalMappingWithQuestions = {
  signals: {
    'a:one': { description: 'Does the target use TLS?', triggers: ['tls'] },
    'b:color': {
      description: 'Which colour is the sample?',
      question_type: 'enum',
      allowed_values: ['red', 'green'],
      triggers: ['colour'],
    },
    'c:flag': { description: 'Is the flag set?', question_type: 'boolean', triggers: ['flag'] },
  },
};

const enumTemplate = buildQuestionTemplate({ caseId: 'case-1', signalId: 'b:color' }, mapping, ['q1-x']);
const stringTemplate = buildQuestionTemplate({ caseId: 'case-1', signalId: 'a:one' }, mapping, []);

describe('buildQuestionTemplate', () => {
  test('defaults the type to string when the signal has no question_type', () => {
    expect(stringTemplate).toEqual({
      id: expect.stringMatching(/^q1-a-one-[0-9a-f]{8}$/),
      title: 'Does the target use TLS?',
      type: 'string',
      signal_id: 'a:one',
    });
  });

  test('copies enum type and allowed_values and continues the id sequence', () => {
    expect(enumTemplate).toEqual({
      id: expect.stringMatching(/^q2-b-color-[0-9a-f]{8}$/),
      title: 'Which colour is the sample?',
      type: 'enum',
      allowed_values: ['red', 'green'],
      signal_id: 'b:color',
    });
  });

  test('gives different ids to signals that differ only by case', () => {
    const upper = { signals: { ...mapping.signals, 'a:One': { description: 'Other', triggers: [] } } };
    const lower = buildQuestionTemplate({ caseId: 'c', signalId: 'a:one' }, upper, []);
    const mixed = buildQuestionTemplate({ caseId: 'c', signalId: 'a:One' }, upper, []);
    expect(lower.id).not.toBe(mixed.id);
  });

  test('requires the existing id list', () => {
    expect(() =>
      // @ts-expect-error the id list is required
      buildQuestionTemplate({ caseId: 'c', signalId: 'a:one' }, mapping)
    ).toThrow();
  });

  test('throws a typed error for an unknown signal', () => {
    expect(() => buildQuestionTemplate({ caseId: 'c', signalId: 'missing' }, mapping, [])).toThrow(QuestionTemplateError);
  });
});

describe('validateFilledQuestion', () => {
  const valid = () => ({
    id: enumTemplate.id,
    title: 'Pick the colour of the sample',
    type: 'enum',
    allowed_values: ['red', 'green'],
  });

  test('accepts a valid question that matches the template', () => {
    expect(validateFilledQuestion(enumTemplate, valid(), rules)).toEqual({ ok: true });
  });

  test('rejects a changed type', () => {
    const result = validateFilledQuestion(enumTemplate, { ...valid(), type: 'string', allowed_values: undefined }, rules);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.failures.map((f) => f.rule)).toContain('type_changed');
  });

  test('rejects changed allowed_values', () => {
    const result = validateFilledQuestion(enumTemplate, { ...valid(), allowed_values: ['red', 'blue'] }, rules);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.failures.map((f) => f.rule)).toContain('allowed_values_changed');
  });

  test('rejects a leading title and names an expected value', () => {
    const result = validateFilledQuestion(
      enumTemplate,
      { ...valid(), title: 'Isn\'t it red, the colour of the sample?' },
      rules
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const rulesSeen = result.failures.map((f) => f.rule);
      expect(rulesSeen).toContain('leading_prefix');
      expect(rulesSeen).toContain('names_expected_value');
    }
  });

  test('checks every full_text branch, including A:/B: arrays', () => {
    const result = validateFilledQuestion(
      enumTemplate,
      { ...valid(), full_text: ['A: Which colour is it?', 'B: Obviously the sample is green'] },
      rules
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const messages = result.failures.map((f) => f.message).join('\n');
      expect(messages).toContain('full_text[1]');
      expect(result.failures.map((f) => f.rule)).toContain('contains_answer_hint');
    }
  });

  test('does not flag a hint word glued to another word', () => {
    const result = validateFilledQuestion(
      stringTemplate,
      { id: stringTemplate.id, title: 'Does the target use TLS or obviouslyx?', type: 'string' },
      rules
    );
    expect(result).toEqual({ ok: true });
  });

  test('does not mutate the template or the filled question', () => {
    const filled = valid();
    const snapshot = JSON.stringify({ filled, enumTemplate });
    validateFilledQuestion(enumTemplate, filled, rules);
    expect(JSON.stringify({ filled, enumTemplate })).toBe(snapshot);
  });

  test('returns contract and rule failures together in one call', () => {
    const result = validateFilledQuestion(
      enumTemplate,
      { ...valid(), title: 'Isn\'t it the colour of the sample?', full_text: 42 },
      rules
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const seen = result.failures.map((f) => f.rule);
      expect(seen).toContain('invalid_full_text');
      expect(seen).toContain('leading_prefix');
    }
  });

  test('checks every sentence for leading wording', () => {
    const result = validateFilledQuestion(
      stringTemplate,
      { id: stringTemplate.id, title: 'Is it so? Surely you agree', type: 'string' },
      rules
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.failures.map((f) => f.rule)).toContain('leading_prefix');
  });

  test('does not block an enum question that lists all allowed values', () => {
    const result = validateFilledQuestion(
      enumTemplate,
      { ...valid(), title: 'Is the sample red or green?' },
      rules
    );
    expect(result).toEqual({ ok: true });
  });

  test('blocks a boolean question that names true or false', () => {
    const boolTemplate = buildQuestionTemplate({ caseId: 'c', signalId: 'c:flag' }, mapping, []);
    const result = validateFilledQuestion(
      boolTemplate,
      { id: boolTemplate.id, title: 'Is the flag set, true or false?', type: 'boolean' },
      rules
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.failures.map((f) => f.rule)).toContain('names_expected_value');
  });
});

describe('leading wording with the repository dictionary', () => {
  const real = loadLeadingQuestionRules(LEADING_QUESTION_RULES_PATH);
  const titleOf = (title: string) => ({ id: stringTemplate.id, title, type: 'string' });
  const rulesIn = (result: ReturnType<typeof validateFilledQuestion>) =>
    result.ok ? [] : result.failures.map((f) => f.rule);

  test.each([
    'Isn\u2019t it the case that the target uses TLS?',
    'Surely the target uses TLS?',
    'Presumably the target uses TLS, correct?',
    'Does the target use TLS? Obviously it does.',
  ])('flags leading wording: %s', (title) => {
    expect(rulesIn(validateFilledQuestion(stringTemplate, titleOf(title), real))).not.toEqual([]);
  });

  test.each([
    'You mean the TLS version?',
    'Is the result as expected?',
    'Is the config correct?',
    'Does the target use TLS or a plain connection?',
    'Surelyx is a neutral placeholder word in this question',
  ])('does not flag neutral wording: %s', (title) => {
    expect(validateFilledQuestion(stringTemplate, titleOf(title), real)).toEqual({ ok: true });
  });

  test('flags only the leading branch of a skewed A:/B: question', () => {
    const filled = {
      id: stringTemplate.id,
      title: 'Which transport does the target use?',
      type: 'string',
      full_text: ['A: Which transport is used, TLS or plain?', 'B: Surely you agree it is TLS?'],
    };
    const result = validateFilledQuestion(stringTemplate, filled, real);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.failures.every((f) => f.message.includes('full_text[1]'))).toBe(true);
      expect(result.failures.map((f) => f.rule)).toContain('leading_prefix');
    }
  });
});

describe('loadLeadingQuestionRules', () => {
  test('reads the repository config', () => {
    const loaded = loadLeadingQuestionRules(LEADING_QUESTION_RULES_PATH);
    expect(loaded.leadingPrefixes.length).toBeGreaterThan(0);
    expect(loaded.answerHints.length).toBeGreaterThan(0);
  });

  test('throws rules_config_invalid for a missing file and for a bad shape', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-rules-'));
    try {
      expect(() => loadLeadingQuestionRules(path.join(dir, 'none.json'))).toThrow(QuestionTemplateError);
      const bad = path.join(dir, 'bad.json');
      fs.writeFileSync(bad, JSON.stringify({ leading_prefixes: [], answer_hints: ['x'] }));
      expect(() => loadLeadingQuestionRules(bad)).toThrow('rules_config_invalid');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('rejects duplicates after trim and lowercase', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-rules-'));
    try {
      const dup = path.join(dir, 'dup.json');
      fs.writeFileSync(dup, JSON.stringify({ leading_prefixes: ['Surely', ' surely '], answer_hints: ['x'] }));
      expect(() => loadLeadingQuestionRules(dup)).toThrow(/duplicate entry "surely"/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('schemas/signal-mapping-schema.json question metadata', () => {
  const schema = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../schemas/signal-mapping-schema.json'), 'utf8'));
  const validate = new Ajv({ strict: false }).compile(schema);
  const doc = (signal: Record<string, unknown>) => ({ signals: { 'a:one': { id: 'a:one', description: 'x', triggers: [], ...signal } } });

  test('allows allowed_values only with question_type enum', () => {
    expect(validate(doc({ question_type: 'enum', allowed_values: ['a'] }))).toBe(true);
    expect(validate(doc({ question_type: 'boolean', allowed_values: ['a'] }))).toBe(false);
    expect(validate(doc({ allowed_values: ['a'] }))).toBe(false);
  });
});

describe('checkSignalQuestionMetadata', () => {
  test('returns null for a signal without question metadata', () => {
    expect(checkSignalQuestionMetadata('a:one', { triggers: ['tls'] })).toBeNull();
  });

  test('flags enum without allowed_values and allowed_values on a boolean', () => {
    expect(checkSignalQuestionMetadata('x', { question_type: 'enum' })).toContain('enum_requires_allowed_values');
    expect(checkSignalQuestionMetadata('x', { question_type: 'boolean', allowed_values: ['a'] })).toContain(
      'allowed_values_forbidden_for_type'
    );
  });
});
