import fs from 'fs/promises';
import path from 'path';
import { REAL_CASES_DIR, SYNTHETIC_CASES_DIR } from '../lib/paths';
import { walkJsonFilesAsync } from '../lib/bulk-io';
import { getSharedExtractor } from '../generators/extract-triggers';
import { fuzzyKey, unicodeTokenize } from './fuzzy-normalize';
import { loadTriggerConfig } from './config';
import { logWarn } from './logger';

/**
 * Incident-to-case matcher (Epic 3.0, #239).
 *
 * Read-only and deterministic. Candidates come only from `real_cases/` and `synthetic_cases/`;
 * `benign_cases/` and `direct_cases/` are never read. Triggers are detected in the incident with the
 * same canonical extractor that produced the case triggers. A candidate's score is the weight of the
 * detected triggers it shares divided by the total weight of its own triggers.
 */

export type CandidateSource = 'real_cases' | 'synthetic_cases';

export interface IncidentCandidate {
  caseId: string;
  source: CandidateSource;
  relativePath: string;
  domain: string | null;
  score: number;
  matchedTriggers: string[];
}

export interface MatchOptions {
  /** Trigger weights to use. Defaults to `config/trigger-weights.json`. */
  triggerWeights?: Record<string, number>;
  /** Directories to scan. Defaults to the two allowed case roots. */
  roots?: { source: CandidateSource; dir: string }[];
}

const DEFAULT_ROOTS: { source: CandidateSource; dir: string }[] = [
  { source: 'real_cases', dir: REAL_CASES_DIR },
  { source: 'synthetic_cases', dir: SYNTHETIC_CASES_DIR },
];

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

const MIN_TOKEN_LENGTH = 3;
const TRIGGER_WEIGHT_SHARE = 0.5;

/** Fuzzy-normalized token set used for the text-overlap component. */
function tokenSet(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of unicodeTokenize(text.normalize('NFKC'))) {
    const key = fuzzyKey(raw);
    if (key.length >= MIN_TOKEN_LENGTH) out.add(key);
  }
  return out;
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
  tokens: Set<string>;
}

async function readCandidate(file: string): Promise<CandidateInfo | null> {
  let parsed: any;
  try {
    parsed = JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (err) {
    logWarn('incident matcher skipped unreadable case file', { file, error: err instanceof Error ? err.message : String(err) });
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
    tokens: tokenSet(texts.join('\n')),
  };
}

/**
 * Ranks stored cases by how well their triggers are present in `incidentText`.
 * Returns only candidates with a score above zero, ordered by score (desc), then case id, then path.
 */
export async function matchIncidentToCases(incidentText: string, options: MatchOptions = {}): Promise<IncidentCandidate[]> {
  const weights = numericWeights(options.triggerWeights ?? loadTriggerConfig().triggerWeights);
  const roots = options.roots ?? DEFAULT_ROOTS;
  const detected = new Set(getSharedExtractor().extract(incidentText));
  const incidentTokens = tokenSet(incidentText);

  const candidates: IncidentCandidate[] = [];
  for (const { source, dir } of roots) {
    for (const file of await walkJsonFilesAsync(dir)) {
      const info = await readCandidate(file);
      if (!info) continue;
      const known = info.triggers.filter((t) => weights.has(t));
      const total = known.reduce((sum, t) => sum + (weights.get(t) ?? 0), 0);
      const matched = known.filter((t) => detected.has(t)).sort();
      const matchedWeight = matched.reduce((sum, t) => sum + (weights.get(t) ?? 0), 0);
      const triggerScore = total > 0 ? matchedWeight / total : 0;
      const overlap = jaccard(incidentTokens, info.tokens);
      const score = Number((TRIGGER_WEIGHT_SHARE * triggerScore + (1 - TRIGGER_WEIGHT_SHARE) * overlap).toFixed(6));
      if (score <= 0) continue;
      candidates.push({
        caseId: info.caseId,
        source,
        relativePath: path.relative(path.dirname(dir), file).split(path.sep).join('/'),
        domain: info.domain,
        score,
        matchedTriggers: matched,
      });
    }
  }

  // Codepoint comparison keeps the order independent of the host locale.
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return candidates.sort((a, b) => b.score - a.score || cmp(a.caseId, b.caseId) || cmp(a.relativePath, b.relativePath));
}
