import fs from 'fs';
import path from 'path';
import { REPO_ROOT } from '../../lib/paths';
import { CrossCheckAuditContractError, assertCrossCheckAuditFields } from '../../core/cross-check-audit';

describe('assertCrossCheckAuditFields', () => {
  it('accepts a legacy entry without typed fields', () => {
    const legacy = { id: 'q1', verifier: 'dialogue', result: 'ok', ok: true, weight_applied: 0.1, ts: '2026-01-01T00:00:00.000Z' };
    expect(assertCrossCheckAuditFields(legacy)).toBe(legacy);
  });

  it('accepts all four typed fields with each parsed_value shape', () => {
    for (const parsed_value of ['2026-03-02', 'yes', 42, true]) {
      expect(() =>
        assertCrossCheckAuditFields({ parsed_value, validation_status: 'valid', extracted_signals: ['sig-1'], weight_delta: -0.25 }),
      ).not.toThrow();
    }
  });

  it('rejects a parsed_value that is not a string, number or boolean', () => {
    expect(() => assertCrossCheckAuditFields({ parsed_value: null })).toThrow(
      expect.objectContaining({ rule: 'invalid_parsed_value' }),
    );
    expect(() => assertCrossCheckAuditFields({ parsed_value: NaN })).toThrow(CrossCheckAuditContractError);
  });

  it('rejects a validation_status outside the closed set', () => {
    expect(() => assertCrossCheckAuditFields({ validation_status: 'maybe' })).toThrow(
      expect.objectContaining({ rule: 'invalid_validation_status' }),
    );
  });

  it('rejects extracted_signals that are not an array of non-empty strings', () => {
    expect(() => assertCrossCheckAuditFields({ extracted_signals: 'sig-1' })).toThrow(
      expect.objectContaining({ rule: 'invalid_extracted_signals' }),
    );
    expect(() => assertCrossCheckAuditFields({ extracted_signals: ['sig-1', '  '] })).toThrow(
      expect.objectContaining({ rule: 'invalid_extracted_signals' }),
    );
  });

  it('rejects a non-finite weight_delta', () => {
    expect(() => assertCrossCheckAuditFields({ weight_delta: Infinity })).toThrow(
      expect.objectContaining({ rule: 'invalid_weight_delta' }),
    );
  });
});

describe('stored cases', () => {
  it('keep runtime-only fields out of the top level of real and synthetic case files', () => {
    const runtimeOnly = ['answer', 'parsed_value', 'validation_status', 'extracted_signals', 'weight_delta'];
    const offenders: string[] = [];
    const visit = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) visit(full);
        else if (entry.name.endsWith('.json')) {
          const data = JSON.parse(fs.readFileSync(full, 'utf8'));
          for (const key of runtimeOnly) if (data && typeof data === 'object' && key in data) offenders.push(`${full}:${key}`);
        }
      }
    };
    for (const d of ['real_cases', 'synthetic_cases']) {
      const dir = path.join(REPO_ROOT, d);
      if (fs.existsSync(dir)) visit(dir);
    }
    expect(offenders).toEqual([]);
  });
});
