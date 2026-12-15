const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '..', '..');

// Build dist/ once before any test worker starts. Suites that read dist/ must not rebuild it,
// because `npm run build` deletes dist/ and parallel suites would race on it.
module.exports = async function globalSetup() {
  execSync('npm run build', { cwd: repoRoot, stdio: 'inherit' });
  const entry = path.join(repoRoot, 'dist', 'src', 'index.js');
  if (!fs.existsSync(entry)) {
    throw new Error(`Build finished but ${entry} is missing`);
  }
};
