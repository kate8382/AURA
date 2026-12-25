import fs from 'fs';
import path from 'path';
import Ajv from 'ajv';
import { REPO_ROOT } from '../../lib/paths';

const schemaPath = path.join(REPO_ROOT, 'schemas', 'per-case-schema.json');
const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
const validate = new Ajv({ allErrors: true, strict: false }).compile(schema);

const RUNTIME_KEYS = ['answer', 'parsed_value', 'validation_status', 'extracted_signals', 'weight_delta', 'allowed_values'];

function listJson(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return listJson(p);
    return e.name.endsWith('.json') ? [p] : [];
  });
}

const sampleFile = listJson(path.join(REPO_ROOT, 'real_cases')).find((p) => {
  const d = JSON.parse(fs.readFileSync(p, 'utf8'));
  return Array.isArray(d?.cross_check?.questions) && d.cross_check.questions.length > 0;
});
if (!sampleFile) throw new Error('no real case with cross_check questions to use as a base');
const sample = JSON.parse(fs.readFileSync(sampleFile, 'utf8'));

function baseCase(question: Record<string, unknown>) {
  return { ...sample, cross_check: { ...sample.cross_check, questions: [question] } };
}

const boolQuestion = { id: 'q1-ok', title: 'Is it urgent?', type: 'boolean', full_text: 'Is the request urgent?' };

describe('per-case schema: cross_check.questions', () => {
  it('accepts every stored real and synthetic case', () => {
    for (const dir of ['real_cases', 'synthetic_cases']) {
      for (const file of listJson(path.join(REPO_ROOT, dir))) {
        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        const ok = validate(data);
        if (!ok) throw new Error(`${file}: ${JSON.stringify(validate.errors)}`);
      }
    }
  });

  it('accepts full_text as a string or an array of strings', () => {
    expect(validate(baseCase(boolQuestion))).toBe(true);
    expect(validate(baseCase({ ...boolQuestion, full_text: ['a', 'b'] }))).toBe(true);
  });

  it('rejects full_text that is not a string or string array', () => {
    expect(validate(baseCase({ ...boolQuestion, full_text: 42 }))).toBe(false);
  });

  it.each(RUNTIME_KEYS)('rejects runtime key %s on a question', (key) => {
    expect(validate(baseCase({ ...boolQuestion, [key]: 'x' }))).toBe(false);
  });

  it('rejects allowed_values on a non-enum question', () => {
    expect(validate(baseCase({ ...boolQuestion, allowed_values: ['yes', 'no'] }))).toBe(false);
  });

  it('does not describe runtime keys in the schema', () => {
    const text = JSON.stringify(schema);
    for (const key of RUNTIME_KEYS) {
      expect(text).not.toContain(`"${key}"`);
    }
  });
});
