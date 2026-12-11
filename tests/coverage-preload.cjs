const v8 = require('node:v8');

process.on('message', message => {
  if (message !== 'collect-v8-coverage') return;
  v8.takeCoverage();
  v8.stopCoverage();
  process.exit(0);
});
