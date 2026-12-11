const fs = require('node:fs/promises');
const path = require('node:path');

const brokenAsset = '__test_read_error__.css';

if (process.send) {
  const file = path.join(__dirname, '..', 'public', brokenAsset);
  const readFile = fs.readFile;
  fs.readFile = async (filename, ...options) => {
    if (filename === file) {
      throw Object.assign(new Error('Simulated asset read failure'), { code: 'EIO' });
    }
    return readFile(filename, ...options);
  };
}

module.exports = { brokenAsset };
