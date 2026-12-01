'use strict';

// Separate Electron runtime; synthetic panel only. Never boot the installed Hub.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { hubControls } = require('./hub');
const { createOperations } = require('./operations');
const dataRoot = path.join(require('node:os').tmpdir(), 'opencode');
fs.mkdirSync(dataRoot, { recursive: true });
// Windows runners can provide an 8.3 TEMP path. Match Chromium's canonical
// loaded path rather than using a short-name alias as the synthetic app path.
const directory = fs.realpathSync.native(process.env.ZSB_TEST_DIRECTORY ||
  fs.mkdtempSync(path.join(dataRoot, 'zsb-auto-grind-electron-')));
app.setPath('userData', path.join(directory, 'user-data'));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
const deadline = setTimeout(() => { console.error('Synthetic panel test timed out.'); app.exit(1); }, 30000);

app.whenReady().then(async () => {
  assert.equal(process.versions.electron, process.env.ZSB_TEST_ELECTRON_VERSION || '41.1.1');
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_, done) => done({ cancel: true }),
  );
  const panel = path.join(directory, 'panel');
  fs.mkdirSync(panel);
  fs.writeFileSync(path.join(panel, 'index.html'), '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'"><title>Synthetic panel</title>');
  const preload = path.join(directory, 'synthetic-preload.js');
  fs.writeFileSync(preload, `'use strict';
    const { contextBridge } = require('electron');
    const calls = [];
    contextBridge.exposeInMainWorld('clicker', { call(method, ...args) {
      calls.push([method, ...args]);
      if (args[0] === 'synthetic-hang') return new Promise(() => {});
      if (args[0] === 'synthetic-refusal') return { ok: false, error: 'Synthetic refusal' };
      return { ok: true };
    } });
    contextBridge.exposeInMainWorld('syntheticCalls', () => calls);
  `);
  const win = new BrowserWindow({
    show: false, webPreferences: { preload, contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  await win.loadFile(path.join(panel, 'index.html'));
  assert.equal(win.webContents.getURL(), require('node:url').pathToFileURL(path.join(panel, 'index.html')).href,
    'Synthetic panel URL must match the canonical app path');
  const controls = hubControls({ app: { getAppPath: () => directory }, BrowserWindow });
  await controls.start('synthetic-account');
  await controls.auto('synthetic-account');
  assert.deepEqual(await win.webContents.executeJavaScript('window.syntheticCalls()'), [
    ['start', 'synthetic-account'], ['setType', 'synthetic-account', 'auto'],
  ]);
  await assert.rejects(controls.start('synthetic-refusal'), /Synthetic refusal/);
  const operations = createOperations({ stopped: () => false, timeoutMs: 20 });
  await assert.rejects(operations.run('synthetic-hang', () => controls.auto('synthetic-hang')), /timed out/);
  assert.equal(operations.blocked('synthetic-hang'), true);
  operations.stop();
  win.destroy();
  await assert.rejects(controls.start('synthetic-account'), /Open the Hub desktop panel/);
  clearTimeout(deadline);
  console.log('PASS: isolated Electron panel RPC, start/Auto arguments, refusal, hung renderer promise deadline and closed-panel handling. No Hub boot or game requests.');
  app.exit(0);
}).catch(error => { clearTimeout(deadline); console.error(error); app.exit(1); });
