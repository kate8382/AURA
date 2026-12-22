import { isCrossCheckValidationStatus, type CrossCheckValidationStatus } from './cross-check-validation-status';

// Optional typed fields for a cross_check_audit entry (v0.4.0, #229).
// All four are optional so records written before v0.4.0 stay valid. Existing audit fields are not renamed or retyped.
// These fields are written only inside cross_check_audit entries, never at the top level of a case file.

export type CrossCheckAuditFields = {
  // Parsed value of the answer: boolean (boolean), string (string, enum, datetime as ISO 8601) or number (number) from 1.1.
  parsed_value?: string | number | boolean;
  validation_status?: CrossCheckValidationStatus;
  // signal_ids extracted from the validated answer.
  extracted_signals?: string[];
  weight_delta?: number;
};

export type CrossCheckAuditRule =
  | 'invalid_parsed_value'
  | 'invalid_validation_status'
  | 'invalid_extracted_signals'
  | 'invalid_weight_delta';

export class CrossCheckAuditContractError extends Error {
  constructor(message: string, readonly rule: CrossCheckAuditRule) {
    super(`${message} [rule: ${rule}]`);
    this.name = 'CrossCheckAuditContractError';
  }
}

// Validates only the typed fields that are present. Absent fields are allowed (legacy entries).
export const assertCrossCheckAuditFields = (input: unknown): CrossCheckAuditFields => {
  const entry = (input ?? {}) as Record<string, unknown>;

  if ('parsed_value' in entry) {
    const v = entry.parsed_value;
    if (!(typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)))) {
      throw new CrossCheckAuditContractError('parsed_value must be a string, number or boolean', 'invalid_parsed_value');
    }
  }
  if ('validation_status' in entry && !isCrossCheckValidationStatus(entry.validation_status)) {
    throw new CrossCheckAuditContractError('validation_status must be one of the closed statuses', 'invalid_validation_status');
  }
  if ('extracted_signals' in entry) {
    const v = entry.extracted_signals;
    if (!Array.isArray(v) || v.some((s) => typeof s !== 'string' || s.trim() === '')) {
      throw new CrossCheckAuditContractError('extracted_signals must be an array of non-empty strings', 'invalid_extracted_signals');
    }
  }
  if ('weight_delta' in entry && (typeof entry.weight_delta !== 'number' || !Number.isFinite(entry.weight_delta))) {
    throw new CrossCheckAuditContractError('weight_delta must be a finite number', 'invalid_weight_delta');
  }

  return entry as CrossCheckAuditFields;
};

