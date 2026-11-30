import fs from 'fs';
import path from 'path';
import Ajv from 'ajv';
import { CONFIG_DIR, REPO_ROOT, SCHEMAS_DIR } from '../lib/paths';
import { fuzzyKey } from '../core/fuzzy-normalize';

const SEMANTIC_CONCEPTS_PATH = path.join(CONFIG_DIR, 'semantic-concepts.json');
const TRIGGER_WEIGHTS_PATH = path.join(CONFIG_DIR, 'trigger-weights.json');
const SCHEMA_PATH = path.join(SCHEMAS_DIR, 'semantic-concepts-schema.json');

interface ConceptEntry {
  id: string;
  trigger: string;
  markers: string[];
}

// Canonical triggers are the keys of triggerWeights; "===" keys are visual separators.
export function loadCanonicalTriggers(file: string = TRIGGER_WEIGHTS_PATH): Set<string> {
  const json = JSON.parse(fs.readFileSync(file, 'utf8')) as { triggerWeights: Record<string, unknown> };
  return new Set(Object.keys(json.triggerWeights).filter((k) => !k.startsWith('===')));
}

// Returns a list of human-readable errors; an empty list means the document is valid.
export function validateSemanticConcepts(data: unknown, triggers: ReadonlySet<string>): string[] {
  const schema = JSON.parse(fs.readFileSync(SCHEMA_PATH, 'utf8'));
  const validate = new Ajv({ allErrors: true, strict: false }).compile(schema);
  if (!validate(data)) {
    return (validate.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message}`);
  }

  const errors: string[] = [];
  const concepts = (data as { concepts: ConceptEntry[] }).concepts;
  const seenIds = new Set<string>();

  for (const concept of concepts) {
    if (seenIds.has(concept.id)) {
      errors.push(`duplicate concept id "${concept.id}"`);
    }
    seenIds.add(concept.id);

    if (!triggers.has(concept.trigger)) {
      errors.push(`concept "${concept.id}" has unknown trigger "${concept.trigger}" (not in config/trigger-weights.json)`);
    }

    // Markers are stored readable; fuzzyKey is used only to detect markers that would match identically.
    const markerByKey = new Map<string, string>();
    for (const marker of concept.markers) {
      const key = fuzzyKey(marker);
      const prior = markerByKey.get(key);
      if (prior !== undefined) {
        errors.push(`concept "${concept.id}" markers "${prior}" and "${marker}" collapse to the same fuzzyKey "${key}"`);
      } else {
        markerByKey.set(key, marker);
      }
    }
  }

  return errors;
}

if (require.main === module) {
  const data: unknown = JSON.parse(fs.readFileSync(SEMANTIC_CONCEPTS_PATH, 'utf8'));
  const errors = validateSemanticConcepts(data, loadCanonicalTriggers());
  if (errors.length > 0) {
    console.error(`semantic-concepts validation failed (${path.relative(REPO_ROOT, SEMANTIC_CONCEPTS_PATH)}):`);
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  console.log(`semantic-concepts OK: ${(data as { concepts: unknown[] }).concepts.length} concepts`);
}
