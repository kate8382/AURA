import { existsSync, readFileSync, promises as fs } from 'fs';
import path from 'path';
import PolicyEvaluator from '../policy/evaluateDecision';
import CrossCheckAdapter, { CrossCheckAdapter as CrossCheckAdapterClass } from '../policy/crossCheckAdapter';
import type { CaseObj, CrossCheckRunResult } from '../policy/crossCheckAdapter';
import type { CrossCheckAuditFields } from '../core/cross-check-audit';
import type { Decision, TriggerProvenance } from '../policy/evaluateDecision';
import { reorderCaseKeys } from '../core/utils';
import { generateSignalIds } from './generate-trigger-weights';
import { getSharedExtractor, normalizeTriggerIdentity } from './extract-triggers';
import { logError, logWarn, runCli } from '../core/logger';
import { assertRealWriteAllowed } from '../lib/cases-cli';
import { CONFIG_DIR, REPO_ROOT } from '../lib/paths';

// A case as stored on disk. Fields written by recalc are typed; the rest stay open.
type Entry = CaseObj & {
  category?: string;
  signal_ids?: string[];
  confidence_raw?: number;
  decision?: Decision;
  decision_reasons?: string[];
  cross_check_audit?: Array<CrossCheckRunResult | NoResultsAuditEntry>;
};
type SignalEntry = string[] | { triggers?: string[] };
type Change = [string, Record<string, unknown>, Record<string, unknown>];
// Case without cross-check results; `action` says whether its confidence was kept or recalculated.
type NoResult = { case_id: string; action: 'kept' | 'recalculated' };
// Audit entry written when a case has no cross-check results (see markNoResults in recalc()).
type NoResultsAuditEntry = { status: 'no_results'; reason: string; confidence_action: 'kept' | 'recalculated' };
const NO_RESULTS_REASON = 'no cross_check.questions for this case; confidence derived from triggers and signal_ids only';

/**
 * RecalcConfidence
 * Класс для пересчёта поля `confidence` в JSON кейсах.
 * Методы:
 * - mapConfidence(category, signalCount): эвристика для совместимости (base + сигнал-буст).
 * - getBaseForCategory(category): возвращает базовую составляющую (в текущей модели всегда 0).
 * - getCategoryMultiplier(category): множитель для суммарного веса триггеров в зависимости от категории.
 * - recalc(filePath, preserveExisting = false, minFloor = 0.0): пересчитывает один файл и записывает изменения;
 *     формирует `confidence_raw` (аудируемая сумма), `confidence` (нормализованная), `cross_check_audit`, `decision` и `decision_reasons`.
 * - parseArgs(argv): парсит CLI-аргументы (`--file|--dir`, `--dry-run`, `--preserve-existing`, `--min`).
 * - run(): обрабатывает файл или директорию, поддерживает `--dry-run` для проверки без записи.
 * Особенности: интеграция с `crossCheckAdapter` — если в деле есть `cross_check.questions`, их
 * результаты учитываются как `evidence_weight` и записываются в `cross_check_audit`.
 * Экспортируемые сущности: `mapConfidence`, `PROMPT_BASE`, `DEFAULT_CONFIDENCE` для обратной совместимости.
 */

/**
 * Shared trigger scoring: sums trigger weights (after expanding mapped signal_ids into triggers)
 * and adds the fallback weight for unmapped signal_ids. Used by the file pipeline and by the public
 * analyze() so both produce the same confidence. The category multiplier is applied by the caller.
 */
export function computeTriggerWeight(
  triggers: Iterable<string>,
  signalIds: string[],
  signalMapping: Record<string, SignalEntry>,
  cfg: { triggerWeights: Record<string, unknown>; defaultTriggerWeight: number; signalIdWeight: number },
): number {
  const normalizedWeights: Record<string, number> = {};
  for (const k of Object.keys(cfg.triggerWeights)) {
    const num = Number(cfg.triggerWeights[k]);
    if (!Number.isNaN(num)) normalizedWeights[String(k).trim().toLowerCase()] = num;
  }
  const uniqueTriggers = new Set<string>();
  for (const t of triggers) uniqueTriggers.add(t.trim().toLowerCase());
  let unmappedSignalCount = 0;
  for (const sid of signalIds) {
    const entry = signalMapping[sid];
    const mapped: string[] = Array.isArray(entry) ? entry : (entry && Array.isArray(entry.triggers) ? entry.triggers : []);
    if (mapped.length) {
      for (const mt of mapped) {
        const n = normalizeTriggerIdentity(mt);
        if (n) uniqueTriggers.add(n);
      }
    } else {
      unmappedSignalCount++;
    }
  }
  let total = 0;
  for (const trig of uniqueTriggers) total += normalizedWeights[trig] ?? cfg.defaultTriggerWeight;
  return total + unmappedSignalCount * cfg.signalIdWeight;
}

// Module-level cache keyed by resolved path, so analyze() does not re-read the file on every call.
const signalMappingCache = new Map<string, Record<string, SignalEntry>>();

/** Synchronous, cached loader for signal-mapping.json (signal_id -> triggers); missing file yields an empty map. */
export function loadSignalMappingSync(mapPath: string = path.join(CONFIG_DIR, 'signal-mapping.json')): Record<string, SignalEntry> {
  const key = path.resolve(mapPath);
  const cached = signalMappingCache.get(key);
  if (cached) return cached;
  let mapping: Record<string, SignalEntry> = {};
  if (existsSync(mapPath)) {
    const parsed = JSON.parse(readFileSync(mapPath, 'utf8'));
    mapping = (parsed && parsed.signals) ? parsed.signals : {};
  }
  signalMappingCache.set(key, mapping);
  return mapping;
}

export interface RecalcConfidenceOptions {
  /** Path to signal-mapping.json; defaults to config/signal-mapping.json in the repository. */
  signalMappingPath?: string;
}

export class RecalcConfidence {
  static PROMPT_BASE = 0.0;
  static MAP_DEFAULT_BASE = 0.75;
  static DEFAULT_CONFIDENCE = 0.95;
  private readonly signalMappingPath: string;

  constructor(options: RecalcConfidenceOptions = {}) {
    this.signalMappingPath = options.signalMappingPath
      ?? path.join(CONFIG_DIR, 'signal-mapping.json');
  }

  static mapConfidence(category: string, signalCount: number): number {
    // Backwards-compatible wrapper: compute base + small signal-based boost
    const base = RecalcConfidence.getBaseForCategory(category);
    let boost = 0;
    if (signalCount > 1) boost = Math.min(0.05, 0.02 * (signalCount - 1));
    const value = Math.min(1.0, base + boost);
    return Math.round(value * 100) / 100;
  }

  // Get the base confidence for a given category. This is used as the starting point before applying signal-based boosts.
  static getBaseForCategory(category: string): number {
    // Preserve method for backward-compatibility but base risk is always 0.0
    // per 'presumption of innocence' design: categories do NOT give base score.
    return RecalcConfidence.PROMPT_BASE;
  }

  // Get the multiplier for a given category. This affects how strongly triggers influence the final confidence score.
  static getCategoryMultiplier(category: string): number {
    const cat = (category || '').toLowerCase();
    // Categories influence how strongly triggers count (weight multiplier),
    // but do not provide an initial base score.
    if (!cat || !cat.trim()) return 1.0;
    if (cat.includes('access') || cat.includes('unauthorized') || cat.includes('infrastructure')) return 1.5;
    if (cat.includes('espionage') || cat.includes('insider')) return 1.5;
    if (cat.includes('extort') || cat.includes('harass')) return 1.3;
    if (cat.includes('fraud') || cat.includes('financial')) return 1.3;
    if (cat.includes('manipulation') || cat.includes('platform')) return 1.2;
    return 1.0;
  }

  // Note: canonical ordering handled by shared utility `reorderCaseKeys`
  async recalc(filePath: string, preserveExisting = false, minFloor = 0.0): Promise<{ count: number; changes: Change[]; noResults: NoResult[] }> {
    const raw = await fs.readFile(filePath, 'utf8');
    const data: Record<string, unknown> = JSON.parse(raw);
    const changes: Change[] = [];
    const noResults: NoResult[] = [];
    let count = 0;

    // Load config via helper (file + ENV)
    const { loadTriggerConfig } = await import('../core/config');
    const cfg = loadTriggerConfig();

    // Load signal mapping (signal_id -> [triggers] or { id, description, triggers }) if present
    let signalMapping: Record<string, SignalEntry> = {};
    const mapPath = this.signalMappingPath;
    const rawMap = await fs.readFile(mapPath, 'utf8').catch(() => null);
    if (rawMap === null) {
      logWarn('signal mapping not found, signal_ids will count as unmapped', { file: mapPath });
    } else {
      try {
        const parsed = JSON.parse(rawMap);
        signalMapping = (parsed && parsed.signals) ? parsed.signals : {};
      } catch (err) {
        throw new Error(`cannot read signal mapping ${mapPath}: ${err instanceof Error ? err.message : err}`);
      }
    }

    const normalize = normalizeTriggerIdentity;
    const extractor = getSharedExtractor();
    const evaluator = new PolicyEvaluator();
    const crossAdapter = CrossCheckAdapter; // default instance

    const removeAuditEntries = (node: unknown) => {
      if (!node) return;
      if (Array.isArray(node)) {
        for (const it of node) removeAuditEntries(it);
        return;
      }
      if (typeof node === 'object') {
        const obj = node as Record<string, unknown>;
        if (Object.prototype.hasOwnProperty.call(obj, 'cross_check_audit')) delete obj.cross_check_audit;
        for (const k of Object.keys(obj)) removeAuditEntries(obj[k]);
      }
    };

    // Explicit no-results handling: the case has no cross_check.questions, so there is no cross-check
    // evidence. Writes a no_results entry to cross_check_audit (replacing stale audit) and reports it.
    const hasCrossCheckBlock = (e: Entry) => e.cross_check !== undefined || e.cross_check_audit !== undefined;
    const markNoResults = (e: Entry, action: 'kept' | 'recalculated') => {
      e.cross_check_audit = [{ status: 'no_results', reason: NO_RESULTS_REASON, confidence_action: action }];
      noResults.push({ case_id: e.case_id || '<no-id>', action });
    };

    const updateCase = async (e: Entry) => {
      const old = e.confidence;
      const hasNoQuestions = !(e.cross_check && Array.isArray(e.cross_check.questions) && e.cross_check.questions.length > 0);
      if (preserveExisting && (typeof old === 'number')) {
        if (hasNoQuestions && hasCrossCheckBlock(e)) markNoResults(e, 'kept');
        return null;
      }
      const signals: string[] = Array.isArray(e.signal_ids) ? (e.signal_ids as string[]).slice() : generateSignalIds(e.scenarios || []);
      // Scenario triggers (defensive typing); signal_ids are expanded in computeTriggerWeight.
      const scenarioTriggers: string[] = [];
      const scenariosArr = Array.isArray(e.scenarios) ? e.scenarios : [];
      for (const s of scenariosArr) {
        if (!s || typeof s !== 'object') continue;
        const triggersArr: unknown[] = Array.isArray(s.triggers) ? s.triggers : [];
        for (const t of triggersArr) if (typeof t === 'string') scenarioTriggers.push(t);
      }

      const crossCheckQuestions = (e.cross_check && Array.isArray(e.cross_check.questions)) ? e.cross_check.questions.length : 0;

      const rawVal = (typeof e.confidence_raw === 'number') ? e.confidence_raw : (typeof old === 'number') ? old : RecalcConfidence.PROMPT_BASE;

      // Category no longer gives base; it only modifies trigger multipliers
      const base = RecalcConfidence.getBaseForCategory(e.category || '');

      const CROSS_CHECK_WEIGHT = (typeof cfg.crossCheckWeight === 'number') ? cfg.crossCheckWeight : 0.005; // per question

      // Trigger weights (config/trigger-weights.json) plus signal_id expansion and fallback weight
      let totalWeight = computeTriggerWeight(scenarioTriggers, signals, signalMapping, {
        triggerWeights: cfg.triggerWeights || {},
        defaultTriggerWeight: (typeof cfg.defaultTriggerWeight === 'number') ? cfg.defaultTriggerWeight : 0.01,
        signalIdWeight: (typeof cfg.signalIdWeight === 'number') ? cfg.signalIdWeight : 0.01,
      });
      // add contributions from cross_check (fallback for unmapped signal_ids is in computeTriggerWeight)
      totalWeight += crossCheckQuestions * CROSS_CHECK_WEIGHT;
      // run cross-check adapter to compute evidence_weight contributions (adapters configured via config file)
      const requirements = (e.cross_check && Array.isArray(e.cross_check.questions)) ? e.cross_check.questions : [];
      const adaptersCfg = (cfg && (cfg.crossCheckAdapters)) ? cfg.crossCheckAdapters : undefined;
      if (requirements && requirements.length) {
        // Adapter failures per question are recorded in the audit by the adapter itself;
        // an exception here means evaluateCrossChecks is broken and must not be hidden.
        const summary = await (crossAdapter as CrossCheckAdapterClass).evaluateCrossChecks(e, requirements, adaptersCfg);
        if (summary && typeof summary.total_weight === 'number') totalWeight += summary.total_weight;
        // Persisted to disk only when `writeCrossCheckAudit` is not disabled (see strip step below).
        (e as Entry).cross_check_audit = summary.auditEntries || [];
      } else if (hasCrossCheckBlock(e)) {
        markNoResults(e, 'recalculated');
      }
      // Apply category multiplier only to trigger-derived weight
      const catMultiplier = RecalcConfidence.getCategoryMultiplier(e.category || '');
      totalWeight = totalWeight * catMultiplier;

      // Determine final raw confidence as the honest sum of real signals (no category base)
      // Remove artificial global cap so raw reflects true summed evidence
      const computedRaw = totalWeight;

      // Round raw confidence to 2 decimals (honest aggregation)
      const computedRawRounded = Math.round(computedRaw * 100) / 100;

      // Normalize raw to [0,1] using diminishing-returns function:
      // normalized = 1 - exp(-alpha * raw)  (alpha default 1.0)
      const alpha = (typeof cfg.normAlpha === 'number') ? cfg.normAlpha : 1.0;
      const normalized = 1 - Math.exp(-alpha * computedRaw);
      let newVal = Math.round(normalized * 100) / 100;
      if (newVal < minFloor) newVal = minFloor;
      const oldDecision = e.decision;
      // Store computed raw evidence as the auditable `confidence_raw` (honest sum)
      e.confidence_raw = computedRawRounded;
      e.confidence = newVal;
      // evaluate decision based on policy and cross-check history
      let newDecision: Decision | undefined = oldDecision;
      let decisionReasons: string[] = [];
      // Provenance is re-derived from scenario text (the case stores trigger strings only).
      // Scenarios without text (e.g. pointer_only real cases) contribute no provenance.
      const provenance: TriggerProvenance[] = [];
      for (const s of scenariosArr as Array<{ text?: unknown } | null | undefined>) {
        if (!s || typeof s !== 'object' || typeof s.text !== 'string') continue;
        for (const ev of extractor.extractDetailed(s.text).evidence) {
          provenance.push({ trigger: ev.trigger, via: ev.via });
        }
      }
      const decisionRes = evaluator.evaluate(e, provenance);
      if (decisionRes && decisionRes.decision) {
        newDecision = decisionRes.decision;
        decisionReasons = decisionRes.reasons || [];
      }
      e.decision = newDecision;
      e.decision_reasons = decisionReasons;

      if (old !== newVal || oldDecision !== newDecision) {
        changes.push([e.case_id || '<no-id>', { confidence_old: old, decision_old: oldDecision }, { confidence_new: newVal, decision_new: newDecision }]);
        count += 1;
        return true;
      }
      return null;
    };

    // legacy handling
    const logs = data.legal_intent_logs;
    if (logs && typeof logs === 'object') {
      const tables = logs as Record<string, Entry[] | undefined>;
      for (const table of Object.keys(tables)) {
        const entries = tables[table] || [];
        for (const e of entries) await updateCase(e);
      }
      if (cfg.writeCrossCheckAudit !== false) {
        await fs.writeFile(filePath, JSON.stringify(data, null, 2), 'utf8');
      } else {
        // strip audit entries before persisting
        removeAuditEntries(data);
        await fs.writeFile(filePath, JSON.stringify(data, null, 2), 'utf8');
      }
      return { count, changes, noResults };
    }

    const topKeys = Object.keys(data);
    const categoryKeys = topKeys.filter(k => ['MANIPULATION', 'FRAUD', 'ACCESS'].includes(k));
    if (categoryKeys.length > 0) {
      for (const ck of categoryKeys) {
        const arr = (data[ck] || []) as Entry[];
        for (const e of arr) await updateCase(e);
        // reorder entries in-place to canonical ordering
        data[ck] = arr.map((it) => reorderCaseKeys(it));
      }
    } else if (data.case_id) {
      await updateCase(data as Entry);
      const ordered = reorderCaseKeys(data as Entry);
      for (const k of Object.keys(data)) delete data[k];
      Object.assign(data, ordered);
    } else {
      for (const k of Object.keys(data)) {
        const v = data[k];
        if (Array.isArray(v)) {
          for (const item of v as unknown[]) {
            if (item && typeof item === 'object' && (item as Entry).case_id) await updateCase(item as Entry);
          }
        } else if (v && typeof v === 'object' && (v as Entry).case_id) {
          await updateCase(v as Entry);
        }
      }
    }

    if (cfg.writeCrossCheckAudit !== false) {
      await fs.writeFile(filePath, JSON.stringify(data, null, 2), 'utf8');
    } else {
      removeAuditEntries(data);
      await fs.writeFile(filePath, JSON.stringify(data, null, 2), 'utf8');
    }
    return { count, changes, noResults };
  }

  // parse command-line args and run recalc on a file or directory
  parseArgs(argv: string[]) {
    const defaultDir = process.env.CASES_DIR || 'synthetic_cases';
    const result: { file: string; dryRun: boolean; preserve: boolean } = { file: defaultDir, dryRun: false, preserve: false };
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i];
      if (a === '--file' || a === '-f' || a === '--dir' || a === '-d') { result.file = argv[++i]; continue; }
      if (a === '--dry-run') { result.dryRun = true; continue; }
      if (a === '--preserve-existing') { result.preserve = true; continue; }
    }
    return result;
  }

  // run the recalc process on a file or directory, with optional dry-run and preserve flags
  async run() {
    const args = this.parseArgs(process.argv.slice(2));
    let filePath = args.file;
    // minFloor default may be configured via ENV `MIN_FLOOR`, otherwise default 0.5
    const envMin = process.env.MIN_FLOOR ? Number(process.env.MIN_FLOOR) : undefined;
    const minFloor = typeof (process.argv.find((a) => a === '--min')) !== 'undefined'
      ? Number(((): string | undefined => {
          const idx = process.argv.indexOf('--min');
          return idx >= 0 ? process.argv[idx + 1] : undefined;
        })())
      : (typeof envMin === 'number' && !Number.isNaN(envMin) ? envMin : 0.0);
    if (!path.isAbsolute(filePath)) {
      filePath = path.resolve(REPO_ROOT, filePath);
    }

    const stats = await fs.stat(filePath).catch(() => null);
    if (!stats) throw new Error(`Path not found: ${filePath}`);
    assertRealWriteAllowed(filePath, process.argv.slice(2));

    let totalCount = 0;
    const totalChanges: Change[] = [];
    const totalNoResults: NoResult[] = [];
    const failedFiles: string[] = [];

    const processSingleFile = async (p: string) => {
      try {
        if (!args.dryRun) return await this.recalc(p, args.preserve, minFloor);
        const tmpPath = p + '.tmp.recalc.json';
        await fs.writeFile(tmpPath, await fs.readFile(p, 'utf8'), 'utf8');
        try {
          return await this.recalc(tmpPath, args.preserve, minFloor);
        } finally {
          // Cleanup only; a leftover temp file must not mask the real result.
          await fs.unlink(tmpPath).catch(() => {});
        }
      } catch (err) {
        logError('recalc failed', { file: p, error: err });
        failedFiles.push(p);
        return { count: 0, changes: [] as Change[], noResults: [] as NoResult[] };
      }
    };

    if (stats.isDirectory()) {
      async function walk(dir: string, self: RecalcConfidence) {
        const entries = await fs.readdir(dir, { withFileTypes: true });
        for (const ent of entries) {
          const full = path.join(dir, ent.name);
          if (ent.isDirectory()) await walk(full, self);
          else if (ent.isFile() && ent.name.endsWith('.json')) {
            const { count, changes, noResults } = await processSingleFile(full);
            totalCount += count;
            totalChanges.push(...changes);
            totalNoResults.push(...noResults);
            if (changes.length) console.log(`Updated ${full}: ${changes.length} changes`);
          }
        }
      }
      await walk(filePath, this);
    } else if (stats.isFile()) {
      const { count, changes, noResults } = await processSingleFile(filePath);
      totalCount += count;
      totalChanges.push(...changes);
      totalNoResults.push(...noResults);
    }

    console.log(`Total updated entries: ${totalCount}`);
    const keptCount = totalNoResults.filter((r) => r.action === 'kept').length;
    console.log(`No-results cross-check entries: ${totalNoResults.length} (kept: ${keptCount}, recalculated: ${totalNoResults.length - keptCount})`);
    if (totalNoResults.length) {
      console.log(`No-results reason: ${NO_RESULTS_REASON}`);
      for (const r of totalNoResults.slice(0, 20)) console.log(`  ${r.case_id}: ${r.action}`);
    }
    if (totalChanges.length) {
      console.log("Examples (case_id, old, new):");
      for (const it of totalChanges.slice(0, 20)) console.log(it);
    }
    if (args.dryRun) console.log("Dry-run: files not modified.");
    if (failedFiles.length > 0) throw new Error(`${failedFiles.length} file(s) failed: ${failedFiles.join(', ')}`);
  }
}

// Backwards-compatible exports for tests and scripts that expected functions
export const mapConfidence = RecalcConfidence.mapConfidence;
export const PROMPT_BASE = RecalcConfidence.PROMPT_BASE;
export const DEFAULT_CONFIDENCE = RecalcConfidence.DEFAULT_CONFIDENCE;

if (require.main === module) {
  const runner = new RecalcConfidence();
  runCli(() => runner.run());
}
