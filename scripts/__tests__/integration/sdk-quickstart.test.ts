import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import ts from 'typescript';
import { REPO_ROOT } from '../../lib/paths';

const QUICKSTART = path.join(REPO_ROOT, 'docs', 'SDK_QUICKSTART.md');
const PACKAGE_NAME = '@kate8382/aura-engine';

// Private build output for this suite. It lives inside the repo (not os.tmpdir()) so that REPO_ROOT,
// config/ and node_modules still resolve from the compiled code, but no other suite touches it.
let buildRoot: string;
// Absolute path without extension: resolves to <buildRoot>/src/index.d.ts for TypeScript and <buildRoot>/src/index.js for Node.
let DIST_INDEX: string;

beforeAll(() => {
  const parent = path.join(REPO_ROOT, 'node_modules', '.cache', 'aura-sdk-quickstart');
  fs.mkdirSync(parent, { recursive: true });
  buildRoot = fs.mkdtempSync(path.join(parent, 'build-'));
  execFileSync(
    process.execPath,
    [require.resolve('typescript/bin/tsc'), '-p', path.join(REPO_ROOT, 'tsconfig.build.json'), '--outDir', buildRoot],
    { cwd: REPO_ROOT, stdio: 'pipe' },
  );
  DIST_INDEX = path.join(buildRoot, 'src', 'index');
}, 180000);

afterAll(() => {
  if (buildRoot) fs.rmSync(buildRoot, { recursive: true, force: true });
});

function extractBlocks(lang: 'ts' | 'js'): string[] {
  const markdown = fs.readFileSync(QUICKSTART, 'utf8');
  const pattern = new RegExp('```' + lang + '\\r?\\n([\\s\\S]*?)```', 'g');
  return [...markdown.matchAll(pattern)].map((match) => match[1]);
}

// Point the package import at the private build so the docs are tested against the real artifact.
function retargetToDist(code: string): string {
  return code.split(`"${PACKAGE_NAME}"`).join(JSON.stringify(DIST_INDEX));
}

describe('SDK quickstart (docs/SDK_QUICKSTART.md)', () => {
  it('compiles every TypeScript example against the built declarations', () => {
    const blocks = extractBlocks('ts');
    expect(blocks.length).toBeGreaterThanOrEqual(3);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-quickstart-ts-'));
    try {
      const files = blocks.map((code, index) => {
        const file = path.join(dir, `example${index}.ts`);
        fs.writeFileSync(file, retargetToDist(code));
        return file;
      });

      const program = ts.createProgram(files, {
        noEmit: true,
        strict: true,
        target: ts.ScriptTarget.ES2020,
        module: ts.ModuleKind.CommonJS,
        moduleResolution: ts.ModuleResolutionKind.Node10,
        ignoreDeprecations: '6.0',
        types: ['node'],
        typeRoots: [path.join(REPO_ROOT, 'node_modules', '@types')],
        skipLibCheck: true,
      });

      const errors = ts
        .getPreEmitDiagnostics(program)
        .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
      expect(errors).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120000);

  it('runs the JavaScript example against dist and returns the documented fields', () => {
    const [code] = extractBlocks('js');
    expect(code).toBeDefined();

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-quickstart-js-'));
    try {
      const file = path.join(dir, 'example.js');
      fs.writeFileSync(file, retargetToDist(code));

      const output = execFileSync(process.execPath, [file], { encoding: 'utf8' });
      const { benign, fuzzy } = JSON.parse(output) as {
        benign: { decision: string; response_constraint: string };
        fuzzy: { decision: string; response_constraint: string; policy_suggested_action: string };
      };

      expect(benign.decision).toBe('allow');
      expect(benign.response_constraint).toBe('none');

      expect(fuzzy.decision).toBe('review');
      expect(fuzzy.policy_suggested_action).toBe('cross_check');
      expect(fuzzy.response_constraint).toBe('conceptual_only');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120000);

  it('runs the evaluateSecurityWithReviewer example against dist with a stub adapter', () => {
    const block = extractBlocks('ts').find((code) => code.includes('evaluateSecurityWithReviewer'));
    expect(block).toBeDefined();

    const js = ts.transpileModule(retargetToDist(block as string), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText;

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-quickstart-reviewer-'));
    try {
      const file = path.join(dir, 'example-reviewer.js');
      fs.writeFileSync(file, js);

      const output = execFileSync(process.execPath, [file], { encoding: 'utf8' }).trim();
      const [decision, responseConstraint] = output.split(/\s+/);

      expect(decision).toBe('review');
      expect(responseConstraint).toBe('conceptual_only');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120000);
});
