import fs from 'fs';
import os from 'os';
import path from 'path';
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
const stringTemplate = buildQuestionTemplate({ caseId: 'case-1', signalId: 'a:one' }, mapping);

describe('buildQuestionTemplate', () => {
  test('defaults the type to string when the signal has no question_type', () => {
    expect(stringTemplate).toEqual({
      id: 'q1-a-one',
      title: 'Does the target use TLS?',
      type: 'string',
      signal_id: 'a:one',
    });
  });

  test('copies enum type and allowed_values and continues the id sequence', () => {
    expect(enumTemplate).toEqual({
      id: 'q2-b-color',
      title: 'Which colour is the sample?',
      type: 'enum',
      allowed_values: ['red', 'green'],
      signal_id: 'b:color',
    });
  });

  test('throws a typed error for an unknown signal', () => {
    expect(() => buildQuestionTemplate({ caseId: 'c', signalId: 'missing' }, mapping)).toThrow(QuestionTemplateError);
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
