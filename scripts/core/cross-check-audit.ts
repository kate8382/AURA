import type { CrossCheckValidationStatus } from './cross-check-validation-status';

// Optional typed fields for a cross_check_audit entry (v0.4.0, #229).
// All four are optional so records written before v0.4.0 stay valid. Existing audit fields are not renamed or retyped.
// These fields are written only inside cross_check_audit entries, never at the top level of a case file.

export type CrossCheckAuditFields = {
  // Value the raw answer was parsed to. Its shape depends on the question type (1.1).
  parsed_value?: unknown;
  validation_status?: CrossCheckValidationStatus;
  // signal_ids extracted from the validated answer.
  extracted_signals?: string[];
  weight_delta?: number;
};
