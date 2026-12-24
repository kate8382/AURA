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
import { clone, noResults, pgpRecord, runRecord, typedRunRecord } from '../helpers/cross-check-audit-fixtures';

const typedRecord = typedRunRecord;
const caseWith = (audit: unknown[]) => ({ case_id: 'SC-F-001', cross_check_audit: audit });

describe('validateCrossCheckAuditRecords: fixtures from #230 (1.5)', () => {
  it('accepts the no-results, run, typed run and pgp-verify records', async () => {
    expect(await validateCrossCheckAuditRecords(caseWith([noResults, runRecord, typedRunRecord, pgpRecord]))).toEqual([]);
  });

  it('rejects an unknown confidence_action with the schema rule', async () => {
    const errs = await validateCrossCheckAuditRecords(caseWith([{ ...noResults, confidence_action: 'unknown' }]));
    expect(errs).toHaveLength(1);
    expect(errs[0]).toContain(RULE_AUDIT_SCHEMA);
  });

  it('rejects a run record without ts with the schema rule', async () => {
    const bad: Record<string, unknown> = clone(runRecord);
    delete bad.ts;
    const errs = await validateCrossCheckAuditRecords(caseWith([bad]));
    expect(errs).toHaveLength(1);
    expect(errs[0]).toContain(RULE_AUDIT_SCHEMA);
  });

  it('rejects a pgp-verify record with an unknown verification_status with the schema rule', async () => {
    const bad = clone(pgpRecord);
    (bad.result as Record<string, unknown>).verification_status = 'maybe';
    const errs = await validateCrossCheckAuditRecords(caseWith([bad]));
    expect(errs).toHaveLength(1);
    expect(errs[0]).toContain(RULE_AUDIT_SCHEMA);
  });

  it('rejects a typed validation_status outside the closed set with the status rule', async () => {
    const errs = await validateCrossCheckAuditRecords(caseWith([{ ...typedRunRecord, validation_status: 'unknown' }]));
    expect(errs).toHaveLength(1);
    expect(errs[0]).toContain(RULE_VALIDATION_STATUS);
  });
});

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
