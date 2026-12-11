import fs from 'fs';
import path from 'path';

// Walk up from this file to the nearest package.json. A fixed depth breaks once the
// compiled output lives in dist/scripts/lib (one level deeper than the sources in scripts/lib).
function findRepoRoot(start: string): string {
  let dir = start;
  for (;;) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error(`package.json not found above ${start}`);
    dir = parent;
  }
}

export const REPO_ROOT = findRepoRoot(__dirname);

export const CONFIG_DIR = path.join(REPO_ROOT, 'config');
export const SCHEMAS_DIR = path.join(REPO_ROOT, 'schemas');
export const SYNTHETIC_CASES_DIR = path.join(REPO_ROOT, 'synthetic_cases');
export const REAL_CASES_DIR = path.join(REPO_ROOT, 'real_cases');
