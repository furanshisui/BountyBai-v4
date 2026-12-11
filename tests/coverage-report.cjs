const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath, pathToFileURL } = require('node:url');
const { TestCoverage } = require('internal/test_runner/coverage');

const root = path.resolve(__dirname, '..');
const sourceFiles = [
  ...fs.readdirSync(root).filter(file => file.endsWith('.js')),
  'db/index.js',
  'db/sqlite.js',
  'db/mysql.js',
  ...fs.readdirSync(path.join(root, 'public'), { recursive: true })
    .filter(file => file.endsWith('.js')).map(file => path.posix.join('public', file.split(path.sep).join('/')))
];

function normalizeFile(url) {
  if (url.startsWith('file:')) {
    return path.relative(root, fileURLToPath(url)).split(path.sep).join('/');
  }
  if (/^https?:\/\/(?:127\.0\.0\.1|localhost)(?=[:/])/.test(url)) {
    return 'public' + new URL(url).pathname;
  }
  return '';
}

function coverageFiles(input) {
  if (!fs.statSync(input).isDirectory()) return [input];
  return fs.readdirSync(input, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.json'))
    .map(entry => path.join(input, entry.name));
}

class SingleCapture extends TestCoverage {
  constructor(script) {
    super(null, null, { cwd: root });
    this.script = script;
  }

  getCoverageFromDirectory() {
    return [this.script];
  }
}

function measure(inputs) {
  const observed = new Map();
  for (const file of inputs.flatMap(coverageFiles)) {
    const { result } = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (!Array.isArray(result)) continue;
    for (const script of result) {
      const fileName = normalizeFile(script.url);
      if (!sourceFiles.includes(fileName) || !script.functions.length) continue;
      if (script.functions.some(fn => !fn.isBlockCoverage && fn.ranges.some(range => range.count > 0))) {
        throw new Error(`The capture for ${fileName} is missing block coverage. Run the checks again.`);
      }
      const url = pathToFileURL(path.join(root, fileName)).href;
      const { files: [snapshot] } = new SingleCapture({ ...script, url }).summary();
      if (!observed.has(fileName)) {
        observed.set(fileName, {
          total: snapshot.totalLineCount,
          lines: snapshot.lines.map(line => line.line),
          executed: new Set()
        });
      }
      const { executed } = observed.get(fileName);
      for (const line of snapshot.lines) {
        if (line.count > 0) executed.add(line.line);
      }
    }
  }
  if (!observed.size) throw new Error('No V8 coverage for the application was collected.');

  const report = sourceFiles.map(file => {
    const found = observed.get(file);
    const total = found?.total ?? fs.readFileSync(path.join(root, file), 'utf8').split(/(?<=\r?\n)/u).length;
    const uncovered = found ? found.lines.filter(line => !found.executed.has(line)) : 'all';
    return {
      file,
      covered: found ? total - uncovered.length : 0,
      total,
      uncovered
    };
  });
  const covered = report.reduce((sum, file) => sum + file.covered, 0);
  const total = report.reduce((sum, file) => sum + file.total, 0);
  return { covered, total, percent: (100 * covered / total).toFixed(2), files: report };
}

if (require.main === module) {
  const inputs = process.argv.slice(2);
  if (!inputs.length) throw new Error('Pass V8 coverage files or directories to the reporter.');
  console.log(JSON.stringify(measure(inputs), null, 2));
}

module.exports = { measure };
