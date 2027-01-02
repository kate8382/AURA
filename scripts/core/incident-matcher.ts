import fs from 'fs/promises';
import path from 'path';
import { REPO_ROOT, REAL_CASES_DIR, SYNTHETIC_CASES_DIR } from '../lib/paths';
import { walkJsonFilesAsync } from '../lib/bulk-io';
import { getSharedExtractor } from '../generators/extract-triggers';
import { fuzzyKey, unicodeTokenize } from './fuzzy-normalize';
import { loadTriggerConfig } from './config';
import { logError, logWarn } from './logger';

/**
 * Incident-to-case matcher (Epic 3.0, #239).
 *
 * Read-only and deterministic. Candidates come only from `real_cases/` and `synthetic_cases/`.
 * Roots under `benign_cases/` or `direct_cases/` are rejected even when passed explicitly.
 * Triggers are detected in the incident with the canonical extractor that produced the case triggers.
 * Score = 0.5 * triggerScore + 0.5 * overlap, where triggerScore is smoothed by the mean trigger weight
 * and overlap is the mean of incident containment and Jaccard similarity of fuzzy token sets.
 * Parsed case data is cached in memory by file path and (mtime, size); see `clearIncidentMatcherCache`.
 */

export type CandidateSource = 'real_cases' | 'synthetic_cases';

export interface IncidentCandidate {
  caseId: string;
  source: CandidateSource;
  relativePath: string;
  /** Case domain (fraud, manipulation, access), used to separate cases by category. */
  domain: string | null;
  score: number;
  matchedTriggers: string[];
  /** Top-level `signal_ids` of the case: unique, trimmed, codepoint-sorted. Empty when absent. */
  signalIds: string[];
}

export interface MissingCandidateSignals {
  caseId: string;
  source: CandidateSource;
  relativePath: string;
  /** Case `signal_ids` that the incident does not carry, codepoint-sorted. Empty on a full match. */
  missingSignalIds: string[];
}

export interface MatchOptions {
  /** Trigger weights to use. Defaults to `config/trigger-weights.json`. */
  triggerWeights?: Record<string, number>;
  /** Directories to scan. Defaults to the two allowed case roots. */
  roots?: { source: CandidateSource; dir: string }[];
  /** Reuse parsed case data across calls (default true). Set to false to bypass the cache. */
  useCache?: boolean;
}

const DEFAULT_ROOTS: { source: CandidateSource; dir: string }[] = [
  { source: 'real_cases', dir: REAL_CASES_DIR },
  { source: 'synthetic_cases', dir: SYNTHETIC_CASES_DIR },
];

const FORBIDDEN_ROOTS = [path.join(REPO_ROOT, 'benign_cases'), path.join(REPO_ROOT, 'direct_cases')];

function assertAllowedRoot(dir: string): void {
  const abs = path.resolve(dir);
  for (const forbidden of FORBIDDEN_ROOTS) {
    const rel = path.relative(forbidden, abs);
    if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
      throw new Error(`incident matcher must not read ${forbidden}`);
    }
  }
}

function numericWeights(raw: Record<string, unknown>): Map<string, number> {
  const out = new Map<string, number>();
  for (const [key, value] of Object.entries(raw)) {
    // Section headers in the config carry string values, so only numeric entries are triggers.
    if (typeof value === 'number' && Number.isFinite(value) && key.trim().length > 0) {
      out.set(key, value);
    }
  }
  return out;
}

// Codepoint comparison keeps the order independent of the host locale. Plain `<` compares UTF-16
// code units, which orders characters outside the BMP differently from their codepoints.
function cmp(a: string, b: string): number {
  const x = [...a];
  const y = [...b];
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i++) {
    const d = x[i].codePointAt(0)! - y[i].codePointAt(0)!;
    if (d !== 0) return d;
  }
  return x.length - y.length;
}

/** Trimmed, non-empty, unique string ids in codepoint order. Non-string entries are ignored. */
function normalizeSignalIds(values: readonly unknown[]): string[] {
  const out = new Set<string>();
  for (const v of values) {
    if (typeof v !== 'string') continue;
    const id = v.trim();
    if (id.length > 0) out.add(id);
  }
  return [...out].sort(cmp);
}

const MIN_TOKEN_LENGTH = 3;
// Common function words that would inflate overlap for any pair of texts.
const STOP_WORDS = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were', 'has', 'have', 'not', 'but', 'you', 'your', 'our', 'все', 'это', 'для', 'что', 'как', 'при', 'или', 'так']);
const TRIGGER_WEIGHT_SHARE = 0.5;

/** Fuzzy-normalized token set used for the text-overlap component. */
function tokenSet(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of unicodeTokenize(text.normalize('NFKC'))) {
    const key = fuzzyKey(raw);
    if (key.length >= MIN_TOKEN_LENGTH && !STOP_WORDS.has(key)) out.add(key);
  }
  return out;
}

/** Share of incident tokens that also occur in the case. Long cases do not penalize short incidents. */
function containment(incident: Set<string>, caseTokens: Set<string>): number {
  if (incident.size === 0) return 0;
  let inter = 0;
  for (const t of incident) if (caseTokens.has(t)) inter++;
  return inter / incident.size;
}

/** Jaccard similarity of two token sets; 0 when either side is empty. */
function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}

interface CandidateInfo {
  caseId: string;
  domain: string | null;
  triggers: string[];
  signalIds: string[];
  tokens: Set<string>;
}

interface CacheEntry {
  mtimeMs: number;
  size: number;
  info: CandidateInfo | null;
}

const caseCache = new Map<string, CacheEntry>();

/** Drops all cached case data. Call after case files change in the same process. */
export function clearIncidentMatcherCache(): void {
  caseCache.clear();
}

async function parseCase(file: string): Promise<CandidateInfo | null> {
  let parsed: any;
  try {
    parsed = JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (err) {
    // Same outcome as the case validator: the file is reported as an error and skipped.
    logError('incident matcher skipped invalid case file', { file, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
  const triggers = new Set<string>();
  const texts: string[] = [];
  for (const scenario of Array.isArray(parsed?.scenarios) ? parsed.scenarios : []) {
    if (typeof scenario?.text === 'string') texts.push(scenario.text);
    for (const t of Array.isArray(scenario?.triggers) ? scenario.triggers : []) {
      if (typeof t === 'string') triggers.add(t);
    }
  }
  return {
    caseId: typeof parsed?.case_id === 'string' ? parsed.case_id : path.basename(file, '.json'),
    domain: typeof parsed?.domain === 'string' ? parsed.domain : null,
    triggers: [...triggers],
    signalIds: normalizeSignalIds(Array.isArray(parsed?.signal_ids) ? parsed.signal_ids : []),
    tokens: tokenSet(texts.join('\n')),
  };
}

async function readCandidate(file: string, useCache: boolean): Promise<CandidateInfo | null> {
  if (!useCache) return parseCase(file);
  let stat: import('fs').Stats;
  try {
    stat = await fs.stat(file);
  } catch (err) {
    // The file was listed but removed before it could be read; skip it instead of failing the run.
    logWarn('incident matcher skipped case file that disappeared', { file, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
  const cached = caseCache.get(file);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.info;
  const info = await parseCase(file);
  caseCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, info });
  return info;
}

/**
 * Ranks stored cases by how well their triggers are present in `incidentText`.
 * Returns only candidates with a score above zero, ordered by score (desc), then case id, then path.
 */
export async function matchIncidentToCases(incidentText: string, options: MatchOptions = {}): Promise<IncidentCandidate[]> {
  const weights = numericWeights(options.triggerWeights ?? loadTriggerConfig().triggerWeights);
  const roots = options.roots ?? DEFAULT_ROOTS;
  const useCache = options.useCache ?? true;
  for (const root of roots) assertAllowedRoot(root.dir);

  // Smoothing term: the mean weight of all known triggers. A case with one trigger is not
  // scored as a full match just because its trigger set is small.
  const meanWeight = weights.size > 0 ? [...weights.values()].reduce((s, w) => s + w, 0) / weights.size : 0;
  const detected = new Set(getSharedExtractor().extract(incidentText));
  const incidentTokens = tokenSet(incidentText);

  const candidates: IncidentCandidate[] = [];
  for (const { source, dir } of roots) {
    for (const file of await walkJsonFilesAsync(dir)) {
      const info = await readCandidate(file, useCache);
      if (!info) continue;
      const known = info.triggers.filter((t) => weights.has(t));
      const total = known.reduce((sum, t) => sum + (weights.get(t) ?? 0), 0);
      const matched = known.filter((t) => detected.has(t)).sort();
      const matchedWeight = matched.reduce((sum, t) => sum + (weights.get(t) ?? 0), 0);
      const triggerScore = total + meanWeight > 0 ? matchedWeight / (total + meanWeight) : 0;
      // Containment keeps long cases from penalizing short incidents; Jaccard keeps very short cases honest.
      const overlap = 0.5 * containment(incidentTokens, info.tokens) + 0.5 * jaccard(incidentTokens, info.tokens);
      const score = Number((TRIGGER_WEIGHT_SHARE * triggerScore + (1 - TRIGGER_WEIGHT_SHARE) * overlap).toFixed(6));
      if (score <= 0) continue;
      candidates.push({
        caseId: info.caseId,
        source,
        relativePath: path.relative(path.dirname(dir), file).split(path.sep).join('/'),
        domain: info.domain,
        score,
        matchedTriggers: matched,
        // Copy, so callers cannot change the cached case data.
        signalIds: [...info.signalIds],
      });
    }
  }

  return candidates.sort((a, b) => b.score - a.score || cmp(a.caseId, b.caseId) || cmp(a.relativePath, b.relativePath));
}

/**
 * For each candidate, lists its `signal_ids` that are absent from `incidentSignalIds`.
 * Pure and read-only: the output has the same length and order as `candidates`, and neither input is mutated.
 * A candidate whose signals are all present gets `missingSignalIds: []`.
 */
export function listMissingCandidateSignals(
  candidates: readonly IncidentCandidate[],
  incidentSignalIds: readonly string[],
): MissingCandidateSignals[] {
  const incident = new Set(normalizeSignalIds(incidentSignalIds));
  return candidates.map((c) => ({
    caseId: c.caseId,
    source: c.source,
    relativePath: c.relativePath,
    missingSignalIds: normalizeSignalIds(c.signalIds).filter((id) => !incident.has(id)),
  }));
}
