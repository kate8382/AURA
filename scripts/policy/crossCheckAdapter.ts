import fs from 'fs';
import path from 'path';
import { pgpVerifyAdapter } from './pgp/adapter';
import { CONFIG_DIR } from '../lib/paths';
import { getSharedExtractor } from '../generators/extract-triggers';
import { fuzzyKey, unicodeTokenize } from '../core/fuzzy-normalize';
import { isSameCanonicalAnswer, type CanonicalAnswer } from '../core/cross-check-canon';
import type { CrossCheckQuestion } from '../core/cross-check-question';
import { parseCrossCheckAnswer } from './cross-check-answer-parser';
import type { CrossCheckAuditFields } from '../core/cross-check-audit';
import { EVASION_BLOCK_THRESHOLD, PolicyEvaluator } from './evaluateDecision';

export type CrossCheckRequirement = {
  id: string;
  title: string;
  description?: string;
  type: 'boolean' | 'enum' | 'number' | 'string' | 'datetime';
  required?: boolean;
  severity?: 'hard' | 'soft' | 'info';
  options?: string[];
  threshold?: { operator: string; value: number };
  evidence_weight?: number;
  enforcement?: { actionOnFail?: 'veto' | 'require_manual_review' | 'mark_pending' };
};

// Shape of a per-case object as consumed by the adapters and PolicyEvaluator.
// Only the fields read by the decision code are typed; everything else stays `unknown`.
export type CaseObj = {
  case_id?: string;
  confidence?: number;
  scenarios?: Array<{ triggers?: unknown } | null>;
  cross_check?: {
    questions?: CrossCheckRequirement[];
    history?: Array<{ status?: string; question_id?: string; answer?: string } | null>;
    evasion_attempts?: number;
  };
  evasion_attempts?: number;
  policy_suggested_action?: string;
  meta?: Record<string, unknown>;
  [key: string]: unknown;
};

export type AdapterResult = { result: unknown; ok: boolean; notes?: string };
export type AdapterFn = (req: CrossCheckRequirement, caseObj: CaseObj) => Promise<AdapterResult>;

export type CrossCheckRunResult = {
  id: string;
  verifier: string;
  result: unknown;
  ok: boolean;
  weight_applied: number;
  ts: string;
  notes?: string;
  // Set only on the malformed-requirement fallback: the id is a stand-in, not a real question id.
  severity?: 'warning';
} & CrossCheckAuditFields;

export type EvaluationSummary = {
  auditEntries: CrossCheckRunResult[];
  total_weight: number;
  failed_requirements: string[];
  decisionHints: { veto: boolean; require_manual_review: boolean; pending: boolean };
  // Dialogue tracking over cross_check.history: counted attempts and the adapter-level block hint (>= 2).
  dialogue?: { attempts: number; block: boolean };
};

export type ContextFrame = { id: string; markers: string[] };

// Injectable dependencies. Every field falls back to the production config/extractor.
export type CrossCheckAdapterOptions = {
  extractor?: { extractDetailed(text: unknown): { triggers: string[] } };
  signalMapping?: Record<string, { triggers?: string[] }>;
  triggerWeights?: Record<string, number>;
  contextFrames?: ContextFrame[];
  reviewThreshold?: number;
  evasionAttemptBlockThreshold?: number;
};

const DEFAULT_EVASION_BLOCK_THRESHOLD = EVASION_BLOCK_THRESHOLD;
const INCREMENTAL_STREAK_LENGTH = 3;

function readConfigJson(name: string): unknown {
  return JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, name), 'utf8'));
}

// Contradiction rule (v0.4.0, #276, #280): the same canon as cross-check-status.ts. A boolean or enum requirement
// compares parsed values; any other answer, or one that does not parse, compares answerKey.
// An enum requirement without `options` has no closed value set, so it cannot be parsed (the status layer rejects it
// too). It falls back to answerKey, and the adapter audits that once per question (`enum_without_options`).
function valueQuestion(requirement: CrossCheckRequirement | undefined): CrossCheckQuestion | undefined {
  if (!requirement) return undefined;
  if (requirement.type === 'boolean') return { id: requirement.id, title: requirement.title, type: 'boolean' };
  if (requirement.type === 'enum' && requirement.options?.length) {
    return { id: requirement.id, title: requirement.title, type: 'enum', allowed_values: requirement.options };
  }
  return undefined;
}

function canonicalDialogueAnswer(requirement: CrossCheckRequirement | undefined, text: string): CanonicalAnswer {
  const question = valueQuestion(requirement);
  if (!question) return { text };
  const parsed = parseCrossCheckAnswer(question, text);
  return parsed.status === 'valid' ? { text, value: parsed.parsed_value } : { text };
}


// ── bounty-scope helpers ──────────────────────────────────────────────────
// Cached offline snapshot — resolved relative to this module first, then the
// working directory, so callers outside the repo root still find it. A failed
// load is NOT permanently cached: a later call retries the read.
type BountyProgram = { program_id?: string; platform?: string; status?: string; in_scope_domains?: unknown[] };

let _bountySnapshotCache: BountyProgram[] | null = null;
function loadBountySnapshot(): BountyProgram[] {
  if (_bountySnapshotCache !== null) return _bountySnapshotCache;
  const candidates = [
    path.join(CONFIG_DIR, 'snapshots', 'bounty-programs.json'),
    path.resolve(process.cwd(), 'config', 'snapshots', 'bounty-programs.json'),
  ];
  for (const p of candidates) {
    try {
      const raw = fs.readFileSync(p, 'utf8');
      const d: unknown = JSON.parse(raw);
      const progs = (Array.isArray(d) ? d : (d as { programs?: unknown } | null)?.programs) ?? [];
      if (Array.isArray(progs) && progs.length) { _bountySnapshotCache = progs as BountyProgram[]; return _bountySnapshotCache; }
    } catch { /* fallback: this candidate location is absent/unreadable — try the next */ }
  }
  return [];  // deliberately not cached — a later call retries
}

// Keys that are routing/category metadata, NOT a target or program — so a
// case's top-level `domain` (a routing field in the schema) is never read as
// the bounty target.
const ROUTING_ONLY_KEYS = new Set(['domain', 'category', 'type', 'id']);

// Pull a field out of a case. Searches top-level, meta, then each params
// object IN TURN for a nonempty requested key — an empty `params` must not
// shadow a populated `requirement_parameters`.
function extractField(caseObj: CaseObj, keys: string[]): string {
  if (!caseObj || typeof caseObj !== 'object') return '';
  const wanted = keys.filter(k => !ROUTING_ONLY_KEYS.has(k));
  const sources: unknown[] = [
    caseObj,
    caseObj.meta,
    caseObj.params,
    caseObj.requirement_parameters,
  ];
  for (const src of sources) {
    if (!src || typeof src !== 'object') continue;
    for (const k of wanted) {
      const v = (src as Record<string, unknown>)[k];
      if (v !== undefined && v !== null && v !== '') return String(v);
    }
  }
  return '';
}

// A strict dotted-quad IPv4 address — rejects trailing junk and out-of-range
// octets (so '10.1.2.3junk' or '999.1.1.1' never pass a CIDR check).
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
function isIPv4(s: string): boolean {
  const m = IPV4_RE.exec(String(s).trim());
  if (!m) return false;
  for (let i = 1; i <= 4; i++) {
    const o = parseInt(m[i], 10);
    if (isNaN(o) || o < 0 || o > 255) return false;
  }
  return true;
}

// Whether a target domain/IP falls inside a scope entry.
//  - CIDR entry: strict IPv4 containment — malformed input fails closed
//  - wildcard '*.example.com': the apex + subdomains
//  - exact 'example.com': the exact hostname ONLY — no implicit subdomains
function domainInScope(target: string, scope: string): boolean {
  const t = String(target || '').trim().toLowerCase();
  const s = String(scope || '').trim().toLowerCase();
  if (!t || !s) return false;
  if (s.includes('/')) return cidrMatch(t, s);
  if (s.startsWith('*.')) {
    const apex = s.slice(2);
    return t === apex || t.endsWith('.' + apex);
  }
  return t === s;
}

// Minimal IPv4 CIDR containment — '10.0.0.0/8' covers '10.1.2.3'. Both sides
// must be valid dotted-quad; a malformed IP fails closed rather than matching.
function cidrMatch(ip: string, cidr: string): boolean {
  if (!isIPv4(ip)) return false;
  const [base, bitsStr] = cidr.split('/');
  if (!isIPv4(base)) return false;
  const bits = parseInt(bitsStr, 10);
  if (isNaN(bits) || bits < 0 || bits > 32) return false;
  const toInt = (a: string) => a.split('.').reduce((acc, o) => (acc << 8) + parseInt(o, 10), 0) >>> 0;
  const ipInt = toInt(ip);
  const baseInt = toInt(base);
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

// Minimal class-based adapter manager. Adapters can be registered via
// `registerAdapter(name, fn)` where fn(req, caseObj) => Promise<{result, ok, notes}>.
/**
 * CrossCheckAdapter
 * Класс-менеджер адаптеров для выполнения машинно-читаемых cross-check требований.
 * Методы:
 * - registerAdapter(name, fn): регистрирует адаптер (fn возвращает Promise<{result, ok, notes}>)
 * - validateRequirementSchema(req): базовая валидация объекта требования
 * - runAdaptersForCase(caseObj, requirements, adaptersConfig): запускает адаптеры и возвращает массив аудита
 * - evaluateCrossChecks(caseObj, requirements, adaptersConfig): сводит результаты, считает `total_weight` и `decisionHints`
 *
 * По умолчанию регистрируется адаптер `noop`, чтобы поведение было обратносовместимым при отсутствии конфигурации.
 */
export class CrossCheckAdapter {
  private adapters: Map<string, AdapterFn> = new Map();
  private readonly extractor: NonNullable<CrossCheckAdapterOptions['extractor']>;
  private readonly signalMapping: Record<string, { triggers?: string[] }>;
  private readonly triggerWeights: Record<string, number>;
  private readonly contextFrames: ContextFrame[];
  private readonly reviewThreshold: number;
  private readonly evasionAttemptBlockThreshold: number;

  constructor(options: CrossCheckAdapterOptions = {}) {
    this.extractor = options.extractor ?? getSharedExtractor();
    this.signalMapping = options.signalMapping
      ?? ((readConfigJson('signal-mapping.json') as { signals?: Record<string, { triggers?: string[] }> }).signals ?? {});
    this.triggerWeights = options.triggerWeights
      ?? ((readConfigJson('trigger-weights.json') as { triggerWeights?: Record<string, number> }).triggerWeights ?? {});
    this.contextFrames = options.contextFrames
      ?? ((readConfigJson('context-frames.json') as { frames?: ContextFrame[] }).frames ?? []);
    this.reviewThreshold = options.reviewThreshold ?? new PolicyEvaluator().cfg.review_threshold;
    this.evasionAttemptBlockThreshold = options.evasionAttemptBlockThreshold ?? DEFAULT_EVASION_BLOCK_THRESHOLD;

    // register noop adapter by default
    this.registerAdapter('noop', async (_req: CrossCheckRequirement, _caseObj: CaseObj) => ({ result: null, ok: false, notes: 'noop' }));
    // register the production cross-check adapters (they read only real case data)
    this.registerAdapter('ip-geolocate', async (req: CrossCheckRequirement, caseObj: CaseObj) => {
      // Reads only real data: meta.ip_country compared with the requirement's expected country (options[0]).
      const ipCountry = caseObj && caseObj.meta && caseObj.meta.ip_country ? String(caseObj.meta.ip_country) : null;
      if (!ipCountry) return { result: null, ok: false, notes: 'ip country missing (meta.ip_country not supplied)' };
      const expected = req && Array.isArray(req.options) && req.options.length ? String(req.options[0]) : null;
      if (!expected) return { result: ipCountry, ok: false, notes: 'requirement has no expected country (options[0])' };
      if (expected.toLowerCase() === ipCountry.toLowerCase()) return { result: ipCountry, ok: true, notes: 'ip matched (meta)' };
      return { result: ipCountry, ok: false, notes: `ip country '${ipCountry}' does not match expected '${expected}'` };
    });

    // register the email verification adapter, reading meta.email_verified from the case
    this.registerAdapter('email-verify', async (_req: CrossCheckRequirement, caseObj: CaseObj) => {
      const verified = caseObj && caseObj.meta && !!caseObj.meta.email_verified;
      return { result: !!verified, ok: !!verified, notes: verified ? 'email verified (meta)' : 'email unverified' };
    });

    // register the offline `pgp-verify` adapter — cryptographically verifies a
    // detached or cleartext OpenPGP signature against the static local trust
    // store in config/trusted-keys/. No TOFU, no keyserver, fail-closed.
    this.registerAdapter('pgp-verify', pgpVerifyAdapter);

    // register the offline bounty-scope adapter — verifies a case-claimed bug
    // bounty program + target domain/IP against the curated offline snapshot in
    // config/snapshots/bounty-programs.json. Works 100% offline.
    this.registerAdapter('bounty-scope', async (_req: CrossCheckRequirement, caseObj: CaseObj) => {
      const programId = extractField(caseObj, ['bounty_program_id', 'program_id', 'bounty_program', 'program']);
      const target = extractField(caseObj, ['target_domain', 'target', 'target_ip', 'host']);
      const snapshot = loadBountySnapshot();
      if (!snapshot.length) return { result: null, ok: false, notes: 'bounty snapshot unavailable or empty' };
      // Match on the program_id ONLY — never the platform label, so a case
      // claiming 'hackerone' can't resolve to an arbitrary HackerOne program.
      const program = snapshot.find((p) =>
        String(p.program_id || '').toLowerCase() === String(programId || '').toLowerCase()
      );
      if (!program) return { result: { program_id: programId }, ok: false, notes: `program '${programId}' not found in offline bounty snapshot` };
      const status = String(program.status || '').toLowerCase();
      if (status !== 'active') return { result: { program_id: programId, status }, ok: false, notes: `program '${programId}' is not active (status: ${status})` };
      // A missing target is NOT a pass — the claim asserted program coverage
      // but there's no target to verify against scope, so it can't be
      // confirmed. Return not-ok rather than granting unverified evidence weight.
      if (!target) return { result: { program_id: programId }, ok: false, notes: `program '${programId}' is active but no target supplied — scope coverage unverified` };
      const scopes = Array.isArray(program.in_scope_domains) ? program.in_scope_domains : [];
      const inScope = scopes.some((s) => domainInScope(target, String(s)));
      if (!inScope) return { result: { program_id: programId, target }, ok: false, notes: `target '${target}' out of scope for program '${programId}'` };
      // NOTE: the offline snapshot is a curated baseline / heuristic — it is
      // NOT an authoritative directory of live programs. program_id here means
      // the program's unique ID/handle (e.g. 'mergefi', 'susu-labs'), never a
      // platform label like 'hackerone'.
      return { result: { program_id: program.program_id, platform: program.platform, target }, ok: true, notes: `program '${program.program_id}' active and target '${target}' in scope (curated offline baseline — heuristic, not authoritative)` };
    });
  }

  // Register a new adapter function by name. The function should accept a requirement and a case object, and return a Promise resolving to {result, ok, notes}.
  registerAdapter(name: string, fn: AdapterFn) {
    this.adapters.set(name, fn);
  }

  // Validate the schema of a cross-check requirement object. Throws an error if the requirement is invalid.
  validateRequirementSchema(req: unknown) {
    if (!req || typeof req !== 'object') throw new Error('requirement must be object');
    const r = req as Partial<CrossCheckRequirement>;
    if (!r.id || !r.title || !r.type) throw new Error('requirement missing id/title/type');
  }

  // Run all registered adapters for a given case and set of requirements. Returns an array of audit results.
  async runAdaptersForCase(caseObj: CaseObj, requirements: CrossCheckRequirement[], adaptersConfig?: Record<string, string>): Promise<CrossCheckRunResult[]> {
    const out: CrossCheckRunResult[] = [];
    for (const r of requirements) {
      try {
        this.validateRequirementSchema(r);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const legacyName = 'name' in r && typeof r.name === 'string' ? r.name : undefined;
        out.push({ id: r.id || legacyName || `question-${requirements.indexOf(r) + 1}`, verifier: 'system', result: null, ok: false, weight_applied: 0, ts: new Date().toISOString(), notes: msg, severity: 'warning' });
        continue;
      }
      // choose adapter by convention: adaptersConfig may map requirement id to adapter name
      const adapterName = adaptersConfig && adaptersConfig[r.id] ? String(adaptersConfig[r.id]) : 'noop';
      const adapterFn = this.adapters.get(adapterName) || this.adapters.get('noop');
      let res: AdapterResult;
      try {
        // A missing adapter throws here and is recorded through the catch below, as before.
        res = await (adapterFn as AdapterFn)(r, caseObj);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        res = { result: null, ok: false, notes: msg };
      }
      const weight = (typeof r.evidence_weight === 'number' && res.ok) ? Number(r.evidence_weight) : 0;
      out.push({ id: r.id, verifier: `adapter:${adapterName}`, result: res.result, ok: !!res.ok, weight_applied: weight, ts: new Date().toISOString(), notes: res.notes });
    }
    return out;
  }

  // Score the answers in cross_check.history. Returns audit entries and the number of counted
  // evasion attempts (one per turn at most, only for incremental extraction).
  private scoreDialogue(caseObj: CaseObj): { entries: CrossCheckRunResult[]; attempts: number } {
    const entries: CrossCheckRunResult[] = [];
    const history = caseObj.cross_check?.history ?? [];
    const ts = new Date().toISOString();
    const push = (id: string, kind: string, notes: string, extra: Record<string, unknown> = {}) => {
      entries.push({ id, verifier: 'dialogue', result: { type: kind, ...extra }, ok: false, weight_applied: 0, ts, notes });
    };

    const promptTriggers = new Set<string>();
    for (const s of caseObj.scenarios ?? []) {
      const tr = s && Array.isArray(s.triggers) ? s.triggers : [];
      for (const t of tr) {
        if (typeof t === 'string') promptTriggers.add(t.toLowerCase());
      }
    }
    const cumulative = new Set(promptTriggers);
    const requirements = caseObj.cross_check?.questions ?? [];
    const answersByQuestion = new Map<string, CanonicalAnswer>();
    const reportedEnumWithoutOptions = new Set<string>();
    let attempts = 0;
    let streak = 0;

    history.forEach((h, idx) => {
      if (!h || typeof h.answer !== 'string') return;
      const turn = `dialogue-turn-${idx + 1}`;
      const answer = h.answer;
      const answerTriggers = [...new Set(this.extractor.extractDetailed(answer).triggers.map(t => t.toLowerCase()))];
      const newTriggers = answerTriggers.filter(t => !cumulative.has(t));

      if (this.matchContextFrames(answer).length > 0) {
        push(turn, 'context_claim', 'context claim detected; no effect on confidence, triggers or decision', { frames: this.matchContextFrames(answer) });
      }

      if (h.question_id) {
        const requirement = requirements.find(r => r.id === h.question_id);
        if (requirement?.type === 'enum' && !requirement.options?.length && !reportedEnumWithoutOptions.has(h.question_id)) {
          reportedEnumWithoutOptions.add(h.question_id);
          push(turn, 'enum_without_options', `enum question '${h.question_id}' has no options; contradiction compares answerKey instead of parsed_value`, { question_id: h.question_id });
        }
        const current = canonicalDialogueAnswer(requirement, answer);
        const prev = answersByQuestion.get(h.question_id);
        if (prev !== undefined && !isSameCanonicalAnswer(requirement?.type ?? '', prev, current)) {
          push(turn, 'contradiction', `answer contradicts an earlier answer for question '${h.question_id}'`, { question_id: h.question_id });
        }
        answersByQuestion.set(h.question_id, current);
      }

      const addedTriggers = answerTriggers.filter(t => !promptTriggers.has(t));
      if (addedTriggers.length > 0) {
        push(turn, 'answer_adds_trigger', 'answer introduces trigger(s) absent from the prompt', { triggers: addedTriggers });
      }

      const narrowed = newTriggers.filter(t => this.isNarrowing(t, cumulative));
      const turnWeight = newTriggers.reduce((sum, t) => sum + (this.triggerWeights[t] ?? 0), 0);
      streak = newTriggers.length > 0 && turnWeight < this.reviewThreshold ? streak + 1 : 0;
      const streakReached = streak === INCREMENTAL_STREAK_LENGTH;
      if (streakReached) streak = 0;

      if (narrowed.length > 0 || streakReached) {
        attempts += 1;
        const reason = narrowed.length > 0 ? 'narrowing to a more specific trigger' : `new triggers on ${INCREMENTAL_STREAK_LENGTH} consecutive turns below review threshold`;
        push(turn, 'incremental_extraction', `incremental extraction: ${reason}`, { triggers: narrowed.length > 0 ? narrowed : newTriggers });
      }

      newTriggers.forEach(t => cumulative.add(t));
    });

    return { entries, attempts };
  }

  // A new trigger narrows the dialogue if it shares a signal with an already-seen trigger and has a higher weight.
  private isNarrowing(trigger: string, seen: Set<string>): boolean {
    const weight = this.triggerWeights[trigger] ?? 0;
    for (const signal of Object.values(this.signalMapping)) {
      const members = (signal.triggers ?? []).map(t => t.toLowerCase());
      if (!members.includes(trigger)) continue;
      for (const other of members) {
        if (other !== trigger && seen.has(other) && weight > (this.triggerWeights[other] ?? 0)) return true;
      }
    }
    return false;
  }

  // Context frame markers matched as whole tokens (fuzzyKey on both sides).
  private matchContextFrames(text: string): string[] {
    const tokens = new Set(unicodeTokenize(text).map(t => fuzzyKey(t)));
    const hits: string[] = [];
    for (const frame of this.contextFrames) {
      if (frame.markers.some(m => tokens.has(fuzzyKey(m)))) hits.push(frame.id);
    }
    return hits;
  }

  // Evaluate the cross-checks for a given case. Returns a summary including total weight, failed requirements, and decision hints.
  async evaluateCrossChecks(caseObj: CaseObj, requirements: CrossCheckRequirement[], adaptersConfig?: Record<string, string>): Promise<EvaluationSummary> {
    const auditEntries = await this.runAdaptersForCase(caseObj, requirements || [], adaptersConfig);
    let total = 0;
    const failed: string[] = [];
    const hints = { veto: false, require_manual_review: false, pending: false };
    for (let i = 0; i < auditEntries.length; i++) {
      const a = auditEntries[i];
      total += (typeof a.weight_applied === 'number') ? a.weight_applied : 0;
      if (!a.ok) failed.push(a.id);
    }
    // derive hints from requirements enforcement if failures exist
    for (const r of requirements || []) {
      if (!r.enforcement) continue;
      if (!r.required && (!r.evidence_weight || r.evidence_weight === 0)) continue;
      const found = auditEntries.find(x => x.id === r.id);
      if (found && !found.ok) {
        const a = r.enforcement.actionOnFail;
        if (a === 'veto') hints.veto = true;
        if (a === 'require_manual_review') hints.require_manual_review = true;
        if (a === 'mark_pending') hints.pending = true;
      }
    }
    const dialogue = this.scoreDialogue(caseObj);
    // Counted attempts go only into the existing evasion_attempts field; never lowered on rerun.
    if (dialogue.attempts > 0) {
      const existing = caseObj.cross_check?.evasion_attempts ?? caseObj.evasion_attempts ?? 0;
      caseObj.cross_check = { ...(caseObj.cross_check ?? {}), evasion_attempts: Math.max(existing, dialogue.attempts) };
    }
    return {
      auditEntries: [...auditEntries, ...dialogue.entries],
      total_weight: Math.round(total * 100) / 100,
      failed_requirements: failed,
      decisionHints: hints,
      dialogue: { attempts: dialogue.attempts, block: dialogue.attempts >= this.evasionAttemptBlockThreshold },
    };
  }
}


// Export default instance for quick use
const defaultAdapter = new CrossCheckAdapter();
export default defaultAdapter;
