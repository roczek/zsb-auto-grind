'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const manifest = JSON.parse(execFileSync('git', ['show', 'HEAD:plugin.json'], { cwd: root, encoding: 'utf8' }));
const tracked = execFileSync('git', ['ls-tree', '--name-only', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim().split('\n');
const files = tracked.filter(name =>
  (name.endsWith('.js') && !name.startsWith('test-')) ||
  name.endsWith('.md') || ['plugin.json', 'compatibility-baseline.json', 'LICENSE'].includes(name));
const output = path.join(root, 'dist', `${manifest.id}-${manifest.version}.zip`);
fs.mkdirSync(path.dirname(output), { recursive: true });
execFileSync('git', ['archive', '--format=zip', `--output=${output}`, 'HEAD', '--', ...files], { cwd: root, stdio: 'inherit' });
console.log(output);
