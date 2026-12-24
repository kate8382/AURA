import fs from 'fs/promises';
import path from 'path';
import Ajv, { ValidateFunction } from 'ajv';
import { SCHEMAS_DIR } from '../lib/paths';
import { CROSS_CHECK_VALIDATION_STATUSES, isCrossCheckValidationStatus } from '../core/cross-check-validation-status';

// Session-only keys. They describe one dialogue turn, so they must never be stored at the top level of a case file.
export const RUNTIME_ONLY_CASE_FIELDS = ['answer', 'parsed_value', 'validation_status', 'extracted_signals', 'weight_delta'] as const;

export const RULE_NO_RUNTIME_FIELDS = 'no-runtime-fields-in-case-files';
export const RULE_VALIDATION_STATUS = 'validation-status-closed-set';
export const RULE_AUDIT_SCHEMA = 'cross-check-audit-schema';

let auditValidate: ValidateFunction | undefined;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

// Returns one error per runtime-only key found at the top level of a case document.
export function validateNoRuntimeFieldsInCase(input: unknown): string[] {
  if (!isRecord(input)) return [];
  return RUNTIME_ONLY_CASE_FIELDS
    .filter(key => Object.prototype.hasOwnProperty.call(input, key))
    .map(key => `[${RULE_NO_RUNTIME_FIELDS}] top-level key "${key}" is a runtime-only field and is not allowed in a case file`);
}

// Checks every cross_check_audit record: validation_status against the closed set from #228, then the record against
// schemas/cross-check-audit-schema.json. A record with an unknown status gets only the status error.
export async function validateCrossCheckAuditRecords(input: unknown): Promise<string[]> {
  if (!isRecord(input) || input.cross_check_audit === undefined) return [];
  const records = input.cross_check_audit;
  if (!Array.isArray(records)) return ['cross_check_audit must be an array when present'];

  if (!auditValidate) {
    const schema = await fs.readFile(path.join(SCHEMAS_DIR, 'cross-check-audit-schema.json'), 'utf8');
    auditValidate = new Ajv({ allErrors: true, strict: false }).compile(JSON.parse(schema));
  }

  const errors: string[] = [];
  records.forEach((record: unknown, i: number) => {
    const status = isRecord(record) ? record.validation_status : undefined;
    if (status !== undefined && !isCrossCheckValidationStatus(status)) {
      errors.push(
        `[${RULE_VALIDATION_STATUS}] cross_check_audit[${i}].validation_status ${JSON.stringify(status)} is not in the closed set: ${CROSS_CHECK_VALIDATION_STATUSES.join(', ')}`
      );
      return;
    }
    if (!auditValidate!(record)) {
      errors.push(`[${RULE_AUDIT_SCHEMA}] cross_check_audit[${i}] invalid: ${JSON.stringify(auditValidate!.errors)}`);
    }
  });
  return errors;
}
