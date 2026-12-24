// Shared cross_check_audit fixtures from #230 (1.5). Used by the schema tests and the #231 validator tests.

export const TS = '2026-12-18T10:00:00.000Z';

export const noResults = {
  status: 'no_results',
  reason: 'no cross_check.questions for this case; confidence derived from triggers and signal_ids only',
  confidence_action: 'recalculated',
};

// Legacy run record, as written by the adapter before v0.4.0 (#172 era shape, no typed fields).
export const runRecord = { id: 'q1-ip-country', verifier: 'adapter:ip-geolocate', result: 'DE', ok: true, weight_applied: 0.2, ts: TS, notes: 'ip matched (meta)' };

// Run record with the optional typed fields from #229.
export const typedRunRecord = {
  ...runRecord,
  id: 'q2-start-date',
  verifier: 'dialogue',
  result: { type: 'answer_adds_trigger' },
  parsed_value: '2026-03-02',
  validation_status: 'valid',
  extracted_signals: ['sig-1'],
  weight_delta: -0.25,
};

export const pgpRecord = {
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

export const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
