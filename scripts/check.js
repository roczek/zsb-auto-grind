'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');

for (const directory of [root, __dirname]) {
  for (const file of fs.readdirSync(directory).filter(name => name.endsWith('.js'))) {
    execFileSync(process.execPath, ['--check', path.join(directory, file)], { stdio: 'inherit' });
  }
}
const manifest = require('../plugin.json');
const metadata = require('../package.json');
if (manifest.version !== metadata.version) throw new Error('Package and plugin versions differ.');
console.log('JavaScript syntax and package version checks passed.');
