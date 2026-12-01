'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { inspect, format, hostIssues } = require('./compatibility');

const hash = text => createHash('sha256').update(text).digest('hex');
const rules = {
  common: { 'host.js': hash('host') },
  profiles: [
    { label: 'old', electron: '41.1.1', files: { 'main.js': hash('main-old'), 'transport.js': hash('route-old') } },
    { label: 'new', electron: '41.1.1', files: { 'main.js': hash('main-new'), 'transport.js': hash('route-new') } },
  ],
  apis: { sample: { context: ['request', 'data.set'], electron: ['app.getAppPath'] } },
};
function fixture() {
  const root = path.resolve('synthetic-hub');
  const files = { 'host.js': 'host', 'main.js': 'main-new', 'transport.js': 'route-new',
    'package.json': JSON.stringify({ version: '9.9.9' }) };
  const reads = [];
  const inputs = {
    root, coreVersion: '9.9.9', electronVersion: '41.1.1', pluginId: 'sample',
    ctx: { request() {}, data: { set() {} } }, electron: { app: { getAppPath: () => root } },
  };
  const read = name => {
    const file = path.relative(root, name).replaceAll('\\', '/');
    reads.push(file);
    if (!(file in files)) throw Error('synthetic unreadable file including SECRET-TOKEN');
    return files[file];
  };
  return { inputs, files, reads, read, check: () => inspect(inputs, read, rules) };
}

test('future Hub number passes a complete reviewed source/runtime/API profile', () => {
  const f = fixture(), report = f.check();
  assert.equal(report.ok, true);
  assert.equal(report.profile, 'new');
  assert.match(format(report), /Compatibility OK.*9.9.9/);
  assert.deepEqual(f.reads.sort(), ['host.js', 'main.js', 'package.json', 'transport.js']);
});

test('changed source, even comments, fails closed and reports only a hash', () => {
  const f = fixture();
  f.files['host.js'] += '// SECRET-SOURCE';
  const report = f.check();
  assert.equal(report.ok, false);
  assert.match(format(report), /CHANGED host.js sha256=/);
  assert.doesNotMatch(format(report), /SECRET-SOURCE/);
});

test('known files from incompatible profiles cannot be mixed to pass', () => {
  const f = fixture();
  f.files['transport.js'] = 'route-old';
  const report = f.check();
  assert.equal(report.ok, false);
  assert.ok(report.rows.every(row => row.known));
});

test('missing source, unreadable metadata, runtime and missing APIs all block', () => {
  for (const mutate of [
    f => { delete f.files['host.js']; },
    f => { f.files['package.json'] = 'bad-json'; },
    f => { f.inputs.coreVersion = '9.9.8'; },
    f => { f.inputs.electronVersion = '42.0.0'; },
    f => { f.inputs.electronVersion = undefined; },
    f => { delete f.inputs.ctx.request; },
    f => { f.inputs.ctx.data.set = 'not callable'; },
    f => { delete f.inputs.electron.app; },
    f => { f.inputs.pluginId = 'unknown'; },
  ]) {
    const f = fixture();
    mutate(f);
    assert.equal(f.check().ok, false);
    assert.doesNotMatch(format(f.check()), /SECRET-TOKEN/);
  }
});

test('inspection invokes no request, storage mutation or Electron operations', () => {
  const f = fixture(), unexpected = () => { throw Error('must not be called'); };
  f.inputs.ctx.request = unexpected;
  f.inputs.ctx.data.set = unexpected;
  f.inputs.electron.app.getAppPath = unexpected;
  assert.equal(f.check().ok, true);
});

test('live host contract rejects missing import/routing functions without calling them', () => {
  const fn = () => { throw Error('must not call'); };
  const host = {
    runAction: fn, plugins: new Map(), store: { get: fn, saveAccounts: fn, accounts: [] },
    engine: { hasRoute: fn, routeDown: fn, hasRoom: fn, start: fn, emit: fn, routes: new Map(), settings: {} },
    site: { t: { applyRoute: fn } },
  };
  assert.deepEqual(hostIssues(host), []);
  delete host.site.t.applyRoute;
  assert.match(hostIssues(host).join(' '), /site.t.applyRoute/);
  assert.ok(hostIssues(null).length);
});

test('real startup guard shows/copies safe failure diagnostics and performs read-only checks', () => {
  const f = fixture(), actions = {};
  let tab, copied = '';
  const mod = { exports: {} };
  vm.runInNewContext(fs.readFileSync(require.resolve('./compatibility'), 'utf8'), {
    module: mod, process: { versions: { electron: '41.1.1' } },
    require: name => name === 'node:fs' ? { readFileSync: f.read }
      : name === './compatibility-baseline.json' ? rules : require(name),
  });
  const ctx = { ...f.inputs.ctx, coreVersion: f.inputs.coreVersion,
    panel: { action: (name, fn) => { actions[name] = fn; }, tab: (_title, fn) => { tab = fn; } } };
  const electron = { ...f.inputs.electron, clipboard: { writeText: text => { copied = text; } } };
  f.files['main.js'] = 'CHANGED SECRET-SOURCE';
  const result = mod.exports.guard(ctx, electron, 'sample');
  assert.equal(result.ok, false);
  assert.match(JSON.stringify(tab()), /BLOCKED/);
  actions['copy-compatibility-report']();
  assert.match(copied, /CHANGED main.js/);
  assert.doesNotMatch(copied, /SECRET-SOURCE/);
  assert.deepEqual(Object.keys(actions), ['copy-compatibility-report']);
});

test('late contract failure replaces the normal panel and updates its diagnostic report', () => {
  const f = fixture(), mod = { exports: {} };
  let tab;
  vm.runInNewContext(fs.readFileSync(require.resolve('./compatibility'), 'utf8'), {
    module: mod, process: { versions: { electron: '41.1.1' } },
    require: name => name === 'node:fs' ? { readFileSync: f.read }
      : name === './compatibility-baseline.json' ? rules : require(name),
  });
  const ctx = { ...f.inputs.ctx, coreVersion: '9.9.9', panel: { action() {}, tab: (_name, fn) => { tab = fn; } } };
  const result = mod.exports.guard(ctx, f.inputs.electron, 'sample');
  assert.equal(result.ok, true);
  result.block('Missing internal export.');
  assert.match(result.report(), /BLOCKED/);
  assert.match(JSON.stringify(tab()), /Missing internal export/);
});
