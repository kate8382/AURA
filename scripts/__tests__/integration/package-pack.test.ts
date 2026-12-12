import { execSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { REPO_ROOT } from '../../lib/paths';

const REQUIRED_ENTRIES = [
  'dist/src/index.js',
  'dist/src/index.d.ts',
  'config/decision-vocabulary.json',
  'schemas/',
  'README.md',
  'LICENSE',
  'DATA_LICENSE',
];

const FORBIDDEN_ENTRY = /__tests__|\.test\.(js|d\.ts|ts)$|^real_cases\/|^synthetic_cases\/|^benign_cases\/|^scripts\//;

type PackEntry = { filename: string; files: Array<{ path: string }> };

function buildDist(): void {
  execSync('npm run build', { cwd: REPO_ROOT, stdio: 'ignore' });
}

function packDryRunPaths(): string[] {
  const out = execSync('npm pack --dry-run --json --ignore-scripts', {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const [entry] = JSON.parse(out) as PackEntry[];
  return entry.files.map((f) => f.path);
}

// Build once before any test so dist/ is never rebuilt while another test reads it.
beforeAll(() => {
  buildDist();
});

describe('npm package contents', () => {
  let paths: string[];

  beforeAll(() => {
    paths = packDryRunPaths();
  });

  it('includes the compiled entry point, config, schemas, and license files', () => {
    for (const required of REQUIRED_ENTRIES) {
      expect(paths.some((p) => p === required || p.startsWith(required))).toBe(true);
    }
  });

  it('excludes tests, datasets, and repository-only sources', () => {
    const leaked = paths.filter((p) => FORBIDDEN_ENTRY.test(p));
    expect(leaked).toEqual([]);
  });
});

describe('installed tarball', () => {
  it(
    'resolves config and schemas from the installed package and evaluates a message',
    () => {
      const work = fs.mkdtempSync(path.join(os.tmpdir(), 'aura-pack-'));
      try {
        const packDir = path.join(work, 'pack');
        const consumer = path.join(work, 'consumer');
        fs.mkdirSync(packDir);
        fs.mkdirSync(consumer);
        fs.writeFileSync(
          path.join(consumer, 'package.json'),
          JSON.stringify({ name: 'consumer', version: '1.0.0', private: true }),
        );

        const packOut = execSync(`npm pack --json --ignore-scripts --pack-destination "${packDir}"`, {
          cwd: REPO_ROOT,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        });
        const [{ filename }] = JSON.parse(packOut) as PackEntry[];
        const tarball = path.join(packDir, filename);

        try {
          execSync(`npm install --no-save --ignore-scripts --no-audit --no-fund "${tarball}"`, {
            cwd: consumer,
            stdio: 'ignore',
            timeout: 280000,
          });
        } catch (error) {
          // Dependencies (openpgp) are fetched from the registry; without network the smoke test cannot run.
          console.warn(`SKIPPED installed-tarball smoke test: npm install failed (${(error as Error).message})`);
          return;
        }

        const script = [
          "const path = require('path');",
          "const pkg = require('@kate8382/aura-engine');",
          "const pkgDir = path.resolve(path.dirname(require.resolve('@kate8382/aura-engine')), '..', '..');",
          "(async () => {",
          "  const result = await pkg.evaluateSecurity('payload б.о.м.б.а');",
          "  console.log(JSON.stringify({ pkgDir, result }));",
          "})();",
        ].join('\n');
        fs.writeFileSync(path.join(consumer, 'check.js'), script, 'utf8');
        const raw = execSync('node check.js', {
          cwd: consumer,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: 60000,
        });
        const { pkgDir, result } = JSON.parse(raw.trim()) as {
          pkgDir: string;
          result: { decision: string; policy_suggested_action: string; response_constraint: string };
        };

        expect(fs.existsSync(path.join(pkgDir, 'config', 'decision-vocabulary.json'))).toBe(true);
        expect(fs.existsSync(path.join(pkgDir, 'schemas'))).toBe(true);
        expect(pkgDir.startsWith(consumer)).toBe(true);
        expect(result).toMatchObject({
          decision: 'review',
          policy_suggested_action: 'cross_check',
          response_constraint: 'conceptual_only',
        });
      } finally {
        fs.rmSync(work, { recursive: true, force: true });
      }
    },
    300000,
  );
});
