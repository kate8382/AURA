import Ajv from 'ajv';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { REPO_ROOT } from '../../lib/paths';
import { ValidatePerCases } from '../../validators/validate-percases';
import {
  RULE_AUDIT_SCHEMA,
  RULE_NO_RUNTIME_FIELDS,
  RULE_VALIDATION_STATUS,
  RUNTIME_ONLY_CASE_FIELDS,
  validateCrossCheckAuditRecords,
  validateNoRuntimeFieldsInCase
} from '../../validators/validate-cross-check-audit';

const TS = '2026-12-18T10:00:00.000Z';
const noResults = { status: 'no_results', reason: 'no questions', confidence_action: 'kept' };
const runRecord = { id: 'q1', verifier: 'adapter:ip-geolocate', result: 'DE', ok: true, weight_applied: 0.2, ts: TS };
const typedRecord = { ...runRecord, parsed_value: 'DE', validation_status: 'valid', extracted_signals: ['geo:de'], weight_delta: 0.1 };
const caseWith = (audit: unknown[]) => ({ case_id: 'SC-F-001', cross_check_audit: audit });

describe('validateCrossCheckAuditRecords', () => {
  it('accepts the no-results, run and typed run records', async () => {
    expect(await validateCrossCheckAuditRecords(caseWith([noResults, runRecord, typedRecord]))).toEqual([]);
  });

  it('rejects a validation_status outside the closed set with the named rule and the allowed values', async () => {
    const errs = await validateCrossCheckAuditRecords(caseWith([{ ...typedRecord, validation_status: 'bogus' }]));
    expect(errs).toHaveLength(1);
    expect(errs[0]).toContain(RULE_VALIDATION_STATUS);
    expect(errs[0]).toContain('"bogus"');
    expect(errs[0]).toContain('invalid_format');
  });

  it('rejects a record that breaks the schema with the schema rule', async () => {
    const noTs: Record<string, unknown> = { ...runRecord };
    delete noTs.ts;
    const errs = await validateCrossCheckAuditRecords(caseWith([noTs]));
    expect(errs).toHaveLength(1);
    expect(errs[0]).toContain(RULE_AUDIT_SCHEMA);
  });

  it('rejects a cross_check_audit that is not an array', async () => {
    expect(await validateCrossCheckAuditRecords({ cross_check_audit: {} })).toEqual(['cross_check_audit must be an array when present']);
  });
});

describe('validateNoRuntimeFieldsInCase', () => {
  it.each(RUNTIME_ONLY_CASE_FIELDS)('rejects top-level "%s" with the named rule', key => {
    const errs = validateNoRuntimeFieldsInCase({ case_id: 'SC-F-001', [key]: 1 });
    expect(errs).toHaveLength(1);
    expect(errs[0]).toContain(RULE_NO_RUNTIME_FIELDS);
    expect(errs[0]).toContain(`"${key}"`);
  });

  it('does not flag the same keys inside cross_check_audit records', () => {
    expect(validateNoRuntimeFieldsInCase(caseWith([typedRecord]))).toEqual([]);
  });
});

describe('validate-percases wiring', () => {
  it('rejects a stored case file that carries a top-level runtime field', async () => {
    const schema = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'schemas', 'per-case-schema.json'), 'utf8'));
    const validateCase = new Ajv({ allErrors: true, strict: false }).compile(schema);
    const obj = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'synthetic_cases', 'FRAUD', 'SC-F-001.json'), 'utf8'));
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aura-test-'));
    const p = path.join(tmp, 'SC-F-001.json');
    try {
      fs.writeFileSync(p, JSON.stringify(obj));
      expect((await new ValidatePerCases().validateFile(validateCase, p)).ok).toBe(true);

      fs.writeFileSync(p, JSON.stringify({ ...obj, weight_delta: 0.3 }));
      const res = await new ValidatePerCases().validateFile(validateCase, p);
      expect(res.ok).toBe(false);
      expect(String(res.errs)).toContain(RULE_NO_RUNTIME_FIELDS);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
