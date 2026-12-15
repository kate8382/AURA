const { execSync } = require('child_process');
const path = require('path');

// Build dist/ once before any test worker starts. Suites that read dist/ must not rebuild it,
// because `npm run build` deletes dist/ and parallel suites would race on it.
module.exports = async function globalSetup() {
  execSync('npm run build', { cwd: path.resolve(__dirname, '..', '..'), stdio: 'ignore' });
};
