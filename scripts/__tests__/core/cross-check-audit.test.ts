import fs from 'fs';
import path from 'path';
import { REPO_ROOT } from '../../lib/paths';
import type { CrossCheckAuditFields } from '../../core/cross-check-audit';
import type { CrossCheckRunResult } from '../../policy/crossCheckAdapter';

// Legacy entry shape (before v0.4.0): no typed fields.
const legacyEntry: CrossCheckRunResult = {
  id: 'q1',
  verifier: 'dialogue',
  result: 'ok',
  ok: true,
  weight_applied: 0.1,
  ts: '2026-01-01T00:00:00.000Z',
};

describe('cross_check_audit typed fields (#229)', () => {
  it('accepts a legacy entry without any typed fields', () => {
    const entry: CrossCheckRunResult = legacyEntry;
    expect(entry.parsed_value).toBeUndefined();
    expect(entry.validation_status).toBeUndefined();
    expect(entry.extracted_signals).toBeUndefined();
    expect(entry.weight_delta).toBeUndefined();
  });

  it('accepts an entry that carries all four typed fields', () => {
    const typed: CrossCheckRunResult & CrossCheckAuditFields = {
      ...legacyEntry,
      parsed_value: '2026-03-02',
      validation_status: 'valid',
      extracted_signals: ['sig-1', 'sig-2'],
      weight_delta: -0.25,
    };
    expect(typed.validation_status).toBe('valid');
    expect(typed.extracted_signals).toEqual(['sig-1', 'sig-2']);
  });

  it('keeps runtime-only fields out of the top level of stored case files', () => {
    const runtimeOnly = ['answer', 'parsed_value', 'validation_status', 'extracted_signals', 'weight_delta'];
    const dirs = ['real_cases', 'synthetic_cases'].map((d) => path.join(REPO_ROOT, d));
    const offenders: string[] = [];
    const visit = (dir: string) => {
      for (const name of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, name.name);
        if (name.isDirectory()) visit(full);
        else if (name.name.endsWith('.json')) {
          const data = JSON.parse(fs.readFileSync(full, 'utf8'));
          for (const key of runtimeOnly) if (data && typeof data === 'object' && key in data) offenders.push(`${full}:${key}`);
        }
      }
    };
    dirs.forEach((d) => { if (fs.existsSync(d)) visit(d); });
    expect(offenders).toEqual([]);
  });
});
