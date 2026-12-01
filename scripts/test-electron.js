'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const electron = require('electron');
const version = require('../package.json').devDependencies.electron;

const base = path.join(os.tmpdir(), 'opencode');
fs.mkdirSync(base, { recursive: true });
const directory = fs.mkdtempSync(path.join(base, 'auto-grind-integration-'));
const env = { ...process.env, ZSB_TEST_DIRECTORY: directory, ZSB_TEST_ELECTRON_VERSION: version };
delete env.ELECTRON_RUN_AS_NODE;

try {
  const result = spawnSync(electron, [path.join(__dirname, '..', 'test-electron.js')], {
    env, stdio: 'inherit', timeout: 60_000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Panel integration failed (${result.status ?? result.signal}).`);
  console.log(`Isolated Electron panel suite passed on ${version}.`);
} finally {
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
