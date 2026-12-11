const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { measure } = require('./coverage-report.cjs');

const root = path.resolve(__dirname, '..');
const coverageDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'bountybai-coverage-'));

function runSuite(file, env = {}) {
  const result = spawnSync(process.execPath, [path.join(__dirname, file)], {
    cwd: root,
    env: { ...process.env, BOUNTYBAI_COVERAGE_DIR: coverageDirectory, ...env },
    stdio: 'inherit',
    windowsHide: true,
    timeout: 180000
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${file} failed with ${result.signal || `exit code ${result.status}`}.`);
}

runSuite('workplace-race.cjs');
runSuite('backend.cjs');
runSuite('browser.cjs');
runSuite('mysql-adapter.cjs', { NODE_V8_COVERAGE: coverageDirectory });

const coverage = measure([coverageDirectory]);
fs.writeFileSync(path.join(coverageDirectory, 'line-report.json'), JSON.stringify(coverage, null, 2));
console.table(coverage.files.map(file => ({
  File: file.file,
  Lines: `${file.covered}/${file.total}`,
  Coverage: `${(100 * file.covered / file.total).toFixed(2)}%`
})));
console.log(`Overall JavaScript line coverage ${coverage.percent}% (${coverage.covered}/${coverage.total}).`);
console.log(`Coverage report ${path.join(coverageDirectory, 'line-report.json')}`);

if (coverage.covered < coverage.total) {
  for (const file of coverage.files.filter(file => file.covered < file.total)) {
    console.error(`Uncovered lines in ${file.file}: ${file.uncovered}`);
  }
  process.exitCode = 1;
}
