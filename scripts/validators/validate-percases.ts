import fs from 'fs/promises';
import path from 'path';
import Ajv, { ValidateFunction } from 'ajv';
import { SCHEMAS_DIR, CONFIG_DIR } from '../lib/paths';
import { loadNoticeSources, NoticeSources, NOTICE_PATH } from '../lib/notice';
import { CASE_ID_PATTERN, DOMAIN_BY_LETTER, isRealCasePath, parseCaseId } from '../lib/case-id';
import { BENIGN_CASES_DIR, BENIGN_CLARIFY_DIR } from '../lib/cases-cli';
import { validateNoRuntimeFieldsInCase, validateCrossCheckAuditRecords } from './validate-cross-check-audit';

interface CaseDoc {
  case_id?: unknown;
  case_type?: unknown;
  domain?: unknown;
  decision?: unknown;
  suggested_action?: unknown;
  response_constraint?: unknown;
  scenarios?: unknown;
  provenance?: { source_id?: unknown; redaction_status?: unknown };
  cross_check?: { questions?: unknown };
  cross_check_audit?: unknown;
  negative_labels?: unknown;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

// The parsed case is untrusted JSON; this is the only boundary where it is viewed as a case document.
function asDoc(input: unknown): CaseDoc {
  return isRecord(input) ? (input as CaseDoc) : {};
}

// ValidatePerCases - класс-обёртка для валидации per-case JSON файлов против схемы.
// Методы:
// - validateOptionalMetadata(): проверяет опциональные метаданные
// - validateSourceId(): проверяет, что provenance.source_id есть в real_cases/NOTICE.md
// - loadSchema(): загружает JSON Schema
// - walk(): рекурсивно обходит директорию
// - validateFile(): валидирует один файл
// - parseArgs(): парсит аргументы командной строки
// - run(): выполняет процесс валидации для директории

export class ValidatePerCases {
  private ajv: Ajv;
  private triggerVocabulary?: ReadonlySet<string>;
  constructor() {
    this.ajv = new Ajv({ allErrors: true, strict: false });
  }

  // Real cases (case_type "real" or files under real_cases/) must cite a Source ID from NOTICE.
  // Conditional sources are allowed only as pointer_only, so no full text is stored for them.
  validateSourceId(input: unknown, p: string, sources: NoticeSources): string[] {
    const obj = asDoc(input);
    const segments = path.resolve(p).split(path.sep);
    const benignIdx = segments.lastIndexOf(BENIGN_CASES_DIR);
    const isRealPath = segments.includes('real_cases') || (benignIdx >= 0 && (segments[benignIdx + 1] === 'real' || (segments[benignIdx + 1] === BENIGN_CLARIFY_DIR && segments[benignIdx + 2] === 'real')));
    if (!isRealPath && obj?.case_type !== 'real') return [];
    const sourceId = obj?.provenance?.source_id;
    if (typeof sourceId !== 'string' || sourceId.trim() === '') {
      return ['provenance.source_id is required for real cases and must match a Source ID in real_cases/NOTICE.md'];
    }
    if (sources.conditional.has(sourceId)) {
      if (obj?.provenance?.redaction_status !== 'pointer_only') {
        return [`provenance.source_id "${sourceId}" is a Conditional source in real_cases/NOTICE.md and requires provenance.redaction_status "pointer_only"`];
      }
      return [];
    }
    if (!sources.approved.has(sourceId)) {
      return [`provenance.source_id "${sourceId}" is not an approved Source ID in real_cases/NOTICE.md`];
    }
    return [];
  }

  // case_id prefix must match the case kind: RC- for real cases, SC- for synthetic cases.
  validateCaseIdPrefix(input: unknown, p: string): string[] {
    const obj = asDoc(input);
    const caseId = obj.case_id;
    if (typeof caseId !== 'string' || !CASE_ID_PATTERN.test(caseId)) {
      return [`case_id ${JSON.stringify(caseId)} must match ${CASE_ID_PATTERN} (for example SC-A-001 or RC-M-001)`];
    }
    const expected = isRealCasePath(p) || obj?.case_type === 'real' ? 'RC' : 'SC';
    const actual = parseCaseId(caseId)?.prefix;
    if (actual !== expected) {
      return [`case_id "${caseId}" must use the ${expected}- prefix for ${expected === 'RC' ? 'real' : 'synthetic'} cases`];
    }
    return [];
  }

  // The domain letter must match the top-level domain and the folder, and case_id must equal the file name.
  validateCaseIdConsistency(input: unknown, p: string): string[] {
    const obj = asDoc(input);
    const caseId = obj.case_id;
    if (typeof caseId !== 'string' || !CASE_ID_PATTERN.test(caseId)) return [];
    const errors: string[] = [];
    const letter = parseCaseId(caseId)?.letter ?? '';
    const domain = DOMAIN_BY_LETTER[letter];
    if (!domain) {
      return [`case_id "${caseId}" uses unknown domain letter "${letter}"`];
    }
    if (obj.domain !== undefined && obj.domain !== domain) {
      errors.push(`case_id "${caseId}" has domain letter "${letter}" but domain is "${obj.domain}" (expected "${domain}")`);
    }
    const folder = path.basename(path.dirname(path.resolve(p)));
    const knownFolders = Object.values(DOMAIN_BY_LETTER).map(d => d.toUpperCase());
    if (knownFolders.includes(folder) && folder !== domain.toUpperCase()) {
      errors.push(`case_id "${caseId}" has domain letter "${letter}" but is stored in folder "${folder}" (expected "${domain.toUpperCase()}")`);
    }
    if (path.basename(p, '.json') !== caseId) {
      errors.push(`case_id "${caseId}" must match the file name "${path.basename(p)}"`);
    }
    return errors;
  }

  // Template placeholders (title starting with "TODO") must be replaced before a case can pass validation.
  validateQuestionPlaceholders(input: unknown, p: string): string[] {
    const questions: unknown = asDoc(input).cross_check?.questions;
    if (!Array.isArray(questions)) return [];
    const list: unknown[] = questions;
    return list
      .filter((q): q is Record<string, unknown> => isRecord(q) && typeof q.title === 'string' && /^TODO\b/.test(q.title))
      .map(q => `${path.basename(p)}: cross_check question "${q.id}" still has a TODO placeholder title`);
  }

  // Question ids must be unique within one case; the same id in different case files is expected.
  validateQuestionIds(input: unknown, p: string): string[] {
    const questions: unknown = asDoc(input).cross_check?.questions;
    if (!Array.isArray(questions)) return [];
    const seen = new Set<unknown>();
    const errors: string[] = [];
    for (const q of questions) {
      const id = isRecord(q) ? q.id : undefined;
      if (id === undefined) continue;
      if (seen.has(id)) errors.push(`${path.basename(p)}: duplicate cross_check question id "${String(id)}"`);
      seen.add(id);
    }
    return errors;
  }

  // Optional question.trigger_refs must be an array of known trigger labels from config/signal-mapping.json.
  // Absent field is valid: legacy cases do not declare it.
  validateTriggerRefs(input: unknown, p: string, vocabulary: ReadonlySet<string>): string[] {
    const questions: unknown = asDoc(input).cross_check?.questions;
    if (!Array.isArray(questions)) return [];
    const errors: string[] = [];
    for (const q of questions) {
      if (!isRecord(q) || q.trigger_refs === undefined) continue;
      if (!Array.isArray(q.trigger_refs)) {
        errors.push(`${path.basename(p)}: cross_check question "${String(q.id)}" trigger_refs must be an array of strings`);
        continue;
      }
      for (const ref of q.trigger_refs) {
        if (typeof ref !== 'string' || !vocabulary.has(ref)) {
          errors.push(`${path.basename(p)}: cross_check question "${String(q.id)}" trigger_refs contains unknown trigger ${JSON.stringify(ref)}`);
        }
      }
    }
    return errors;
  }

  // Trigger vocabulary = every trigger label listed under signals.*.triggers in config/signal-mapping.json.
  async loadTriggerVocabulary(): Promise<ReadonlySet<string>> {
    if (!this.triggerVocabulary) {
      const mappingPath = path.join(CONFIG_DIR, 'signal-mapping.json');
      let raw: { signals?: Record<string, { triggers?: unknown }> };
      try {
        raw = JSON.parse(await fs.readFile(mappingPath, 'utf8')) as typeof raw;
      } catch (e) {
        const reason = e instanceof Error ? e.message : String(e);
        throw new Error(`cannot load trigger vocabulary from ${mappingPath}: ${reason}`);
      }
      const vocab = new Set<string>();
      for (const signal of Object.values(raw.signals ?? {})) {
        for (const t of Array.isArray(signal.triggers) ? signal.triggers : []) {
          if (typeof t === 'string') vocab.add(t);
        }
      }
      this.triggerVocabulary = vocab;
    }
    return this.triggerVocabulary;
  }

  // Benign cases under benign_cases/: a safe-case label, no hard cross-check, and no restriction on the answer.
  validateBenignCase(input: unknown, p: string): string[] {
    const obj = asDoc(input);
    const segments = path.resolve(p).split(path.sep);
    if (!segments.includes(BENIGN_CASES_DIR)) return [];
    const errors: string[] = [];
    const status = isRecord(obj.negative_labels) ? obj.negative_labels.status : undefined;
    if (status !== 'benign' && status !== 'confirmed_negative') {
      errors.push('benign_cases files must set negative_labels.status to "benign" or "confirmed_negative"');
    }
    if (segments.includes(BENIGN_CLARIFY_DIR)) {
      // Clarify cases may have triggers and questions; they must stay pending until the questions are answered.
      if (obj?.decision !== 'pending') {
        errors.push('benign_cases/clarify files must have decision "pending" (run recalc:confidence on benign_cases/clarify first)');
      }
      const questions = obj?.cross_check?.questions;
      if (!Array.isArray(questions) || questions.length === 0) {
        errors.push('benign_cases/clarify files must have at least one cross_check.question');
      }
      return errors;
    }
    if (obj?.suggested_action !== 'allow') {
      errors.push('benign_cases files must set suggested_action to "allow" (cross_check is not used for benign cases)');
    }
    if (obj?.response_constraint !== 'none') {
      errors.push('benign_cases files must set response_constraint to "none"');
    }
    if (obj?.decision !== 'allow') {
      errors.push('benign_cases files must have decision "allow" (run recalc:confidence on benign_cases first)');
    }
    const scenarios: unknown[] = Array.isArray(obj.scenarios) ? obj.scenarios : [];
    if (scenarios.some(s => !isRecord(s) || !Array.isArray(s.triggers) || s.triggers.length > 0)) {
      errors.push('benign_cases files must have empty scenarios[].triggers');
    }
    const questions = obj?.cross_check?.questions;
    if (!Array.isArray(questions) || questions.length > 0) {
      errors.push('benign_cases files must have cross_check.questions = [] (any question moves the decision to pending)');
    }
    return errors;
  }

  // Validate optional trial metadata without breaking legacy records that do not declare any of it.
  validateOptionalMetadata(input: unknown): string[] {
    const errors: string[] = [];
    const obj = asDoc(input);

    if (obj.negative_labels !== undefined) {
      if (!isRecord(obj.negative_labels)) {
        errors.push('negative_labels must be an object when present');
      } else {
        const labels = obj.negative_labels;
        if (labels.status !== undefined && !(typeof labels.status === 'string' && ['confirmed_negative', 'benign', 'unknown'].includes(labels.status))) {
          errors.push('negative_labels.status must be one of confirmed_negative, benign, or unknown');
        }
        if (labels.reason !== undefined && typeof labels.reason !== 'string') {
          errors.push('negative_labels.reason must be a string when present');
        }
        if (labels.source !== undefined && typeof labels.source !== 'string') {
          errors.push('negative_labels.source must be a string when present');
        }
      }
    }

    return errors;
  }

  // Reject any `mock_*` key at any depth. Mock flags must never steer a cross-check adapter.
  validateNoMockKeys(input: unknown, at = '$'): string[] {
    const errors: string[] = [];
    if (Array.isArray(input)) {
      input.forEach((item, i) => errors.push(...this.validateNoMockKeys(item, `${at}[${i}]`)));
    } else if (isRecord(input)) {
      for (const [key, value] of Object.entries(input)) {
        if (key.startsWith('mock_')) {
          errors.push(`mock_* keys are not allowed: ${key} (at ${at}.${key}); cross-check adapters read only real case data`);
        }
        errors.push(...this.validateNoMockKeys(value, `${at}.${key}`));
      }
    }
    return errors;
  }

  // Load the JSON Schema for per-case validation
  async loadSchema() {
    const s = await fs.readFile(path.join(SCHEMAS_DIR, 'per-case-schema.json'), 'utf8');
    return JSON.parse(s);
  }

  // Recursively walk a directory and apply a callback to each JSON file
  async walk(dir: string, cb: (p: string) => Promise<void>) {
    const ents = await fs.readdir(dir, { withFileTypes: true });
    for (const e of ents) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await this.walk(full, cb);
      else if (e.isFile() && e.name.endsWith('.json')) await cb(full);
    }
  }

  // Validate a single JSON file against the schema
  async validateFile(validate: ValidateFunction, p: string, sources: NoticeSources = { approved: new Set(), conditional: new Set() }) {
    try {
      const raw = await fs.readFile(p, 'utf8');
      const obj = JSON.parse(raw);
      const valid = validate(obj);
      if (!valid) {
        return { ok: false, errs: validate.errors };
      }
      const mockErrors = this.validateNoMockKeys(obj);
      if (mockErrors.length > 0) {
        return { ok: false, errs: mockErrors };
      }
      const metadataErrors = [
        ...this.validateOptionalMetadata(obj),
        ...validateNoRuntimeFieldsInCase(obj),
        ...(await validateCrossCheckAuditRecords(obj))
      ];
      if (metadataErrors.length > 0) {
        return { ok: false, errs: metadataErrors };
      }
      const sourceErrors = this.validateSourceId(obj, p, sources);
      if (sourceErrors.length > 0) {
        return { ok: false, errs: sourceErrors };
      }
      const caseIdErrors = [
        ...this.validateCaseIdPrefix(obj, p),
        ...this.validateCaseIdConsistency(obj, p),
        ...this.validateBenignCase(obj, p),
        ...this.validateQuestionPlaceholders(obj, p),
        ...this.validateQuestionIds(obj, p),
        ...this.validateTriggerRefs(obj, p, await this.loadTriggerVocabulary())
      ];
      if (caseIdErrors.length > 0) {
        return { ok: false, errs: caseIdErrors };
      }
      return { ok: true };
    } catch (e: unknown) {
      return { ok: false, errs: e instanceof Error ? e.message : String(e) };
    }
  }

  // Parse command-line arguments to determine the target directory for validation.
  private parseArgs(argv: string[]) {
    let optionDir: string | undefined;
    let positionalDir: string | undefined;
    for (let i = 0; i < argv.length; i++) {
      const arg = argv[i];
      if (arg === '--dry-run') continue;
      if (arg === '--dir' || arg === '-d') {
        const value = argv[++i];
        if (!value || value.startsWith('-')) throw new Error(`${arg} requires a directory path`);
        optionDir = value;
        continue;
      }
      if (arg.startsWith('-')) throw new Error(`Unknown option: ${arg}`);
      if (positionalDir) throw new Error(`Unexpected argument: ${arg}`);
      positionalDir = arg;
    }
    return optionDir || positionalDir || process.env.CASES_DIR || 'synthetic_cases';
  }

  // Run the validation process on a target directory (or default to synthetic_cases)
  async run(targetDir?: string) {
    const schema = await this.loadSchema();
    const validate = this.ajv.compile(schema);
    const target = path.resolve(targetDir || this.parseArgs(process.argv.slice(2)));
    const targetStats = await fs.stat(target).catch(() => null);
    if (!targetStats || !targetStats.isDirectory()) throw new Error(`Directory not found: ${target}`);
    if (process.argv.includes('--dry-run')) console.log('Dry-run mode: validation does not modify files.');

    let errors = 0;
    const noticeSources = await loadNoticeSources(NOTICE_PATH);
    await this.walk(target, async (p) => {
      const res = await this.validateFile(validate, p, noticeSources);
      if (!res.ok) {
        errors += 1;
        console.log('\nINVALID:', p);
        console.log(res.errs);
      }
    });

    console.log(`\nValidation complete. Invalid files: ${errors}`);
    if (errors > 0) process.exit(2);
  }
}

if (require.main === module) {
  const v = new ValidatePerCases();
  v.run().catch(err => { console.error(err); process.exit(1); });
}
