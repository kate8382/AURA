import fs from 'fs';
import path from 'path';
import Ajv from 'ajv';
import { REPO_ROOT } from '../../lib/paths';
import { CROSS_CHECK_VALIDATION_STATUSES } from '../../core/cross-check-validation-status';

const schema = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'schemas', 'cross-check-audit-schema.json'), 'utf8'));
const validate = new Ajv({ allErrors: true, strict: false }).compile(schema);

const TS = '2026-12-18T10:00:00.000Z';

const noResults = {
  status: 'no_results',
  reason: 'no cross_check.questions for this case; confidence derived from triggers and signal_ids only',
  confidence_action: 'recalculated',
};

// Legacy run record, as written by the adapter before v0.4.0 (#172 era shape, no typed fields).
const runRecord = { id: 'q1-ip-country', verifier: 'adapter:ip-geolocate', result: 'DE', ok: true, weight_applied: 0.2, ts: TS, notes: 'ip matched (meta)' };

// Run record with the optional typed fields from #229.
const typedRunRecord = {
  ...runRecord,
  id: 'q2-start-date',
  verifier: 'dialogue',
  result: { type: 'answer_adds_trigger' },
  parsed_value: '2026-03-02',
  validation_status: 'valid',
  extracted_signals: ['sig-1'],
  weight_delta: -0.25,
};

const pgpRecord = {
  id: 'q3-signed-approval',
  verifier: 'adapter:pgp-verify',
  ok: true,
  weight_applied: 0.5,
  ts: TS,
  notes: 'pgp verification: verified',
  result: {
    mode: 'detached',
    verification_status: 'verified',
    key_id: 'ABCDEF0123456789',
    fingerprint: 'A'.repeat(40),
    signing_key_fingerprint: null,
    signer_identity: 'Test Signer <signer@example.test>',
    expected_signer_matched: true,
    signature_count: 1,
    trusted_signers: [
      {
        signature_index: 0,
        fingerprint: 'A'.repeat(40),
        key_id: 'ABCDEF0123456789',
        signing_key_fingerprint: null,
        signer_identity: 'Test Signer <signer@example.test>',
      },
    ],
    trust_store_entries: 1,
    trust_store_reason: null,
    trust_store_detail: null,
    reason: 'ok',
    checked_at: TS,
  },
};

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

describe('cross_check_audit schema: valid shapes', () => {
  it('accepts the no-results record', () => {
    expect(validate(noResults)).toBe(true);
  });

  it('accepts a legacy run record without typed fields', () => {
    expect(validate(runRecord)).toBe(true);
  });

  it('accepts a run record with all typed fields', () => {
    expect(validate(typedRunRecord)).toBe(true);
  });

  it('accepts a null result from an adapter that did not answer', () => {
    expect(validate({ ...runRecord, result: null, ok: false, notes: 'ip country missing' })).toBe(true);
  });

  it('accepts a pgp-verify record with a full PgpAuditResult', () => {
    expect(validate(pgpRecord)).toBe(true);
  });
});

describe('cross_check_audit schema: invalid shapes', () => {
  it('rejects a no-results record with an unknown confidence_action', () => {
    expect(validate({ ...noResults, confidence_action: 'skipped' })).toBe(false);
  });

  it('rejects a run record without ts', () => {
    const { ts: _ts, ...withoutTs } = runRecord;
    expect(validate(withoutTs)).toBe(false);
  });

  it('rejects a run record with an unknown extra field', () => {
    expect(validate({ ...runRecord, answer: 'Paris' })).toBe(false);
  });

  it('rejects a typed field outside its closed set', () => {
    expect(validate({ ...typedRunRecord, validation_status: 'maybe' })).toBe(false);
  });

  it('rejects a pgp-verify record whose result is not a PgpAuditResult', () => {
    expect(validate({ ...pgpRecord, result: 'verified' })).toBe(false);
  });

  it('rejects a pgp-verify record with an unknown verification_status', () => {
    const bad = clone(pgpRecord);
    bad.result.verification_status = 'maybe_verified';
    expect(validate(bad)).toBe(false);
  });

  it('rejects a pgp-verify record that is missing checked_at', () => {
    const bad = clone(pgpRecord);
    delete (bad.result as Record<string, unknown>).checked_at;
    expect(validate(bad)).toBe(false);
  });

  it('rejects a record with an unknown status', () => {
    expect(validate({ status: 'partial', reason: 'x', confidence_action: 'kept' })).toBe(false);
  });

  it('rejects a run record whose verifier is not adapter:<name>, system or dialogue', () => {
    expect(validate({ ...runRecord, verifier: 'mystery-source' })).toBe(false);
    expect(validate({ ...runRecord, verifier: 'adapter:' })).toBe(false);
  });
});

describe('cross_check_audit schema: sync with the code it mirrors', () => {
  const readUnion = (file: string, name: string): string[] => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'policy', 'pgp', file), 'utf8');
    const match = src.match(new RegExp(`export type ${name} =([\\s\\S]*?);`));
    if (!match) throw new Error(`type ${name} not found in ${file}`);
    return [...match[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
  };
  const pgpResultProps = schema.definitions.pgpAuditResult.properties;
  const enumOf = (prop: string) => (pgpResultProps[prop].enum as Array<string | null>).filter((v) => v !== null);

  it('matches PgpStatus, PgpReason and TrustStoreErrorCode in pgp/types.ts', () => {
    expect(enumOf('verification_status').sort()).toEqual(readUnion('types.ts', 'PgpStatus').sort());
    expect(enumOf('reason').sort()).toEqual(readUnion('types.ts', 'PgpReason').sort());
    expect(enumOf('trust_store_reason').sort()).toEqual(readUnion('types.ts', 'TrustStoreErrorCode').sort());
  });

  it('matches the closed validation_status set from #228', () => {
    expect(schema.definitions.runRecord.properties.validation_status.enum).toEqual([...CROSS_CHECK_VALIDATION_STATUSES]);
  });
});

describe('cross_check_audit schema: backward compatibility', () => {
  it('validates every cross_check_audit record stored in real, synthetic and benign cases', () => {
    const failures: string[] = [];
    let checked = 0;
    const visit = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) visit(full);
        else if (entry.name.endsWith('.json')) {
          const data = JSON.parse(fs.readFileSync(full, 'utf8'));
          if (!Array.isArray(data?.cross_check_audit)) continue;
          data.cross_check_audit.forEach((record: unknown, i: number) => {
            checked += 1;
            if (!validate(record)) failures.push(`${full}[${i}]: ${JSON.stringify(validate.errors)}`);
          });
        }
      }
    };
    for (const d of ['real_cases', 'synthetic_cases', 'benign_cases']) visit(path.join(REPO_ROOT, d));
    expect(checked).toBeGreaterThan(0);
    expect(failures).toEqual([]);
  });
});
