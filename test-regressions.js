'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { retryDelay, cheapDropIds } = require('./site');
const { planCases, parseCatalog, nextSkill, relevantMaps, milestoneOf, skillMap } = require('./planning');
const { hubControls } = require('./hub');

const CASE = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const DROP = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const defaults = Object.fromEntries(Object.entries(require('./plugin.json').settings).map(([key, spec]) => [key, spec.default]));
const prefs = { ...defaults, account: 'a', starter: 'skip', guardian: 'skip', global: 'skip', premier: 'skip', sellMax: 1 };
const skin = () => ({ _id: DROP, rarity: 'Mil-Spec Grade', price: 0.5, float: 0.2, isFavorite: false });
const me = () => ({
  money: 100, rank: { id: 1 }, inventorySize: 20, inventoryCount: 0,
  caseOpenCount: 1, skillPoints: 0, premierRating: 0,
});
const initial = () => ({ jobs: { a: { opened: 0, spent: 0, skills: 0, prefs, paused: false, pending: null } } });
const ok = json => ({ kind: 'ok', status: 200, json });

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function fixture({ data = initial(), settings = {}, version = '1.2.34', now = 1_000_000, compatible = true,
  operationMs, failRead = false, controls } = {}) {
  let tick, tab, persist = structuredClone(data), failSave = false, changeSettings;
  const actions = {}, calls = [], overrides = new Map(), shared = new Map(), marks = new Map();
  const values = { ...prefs, ...settings };
  const account = { id: 'a', name: 'Test account', type: 'auto', running: true, healthy: true };
  const ctx = {
    coreVersion: version, stopping: false,
    data: {
      get: () => { if (failRead) throw Error('synthetic read failure'); return structuredClone(persist); },
      set: value => {
        if (failSave) throw Error('simulated storage failure');
        persist = structuredClone(value);
      },
    },
    settings: { get: key => values[key], setOptions() {}, onChange(fn) { changeSettings = fn; } },
    accounts: {
      get: id => id === 'a' ? account : null, list: () => [account],
      stats: () => null, busy: () => null, wanted: () => null,
      setBusy: (id, value) => { if (value) marks.set(id, value); else marks.delete(id); },
    },
    panel: { action: (name, fn) => { actions[name] = fn; }, tab: (_name, render) => { tab = render; }, badge() {} },
    shared: { set: (key, value) => shared.set(key, value), get: key => shared.get(key) },
    log() {}, on() {}, every: (_ms, fn) => { tick = fn; },
    request: async (id, url, options) => {
      const method = options.method || 'GET';
      calls.push({ id, url, method, options, at: now, job: structuredClone(persist.jobs.a) });
      const override = overrides.get(method + ' ' + url);
      if (override) return override({ id, url, options });
      if (url === '/api/me') return ok(me());
      if (url === '/cases/cases') return { kind: 'ok', body: '<script id="__NEXT_DATA__">' +
        JSON.stringify({ props: { pageProps: { cases: [{
          _id: CASE, name: 'Test case', price: 1, rankNeeded: 1, isNonBuyable: false,
        }] } } }) + '</script>' };
      if (url === '/api/cases') return method === 'GET' ? ok([{ _id: CASE, amount: 1 }]) : ok({ message: 'ok' });
      if (url === '/api/open/case') return ok([skin()]);
      if (url === '/api/inventory?page=1&sort=true') return ok({ skins: [skin()], pages: 1, count: 1 });
      if (url === '/api/inventory' && method === 'DELETE') return ok({ message: 'ok' });
      throw Error('Unexpected mocked request: ' + method + ' ' + url);
    },
  };
  const mod = { exports: {} };
  vm.runInNewContext(fs.readFileSync(require.resolve('./index'), 'utf8'), {
    module: mod,
    require: name => name === './compatibility' ? {
      guard: () => {
        if (!compatible) ctx.panel.tab('Auto Grind', () => ({ blocks: [{ type: 'notice', text: 'Compatibility BLOCKED' }] }));
        return { ok: compatible, summary: 'Compatibility OK', button: { type: 'text', text: 'test diagnostic' } };
      },
    } : name === 'electron'
      ? { app: { getAppPath: () => '/fake' }, BrowserWindow: { getAllWindows: () => [] } }
      : name === './hub' && controls ? { hubControls: () => controls }
      : name === './operations' && operationMs !== undefined ? {
        ...require(name),
        createOperations(options) {
          const operations = require(name).createOperations(options);
          const run = operations.run;
          operations.run = (id, operation) => run(id, operation, operationMs);
          return operations;
        },
      } : require(name),
    Date: class extends Date { static now() { return now; } },
  });
  mod.exports.start(ctx);
  return {
    calls, actions, shared, marks, account, ctx, settings: values,
    data: () => structuredClone(persist),
    stop: () => mod.exports.stop(),
    turn: async (ms = 6000) => { now += ms; if (tick) await tick(); },
    render: () => tab(),
    hasTick: () => !!tick,
    clock: () => now,
    failSave: value => { failSave = value; },
    changeSettings: () => changeSettings?.(),
    respond: (key, fn) => overrides.set(key, fn),
  };
}

test('stable Hub initializes actions, scheduler and Account Setup enrollment', t => {
  const f = fixture();
  t.after(f.stop);
  assert.equal(f.hasTick(), true);
  assert.equal(f.shared.get('enrollment').version, 1);
  assert.equal(typeof f.actions['enroll-from-setup'], 'function');
  assert.ok(f.render().blocks.length);
});

test('failed compatibility check starts no scheduler, enrollment or game requests', async t => {
  const f = fixture({ version: '9.9.9', compatible: false });
  t.after(f.stop);
  assert.equal(f.hasTick(), false);
  assert.match(f.render().blocks[0].text, /BLOCKED/);
  assert.deepEqual(Object.keys(f.actions), []);
  assert.equal(f.shared.size, 0);
  await f.turn();
  assert.equal(f.calls.length, 0);
  assert.equal(f.marks.size, 0);
});

test('a future Hub version is not blocked merely by its version number', t => {
  const f = fixture({ version: '9.9.9' });
  t.after(f.stop);
  assert.equal(f.hasTick(), true);
  assert.equal(typeof f.actions.enroll, 'function');
});

test('one-hour Retry-After is not shortened; fallback grows and invalid numbers are bounded', () => {
  assert.ok(retryDelay({ retryAfter: 3600 }) >= 3600000);
  assert.equal(retryDelay({}, 0), 30000);
  assert.equal(retryDelay({}, 1), 60000);
  assert.equal(retryDelay({}, 99), 900000);
  assert.equal(retryDelay({ retryAfter: NaN }), 30000);
  assert.equal(retryDelay({ retryAfter: -1 }), 30000);
});

test('owned expensive cases can open; purchase cap still applies', () => {
  const catalog = [{ id: CASE, name: 'Owned', price: 10, rank: 1, buyable: true }];
  const plan = planCases(catalog, [{ _id: CASE, amount: 1 }], me(), prefs, 0);
  assert.equal(plan.kind, 'open');
  assert.match(planCases(catalog, [], me(), prefs, 0).wait, /price limit/);
  assert.match(planCases(catalog, [], me(), { ...prefs, caseMax: 0 }, 0).wait, /price limit/);
  assert.equal(parseCatalog({ pageProps: { cases: [{ _id: CASE, name: 'Invalid', price: 0.001, rankNeeded: 1 }] } }).length, 0);
});

test('quick-open uses integer count and persists only eligible IDs from its response', async t => {
  const f = fixture();
  t.after(f.stop);
  await f.turn();
  const request = f.calls.find(call => call.url === '/api/open/case');
  assert.equal(request.options.body.count, 1);
  assert.equal(request.options.body.quickOpen, true);
  assert.equal(request.options.body.autoOpen, false);
  assert.equal(request.options.tries, 1);
  assert.ok(request.job.pending);
  assert.deepEqual(f.data().jobs.a.saleQueue, [DROP]);
  assert.equal(f.data().jobs.a.opened, 1);
  assert.equal(f.calls.some(call => call.method === 'DELETE'), false);
});

test('sale 429 persists wait across restart and is not hidden as success', async t => {
  const f = fixture();
  t.after(f.stop);
  await f.turn();
  f.respond('DELETE /api/inventory', () => ({ kind: 'rate', status: 429, retryAfter: 120 }));
  await f.turn();
  const job = f.data().jobs.a, count = f.calls.length;
  assert.equal(job.pending, null);
  assert.deepEqual(job.saleQueue, [DROP]);
  assert.ok(job.notBefore >= f.clock() + 120000);
  assert.match(JSON.stringify(f.render()), /Waiting until/);
  await f.turn();
  assert.equal(f.calls.length, count);
  const restarted = fixture({ data: f.data(), now: f.clock() });
  t.after(restarted.stop);
  await restarted.turn();
  assert.equal(restarted.calls.length, 0);
  await restarted.turn(120000);
  assert.equal(restarted.calls.filter(call => call.method === 'DELETE').length, 1);
  assert.equal(restarted.calls.find(call => call.method === 'DELETE').job.pending.kind, 'sell');
  assert.deepEqual(restarted.data().jobs.a.saleQueue, []);
});

test('ambiguous sale remains pending; resume rereads inventory and skips missing item', async t => {
  const f = fixture();
  t.after(f.stop);
  await f.turn();
  f.respond('DELETE /api/inventory', () => ({ kind: 'timeout', status: 0 }));
  await f.turn();
  assert.equal(f.data().jobs.a.pending.kind, 'sell');
  const restarted = fixture({ data: f.data(), now: f.clock() + 60000 });
  t.after(restarted.stop);
  await restarted.turn();
  assert.equal(restarted.calls.length, 0);
  restarted.respond('GET /api/inventory?page=1&sort=true', () => ok({ skins: [] }));
  restarted.actions.resume('a');
  await restarted.turn();
  assert.equal(restarted.calls.filter(call => call.method === 'DELETE').length, 0);
  assert.deepEqual(restarted.data().jobs.a.saleQueue, []);
});

test('fresh favorite status prevents a queued sale', async t => {
  const f = fixture();
  t.after(f.stop);
  await f.turn();
  f.respond('GET /api/inventory?page=1&sort=true', () => ok({ skins: [{ ...skin(), isFavorite: true }] }));
  await f.turn();
  assert.equal(f.calls.some(call => call.method === 'DELETE'), false);
  assert.deepEqual(f.data().jobs.a.saleQueue, []);
});

test('503 leaves ambiguous mutation pending and delays even after manual Resume', async t => {
  const f = fixture();
  t.after(f.stop);
  f.respond('POST /api/open/case', () => ({ kind: 'site', status: 503, retryAfter: 3600 }));
  await f.turn();
  assert.ok(f.data().jobs.a.pending);
  assert.ok(f.data().jobs.a.notBefore >= f.clock() + 3600000);
  f.actions.resume('a');
  const count = f.calls.length;
  await f.turn(900000);
  assert.equal(f.calls.length, count);
});

test('read failures back off progressively and preserve long server waits', async t => {
  const f = fixture();
  t.after(f.stop);
  f.respond('GET /api/me', () => ({ kind: 'net', status: 0 }));
  await f.turn();
  assert.equal(f.data().jobs.a.notBefore - f.clock(), 30000);
  await f.turn(30000);
  assert.equal(f.data().jobs.a.notBefore - f.clock(), 60000);
  f.respond('GET /api/me', () => ({ kind: 'rate', status: 429, retryAfter: 3600 }));
  await f.turn(60000);
  assert.ok(f.data().jobs.a.notBefore - f.clock() >= 3600000);
});

test('malformed opening response is held instead of inventing progress', async t => {
  const f = fixture();
  t.after(f.stop);
  f.respond('POST /api/open/case', () => ok({ message: 'unexpected response' }));
  await f.turn();
  assert.ok(f.data().jobs.a.pending);
  assert.equal(f.data().jobs.a.opened, 0);
});

test('concurrent catalog refreshes share one request and preserve failure cooldown', async t => {
  const f = fixture(), gate = deferred();
  t.after(f.stop);
  f.respond('GET /cases/cases', () => gate.promise);
  const first = f.actions['refresh-cases'](), second = f.actions['refresh-cases']();
  assert.equal(f.calls.filter(call => call.url === '/cases/cases').length, 1);
  gate.resolve({ kind: 'net', status: 0 });
  assert.equal((await first).ok, false);
  assert.equal((await second).ok, false);
  // The refresh failure imposes a wait; manually refreshing does not bypass it.
  await f.actions['refresh-cases']();
  assert.equal(f.calls.filter(call => call.url === '/cases/cases').length, 1);
});

test('a completed write does not erase a concurrent read Retry-After', async t => {
  const f = fixture(), gate = deferred();
  t.after(f.stop);
  f.respond('POST /api/open/case', () => gate.promise);
  const running = f.turn();
  await new Promise(setImmediate);
  assert.ok(f.calls.some(call => call.url === '/api/open/case'));
  f.respond('GET /cases/cases', () => ({ kind: 'rate', status: 429, retryAfter: 3600 }));
  await f.actions['refresh-cases']();
  gate.resolve(ok([skin()]));
  await running;
  assert.equal(f.data().jobs.a.pending, null);
  assert.deepEqual(f.data().jobs.a.saleQueue, [DROP]);
  assert.ok(f.data().jobs.a.notBefore >= f.clock() + 3600000);
  const count = f.calls.length;
  await f.turn(60000);
  assert.equal(f.calls.length, count);
});

test('concurrent previews share pending skill-map and catalog reads', async t => {
  const f = fixture({ settings: { starter: 'frequency' } }), gate = deferred();
  t.after(f.stop);
  f.respond('GET /api/me', () => ok({ ...me(), skillPoints: 1 }));
  f.respond('GET /skillmaps/de_dust_2', () => gate.promise);
  const first = f.actions.preview(), second = f.actions.preview();
  await new Promise(setImmediate);
  assert.equal(f.calls.filter(call => call.url === '/skillmaps/de_dust_2').length, 1);
  gate.resolve({ kind: 'ok', body: '<script id="__NEXT_DATA__">' + JSON.stringify({
    props: { pageProps: {
      skillmap: { name: 'Dust II', requiredRankId: 1, skills: [{
        id: 'a1', name: 'Test skill', cost: 1, requiredPrevSkillId: null, rewards: ['15;10'],
      }] },
      skillIds: [],
    } },
  }) + '</script>' });
  const results = await Promise.all([first, second]);
  assert.ok(results.every(result => result.ok !== false), JSON.stringify(results));
  assert.equal(f.calls.filter(call => call.url === '/skillmaps/de_dust_2').length, 1);
  assert.equal(f.calls.filter(call => call.url === '/cases/cases').length, 1);
  assert.equal(f.calls.some(call => call.method !== 'GET'), false);
});

test('stop during a write retains pending state and releases busy mark', async t => {
  const f = fixture(), gate = deferred();
  t.after(f.stop);
  f.respond('POST /api/open/case', () => gate.promise);
  const running = f.turn();
  // Let the finite chain of mocked reads reach the write.
  await new Promise(setImmediate);
  assert.ok(f.calls.some(call => call.url === '/api/open/case'));
  f.stop();
  gate.resolve(ok([skin()]));
  await running;
  assert.ok(f.data().jobs.a.pending);
  assert.equal(f.data().jobs.a.opened, 0);
  assert.equal(f.marks.size, 0);
});

test('persistence failure before mutation sends no write and unlocks account', async t => {
  const f = fixture();
  t.after(f.stop);
  f.failSave(true);
  await f.turn();
  assert.match(JSON.stringify(f.render()), /Could not save Auto Grind state/);
  assert.equal(f.calls.some(call => call.method !== 'GET'), false);
  assert.equal(f.marks.size, 0);
});

test('sale filter rejects protected drops and malformed stickers without throwing', () => {
  for (const changes of [
    { isFavorite: true }, { isStatTrak: true }, { isSouvenir: true }, { event: 'event' },
    { appliedKeychain: {} }, { stickers: [{}] }, { stickers: {} }, { price: 2 },
  ]) assert.deepEqual(cheapDropIds([{ ...skin(), ...changes }], 1), []);
});

test('desktop adapter calls current panel RPC with correct arguments', async () => {
  const appPath = path.resolve('fake-hub');
  const calls = [];
  const controls = hubControls({
    app: { getAppPath: () => appPath },
    BrowserWindow: { getAllWindows: () => [{
      isDestroyed: () => false,
      webContents: {
        getURL: () => pathToFileURL(path.join(appPath, 'panel', 'index.html')).href,
        executeJavaScript: script => vm.runInNewContext(script, {
          window: { clicker: { call: (...args) => { calls.push(args); return { ok: true }; } } },
        }),
      },
    }] },
  });
  await controls.start('a');
  await controls.auto('a');
  assert.deepEqual(calls.map(args => Array.from(args)), [['start', 'a'], ['setType', 'a', 'auto']]);
});

const queued = () => ({ state: 'queued', position: 1, total: 1 });
const done = () => ({ state: 'done', count: 1205, value: 250000, currency: 'money' });
const accepted = status => ({ kind: 'ok', status: 202, json: { message: 'queued', status } });
function allData() {
  const data = initial();
  data.jobs.a.prefs = { ...prefs, sellMode: 'all', sellMax: 0 };
  return data;
}

function cleanupFixture(t, options = {}) {
  const f = fixture({ data: allData(), settings: { sellMode: 'all' }, ...options });
  t.after(f.stop);
  const server = { status: null, count: 1205, cost: 250000 };
  f.respond('GET /api/queues/status', () => ok({ jobs: server.status ? { 'bulk-sell': server.status } : {} }));
  f.respond('PATCH /api/inventory', () => ok({ count: server.count, cost: server.cost }));
  f.respond('DELETE /api/inventory', () => {
    server.status = queued();
    return accepted(server.status);
  });
  f.respond('GET /api/me', () => ok({ ...me(), inventorySize: 1205, inventoryCount: server.count }));
  return { f, server };
}
const sales = f => f.calls.filter(call => call.method === 'DELETE');
const opens = f => f.calls.filter(call => call.url === '/api/open/case');

test('ALL cleans a full existing inventory beyond 100 items without price or rarity limits', async t => {
  const { f, server } = cleanupFixture(t);
  await f.turn();
  assert.equal(sales(f).length, 1);
  assert.deepEqual(sales(f)[0].options.body, {
    type: 'filter', currency: 'money',
    filters: { favoriteSkinsFilter: 'none', showStickers: true, showUpgradedSkins: true },
  });
  assert.deepEqual(f.calls.find(c => c.method === 'PATCH').options.body, sales(f)[0].options.body);
  assert.equal(sales(f)[0].options.tries, 1);
  assert.equal(sales(f)[0].job.pending.kind, 'bulk-sell');
  assert.ok(f.data().jobs.a.bulkSale);
  assert.equal(f.data().jobs.a.pending, null);
  assert.equal(f.calls.some(c => c.url.includes('page=1')), false);
  assert.equal(opens(f).length, 0);
  assert.ok(f.marks.has('a'));
  server.status = { state: 'running', progress: { sold: 400, total: 1205, value: 10000 } };
  await f.turn();
  assert.equal(sales(f).length, 1);
  assert.equal(opens(f).length, 0);
  server.status = done();
  server.count = 0;
  await f.turn();
  assert.equal(f.data().jobs.a.bulkSale, null);
  assert.equal(f.marks.size, 0);
  f.respond('POST /api/open/case', () => {
    server.count = 1;
    return ok([{ ...skin(), rarity: 'Covert', price: 5000, isStatTrak: true, isSouvenir: true }]);
  });
  await f.turn();
  assert.equal(opens(f).length, 1);
  assert.deepEqual(f.data().jobs.a.saleQueue, []);
  await f.turn(12000);
  assert.equal(sales(f).length, 2);
  assert.ok(sales(f)[1].at - sales(f)[0].at >= 15000);
});

test('ALL follows an already running server sale without submitting another', async t => {
  const { f, server } = cleanupFixture(t);
  server.status = { state: 'running', progress: null };
  await f.turn();
  assert.ok(f.data().jobs.a.bulkSale.seenActive);
  assert.equal(f.calls.some(c => c.method === 'PATCH'), false);
  assert.equal(sales(f).length, 0);
  f.ctx.accounts.busy = () => ({ what: 'Other plugin' });
  f.ctx.accounts.wanted = () => ({ what: 'Other plugin' });
  await f.turn(300000);
  assert.ok(f.data().jobs.a.bulkSale);
  assert.equal(f.data().jobs.a.pending, null);
  assert.equal(opens(f).length, 0);
});

test('pause keeps polling accepted cleanup; settings/removal wait and stop releases the mark', async t => {
  const { f, server } = cleanupFixture(t);
  await f.turn();
  assert.equal(f.actions.pause('a').ok, undefined);
  assert.equal(f.actions.remove('a').ok, false);
  assert.equal((await f.actions.enroll()).ok, false);
  await f.turn();
  assert.ok(f.marks.has('a'));
  server.status = done();
  server.count = 0;
  await f.turn();
  assert.equal(f.data().jobs.a.paused, true);
  assert.equal(f.data().jobs.a.bulkSale, null);
  const count = f.calls.length;
  await f.turn(60000);
  assert.equal(f.calls.length, count);
  f.actions.resume('a');
  server.count = 1;
  await f.turn();
  assert.ok(f.marks.has('a'));
  f.stop();
  assert.equal(f.marks.size, 0);
  assert.ok(f.data().jobs.a.bulkSale);
});

test('restart restores active cleanup mark even while a saved cooldown blocks polling', async t => {
  const { f } = cleanupFixture(t);
  await f.turn();
  f.respond('GET /api/queues/status', () => ({ kind: 'rate', status: 429, retryAfter: 120 }));
  await f.turn();
  const saved = f.data();
  f.stop();
  const { f: restarted, server } = cleanupFixture(t, { data: saved, now: f.clock() });
  assert.ok(restarted.marks.has('a'));
  await restarted.turn();
  assert.equal(restarted.calls.length, 0);
  server.status = done();
  server.count = 0;
  await restarted.turn(120000);
  assert.equal(sales(restarted).length, 0);
  assert.equal(restarted.data().jobs.a.bulkSale, null);
  assert.equal(restarted.marks.size, 0);
});

test('old result with reordered keys is not completion; unresolved cleanup requires review', async t => {
  const { f, server } = cleanupFixture(t);
  server.status = done();
  f.respond('DELETE /api/inventory', () => accepted(null));
  await f.turn();
  server.status = { currency: 'money', value: 250000, count: 1205, state: 'done' };
  await f.turn(30000);
  assert.ok(f.data().jobs.a.bulkSale);
  await f.turn(90000);
  assert.equal(f.data().jobs.a.bulkSale, null);
  assert.equal(f.data().jobs.a.pending.kind, 'bulk-sell');
  assert.match(f.data().jobs.a.pending.label, /unknown/);
  await f.turn(60000);
  assert.equal(sales(f).length, 1);
});

test('unchanged stored result can settle through a fresh empty preview', async t => {
  const { f, server } = cleanupFixture(t);
  server.status = done();
  f.respond('DELETE /api/inventory', () => accepted(null));
  await f.turn();
  server.count = 0;
  await f.turn(30000);
  assert.equal(f.data().jobs.a.bulkSale, null);
  assert.equal(f.data().jobs.a.pending, null);
  assert.equal(sales(f).length, 1);
});

test('missing queue result remains tracked and never triggers a duplicate submission', async t => {
  const { f, server } = cleanupFixture(t);
  f.respond('DELETE /api/inventory', () => accepted(null));
  await f.turn();
  server.status = null;
  await f.turn();
  assert.ok(f.data().jobs.a.bulkSale);
  await f.turn(120000);
  assert.equal(f.data().jobs.a.pending.kind, 'bulk-sell');
  assert.equal(sales(f).length, 1);
});

test('failed background sale requires review rather than automatic resubmission', async t => {
  const { f, server } = cleanupFixture(t);
  await f.turn();
  server.status = { state: 'failed', error: 'Synthetic server failure' };
  await f.turn();
  assert.equal(f.data().jobs.a.bulkSale, null);
  assert.match(f.data().jobs.a.pending.label, /failed/);
  assert.equal(f.marks.size, 0);
  await f.turn(60000);
  assert.equal(sales(f).length, 1);
});

test('bulk 429 retains long cooldown across restart and safely retries after it', async t => {
  const { f } = cleanupFixture(t);
  f.respond('DELETE /api/inventory', () => ({ kind: 'rate', status: 429, retryAfter: 3600 }));
  await f.turn();
  assert.equal(f.data().jobs.a.pending, null);
  assert.ok(f.data().jobs.a.notBefore >= f.clock() + 3600000);
  const { f: restarted } = cleanupFixture(t, { data: f.data(), now: f.clock() });
  await restarted.turn(900000);
  assert.equal(restarted.calls.length, 0);
  await restarted.turn(2701000);
  assert.equal(sales(restarted).length, 1);
  assert.ok(restarted.data().jobs.a.bulkSale);
});

test('bulk 503 holds uncertain outcome; Resume detects a running job instead of retrying', async t => {
  const { f, server } = cleanupFixture(t);
  f.respond('DELETE /api/inventory', () => ({ kind: 'site', status: 503, retryAfter: 120 }));
  await f.turn();
  assert.equal(f.data().jobs.a.pending.kind, 'bulk-sell');
  f.actions.resume('a');
  const count = f.calls.length;
  await f.turn();
  assert.equal(f.calls.length, count);
  server.status = queued();
  await f.turn(120000);
  assert.ok(f.data().jobs.a.bulkSale);
  assert.equal(sales(f).length, 1);
});

test('409 queue conflict waits then adopts the existing server job', async t => {
  const { f, server } = cleanupFixture(t);
  f.respond('DELETE /api/inventory', () => ({ kind: 'api', status: 409, json: { error: 'You already have a sell in the queue.' } }));
  await f.turn();
  assert.equal(f.data().jobs.a.pending, null);
  server.status = queued();
  await f.turn(30000);
  assert.ok(f.data().jobs.a.bulkSale);
  assert.equal(sales(f).length, 1);
});

test('invalid preview and queue data never authorize a sale', async t => {
  for (const [endpoint, response] of [
    ['PATCH /api/inventory', ok({ count: -1, cost: 5 })],
    ['PATCH /api/inventory', ok({ count: 3 })],
    ['GET /api/queues/status', ok({ jobs: { 'bulk-sell': { state: 'done' } } })],
    ['GET /api/queues/status', ok({ jobs: { 'bulk-sell': false } })],
    ['GET /api/queues/status', ok({ jobs: [] })],
  ]) {
    const { f } = cleanupFixture(t);
    f.respond(endpoint, () => response);
    await f.turn();
    assert.equal(sales(f).length, 0);
    assert.equal(opens(f).length, 0);
    assert.ok(f.data().jobs.a.notBefore > f.clock());
  }
});

test('unexpected accepted-sale responses retain the pending write for review', async t => {
  for (const response of [
    ok({ message: 'ok' }),
    { kind: 'ok', status: 202, json: { message: 'queued' } },
    accepted({ state: 'running' }),
    accepted({ state: 'unknown' }),
  ]) {
    const { f } = cleanupFixture(t);
    f.respond('DELETE /api/inventory', () => response);
    await f.turn();
    assert.equal(f.data().jobs.a.pending.kind, 'bulk-sell');
    assert.equal(f.data().jobs.a.bulkSale, undefined);
    await f.turn(120000);
    assert.equal(sales(f).length, 1);
  }
});

test('stop while submitting bulk sale persists uncertainty and releases busy state', async t => {
  const { f } = cleanupFixture(t), gate = deferred();
  f.respond('DELETE /api/inventory', () => gate.promise);
  const running = f.turn();
  await new Promise(setImmediate);
  assert.equal(sales(f).length, 1);
  f.stop();
  gate.resolve(accepted(queued()));
  await running;
  assert.equal(f.data().jobs.a.pending.kind, 'bulk-sell');
  assert.equal(f.marks.size, 0);
  const { f: restarted } = cleanupFixture(t, { data: f.data() });
  await restarted.turn();
  assert.equal(restarted.calls.length, 0);
});

test('failed pending-state persistence prevents bulk sale submission', async t => {
  const { f } = cleanupFixture(t);
  f.failSave(true);
  await f.turn();
  assert.match(JSON.stringify(f.render()), /Could not save Auto Grind state/);
  assert.equal(sales(f).length, 0);
  assert.equal(f.marks.size, 0);
});

test('ALL preview is read-only and settings take effect only after saving each plan', async t => {
  const f = fixture({ settings: { sellMode: 'all' } });
  t.after(f.stop);
  f.respond('PATCH /api/inventory', () => ok({ count: 1205, cost: 250000 }));
  const result = await f.actions.preview();
  assert.match(result.message, /1,205 items/);
  assert.equal(sales(f).length, 0);
  assert.equal(f.data().jobs.a.prefs.sellMode, 'common');
  assert.equal((await f.actions.enroll()).ok, undefined);
  assert.equal(f.data().jobs.a.prefs.sellMode, 'all');
  assert.match(JSON.stringify(f.render()), /sell ALL non-favorites/);
  assert.equal(f.render().blocks.find(b => b.id === 'limits').keys.includes('sellMax'), false);
  f.settings.sellMode = 'off';
  await f.actions.enroll();
  await f.turn();
  assert.equal(sales(f).length, 0);
  assert.deepEqual(f.data().jobs.a.saleQueue, []);
});

test('legacy saved plans retain common-drop behavior, including disabled sellMax zero', async t => {
  for (const max of [0, 1]) {
    const data = initial();
    data.jobs.a.prefs = { ...prefs, sellMax: max };
    delete data.jobs.a.prefs.sellMode;
    const f = fixture({ data, settings: { sellMode: 'all' } });
    t.after(f.stop);
    await f.turn();
    assert.deepEqual(f.data().jobs.a.saleQueue, max ? [DROP] : []);
    assert.equal(f.calls.some(c => c.url === '/api/queues/status' || c.method === 'PATCH'), false);
  }
});

test('frequent openings do not continually postpone the next inventory cleanup', async t => {
  const { f, server } = cleanupFixture(t);
  server.count = 0;
  f.respond('POST /api/open/case', () => {
    server.count++;
    return ok([skin()]);
  });
  await f.turn();
  await f.turn();
  assert.equal(opens(f).length, 2);
  await f.turn();
  assert.equal(sales(f).length, 1);
  assert.equal(opens(f).length, 2);
});

test('invalid saved state blocks startup without rewriting data or publishing enrollment', async t => {
  for (const data of [
    null, [], { jobs: [] }, { jobs: { a: null } },
    { jobs: { a: { ...initial().jobs.a, prefs: { ...prefs, starter: 'unknown' } } } },
    { jobs: { a: { ...initial().jobs.a, pending: {} } } },
    { jobs: { a: { ...initial().jobs.a, notBefore: Infinity } } },
    { jobs: { a: { ...initial().jobs.a, saleQueue: ['invalid'] } } },
    { jobs: { a: { ...initial().jobs.a, bulkSale: { startedAt: 0 } } } },
  ]) {
    const f = fixture({ data });
    t.after(f.stop);
    assert.equal(f.hasTick(), false);
    assert.equal(f.shared.size, 0);
    assert.deepEqual(f.data(), data);
    assert.match(JSON.stringify(f.render()), /Saved data has not been overwritten/);
    await f.turn();
    assert.equal(f.calls.length, 0);
  }
  const f = fixture({ failRead: true });
  t.after(f.stop);
  assert.equal(f.hasTick(), false);
  assert.match(JSON.stringify(f.render()), /valid backup/);
});

test('plan writes preserve unrelated cache fields and invalid preferences cannot replace the plan', async t => {
  const data = { ...initial(), unrelated: { marker: 'synthetic' } };
  const f = fixture({ data });
  t.after(f.stop);
  await f.turn();
  assert.deepEqual(f.data().unrelated, data.unrelated);
  f.settings.starter = 'unexpected';
  const before = f.data();
  assert.equal((await f.actions.enroll()).ok, false);
  assert.deepEqual(f.data(), before);
  f.settings.starter = 'skip';
  f.settings.continueOpening = 'false';
  assert.equal((await f.actions.enroll()).ok, false);
});

test('stop cancels the caller of a stuck read, releases marks immediately and suppresses late follow-up requests', async t => {
  const f = fixture(), gate = deferred();
  t.after(f.stop);
  f.respond('GET /api/me', () => gate.promise);
  const running = f.turn();
  assert.ok(f.marks.has('a'));
  f.stop();
  assert.equal(f.marks.size, 0);
  await running;
  assert.equal(f.shared.get('enrollment'), null);
  gate.resolve(ok(me()));
  await new Promise(setImmediate);
  assert.equal(f.calls.length, 1);
  const before = f.data();
  for (const name of ['preview', 'refresh-cases', 'enroll', 'pause', 'resume', 'remove']) {
    assert.equal((await f.actions[name]('a')).ok, false);
  }
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.data(), before);
});

test('stop during catalog loading prevents fallback requests and late settings updates', async t => {
  const f = fixture(), gate = deferred();
  t.after(f.stop);
  let updates = 0;
  f.ctx.settings.setOptions = () => updates++;
  f.respond('GET /cases/cases', () => gate.promise);
  const refresh = f.actions['refresh-cases']();
  f.stop();
  assert.equal((await refresh).ok, false);
  gate.resolve({ kind: 'ok', body: '<script id="__NEXT_DATA__">{"buildId":"synthetic-build"}</script>' });
  await new Promise(setImmediate);
  assert.equal(updates, 0);
  assert.equal(f.calls.length, 1);
});

test('a stalled mutation blocks only its account and cannot be resumed or retried before the original promise settles', async t => {
  const data = initial();
  data.jobs.b = structuredClone(data.jobs.a);
  const f = fixture({ data, operationMs: 20 }), gate = deferred();
  t.after(f.stop);
  const second = { ...f.account, id: 'b' };
  f.ctx.accounts.get = id => id === 'a' ? f.account : id === 'b' ? second : null;
  f.ctx.accounts.list = () => [f.account, second];
  f.respond('POST /api/open/case', ({ id }) => id === 'a' ? gate.promise : ok([skin()]));
  await f.turn();
  assert.ok(f.data().jobs.a.pending);
  assert.equal(f.actions.resume('a').ok, false);
  assert.equal(f.actions.remove('a').ok, false);
  assert.match(f.marks.get('a'), /awaiting Hub/);
  assert.match(JSON.stringify(f.render()), /outcome is not confirmed/);
  await f.turn();
  assert.equal(f.data().jobs.b.opened, 1);
  assert.equal(f.calls.filter(call => call.id === 'a' && call.method === 'POST').length, 1);
  gate.resolve(ok([skin()]));
  await new Promise(setImmediate);
  assert.equal(f.marks.has('a'), false);
  assert.ok(f.data().jobs.a.pending);
  assert.equal(f.data().jobs.a.opened, 0);
  await f.turn(60000);
  assert.equal(f.calls.filter(call => call.id === 'a' && call.method === 'POST').length, 1);
  assert.notEqual(f.actions.resume('a').ok, false);
});

test('a late operation from a stopped instance cannot clear a newer instance busy mark', async t => {
  const f = fixture({ operationMs: 10 }), gate = deferred();
  t.after(f.stop);
  f.respond('POST /api/open/case', () => gate.promise);
  await f.turn();
  f.stop();
  f.marks.set('a', 'Synthetic replacement instance');
  gate.reject(Error('synthetic late rejection'));
  await new Promise(setImmediate);
  assert.equal(f.marks.get('a'), 'Synthetic replacement instance');
});

test('panel RPC timeout releases the scheduler without submitting game mutations', async t => {
  const gate = deferred();
  const f = fixture({ operationMs: 10, controls: { auto: () => gate.promise, start() {} } });
  t.after(f.stop);
  f.account.type = 'money';
  await f.turn();
  assert.equal(f.calls.length, 0);
  assert.equal(f.actions.resume('a').ok, false);
  f.stop();
  gate.resolve();
  await new Promise(setImmediate);
  assert.equal(f.calls.length, 0);
});

test('a storage failure after successful opening retains the durable pending record and never repeats the opening automatically', async t => {
  const f = fixture();
  t.after(f.stop);
  f.respond('POST /api/open/case', () => { f.failSave(true); return ok([skin()]); });
  await f.turn();
  assert.ok(f.data().jobs.a.pending);
  assert.equal(f.data().jobs.a.opened, 0);
  f.failSave(false);
  await f.turn(60000);
  assert.equal(opens(f).length, 1);
  assert.equal(f.marks.size, 0);
});

test('failed pause/remove persistence leaves the original plan intact and returns an actionable result', t => {
  const f = fixture();
  t.after(f.stop);
  f.failSave(true);
  const before = f.data();
  for (const action of ['pause', 'remove']) {
    assert.equal(f.actions[action]('a').ok, false);
    assert.deepEqual(f.data(), before);
  }
});

test('shared catalog failure applies one backoff step, not one for every awaiting preview', async t => {
  const f = fixture(), gate = deferred();
  t.after(f.stop);
  f.respond('GET /cases/cases', () => gate.promise);
  const first = f.actions['refresh-cases'](), second = f.actions['refresh-cases']();
  gate.resolve({ kind: 'net' });
  await Promise.all([first, second]);
  assert.equal(f.data().jobs.a.failures, 1);
  assert.equal(f.data().jobs.a.notBefore - f.clock(), 30000);
});

test('changing settings invalidates a preview already in flight', async t => {
  const f = fixture({ settings: { sellMode: 'all' } }), gate = deferred();
  t.after(f.stop);
  f.respond('PATCH /api/inventory', () => gate.promise);
  const preview = f.actions.preview();
  f.settings.sellMode = 'off';
  f.changeSettings();
  gate.resolve(ok({ count: 25, cost: 30 }));
  assert.notEqual((await preview).ok, false);
  assert.equal(JSON.stringify(f.render()).includes('25 items, preview value'), false);
});

test('enrollment rejects invalid/future timestamps and replayed tickets while retaining enrollment v1', async t => {
  const f = fixture({ data: {} });
  t.after(f.stop);
  const key = 'zsb-account-setup/auto-grind-enrollment';
  for (const at of [undefined, '1000000', NaN, f.clock() + 1, f.clock() - 30001]) {
    f.shared.set(key, { id: 'a', ticket: 'synthetic-ticket', at });
    assert.equal((await f.actions['enroll-from-setup']('synthetic-ticket')).ok, false);
    assert.deepEqual(f.data(), {});
  }
  f.shared.set(key, { id: 'a', ticket: 'synthetic-ticket', at: f.clock() });
  assert.notEqual((await f.actions['enroll-from-setup']('synthetic-ticket')).ok, false);
  f.actions.remove('a');
  assert.equal((await f.actions['enroll-from-setup']('synthetic-ticket')).ok, false);
  assert.equal(f.data().jobs.a, undefined);
});

test('malformed or duplicate opened item IDs retain pending state instead of claiming progress', async t => {
  for (const drops of [[{}], [{ ...skin(), _id: 'bad' }], [skin(), skin()]]) {
    const f = fixture();
    t.after(f.stop);
    f.respond('GET /api/me', () => ok({ ...me(), caseOpenCount: drops.length }));
    f.respond('GET /api/cases', () => ok([{ _id: CASE, amount: drops.length }]));
    f.respond('POST /api/open/case', () => ok(drops));
    await f.turn();
    assert.ok(f.data().jobs.a.pending);
    assert.equal(f.data().jobs.a.opened, 0);
  }
});

test('duplicate stock rows cannot authorize a case mutation', async t => {
  const f = fixture();
  t.after(f.stop);
  f.respond('GET /api/cases', () => ok([{ _id: CASE, amount: 1 }, { _id: CASE, amount: 1 }]));
  await f.turn();
  assert.equal(f.calls.some(call => call.method !== 'GET'), false);
  assert.ok(f.data().jobs.a.notBefore);
});

test('purchase budget never rounds up cash or rounds down the requested reserve', () => {
  const catalog = [{ id: CASE, name: 'Synthetic', price: 1, rank: 1, buyable: true }];
  assert.ok(planCases(catalog, [], { ...me(), money: 0.999 }, prefs, 0).wait);
  assert.ok(planCases(catalog, [], { ...me(), money: 1 }, { ...prefs, keepCash: 0.001 }, 0).wait);
  assert.ok(planCases(catalog, [], { ...me(), money: 1 }, prefs, 0.001).wait);
  assert.ok(planCases(catalog, [], me(), { ...prefs, caseMax: 0.999 }, 0).wait);
  assert.equal(planCases(catalog, [], { ...me(), money: 1.01 }, { ...prefs, keepCash: 0.01 }, 0).count, 1);
});

test('cleanup continues past a failing wait-release callback and clears the remaining marks', async t => {
  const f = fixture(), gate = deferred();
  t.after(f.stop);
  f.ctx.accounts.busy = () => ({ what: 'Synthetic other plugin' });
  f.ctx.accounts.want = () => {};
  await f.turn();
  f.ctx.accounts.busy = () => null;
  f.ctx.accounts.want = () => { throw Error('synthetic cleanup failure'); };
  // Acquire a separate cleanup marker through another restored plan.
  const data = allData();
  data.jobs.a.bulkSale = { startedAt: f.clock(), seenActive: true, previous: 'null' };
  const second = fixture({ data });
  t.after(second.stop);
  second.ctx.shared.set = () => { throw Error('synthetic shared cleanup failure'); };
  second.respond('GET /api/queues/status', () => gate.promise);
  const running = second.turn();
  assert.doesNotThrow(f.stop);
  assert.doesNotThrow(second.stop);
  await running;
  assert.equal(second.marks.size, 0);
  gate.resolve(ok({ jobs: {} }));
});

function skillResponse(owned = [], changes = {}) {
  return { kind: 'ok', body: '<script id="__NEXT_DATA__">' + JSON.stringify({
    props: { pageProps: {
      skillmap: { name: 'Dust II', requiredRankId: 1, skills: [{
        id: 'a1', name: 'Synthetic skill', cost: 1, requiredPrevSkillId: null, rewards: ['15;10'], ...changes,
      }] },
      skillIds: owned,
    } },
  }) + '</script>' };
}

test('confirmed skill purchase survives a logging failure and records progress exactly once', async t => {
  const data = initial();
  data.jobs.a.prefs = { ...prefs, starter: 'frequency' };
  const f = fixture({ data });
  t.after(f.stop);
  let purchased = false;
  f.ctx.log = () => { throw Error('synthetic notification failure'); };
  f.respond('GET /api/me', () => ok({ ...me(), skillPoints: 1 }));
  f.respond('GET /skillmaps/de_dust_2', () => skillResponse(purchased ? ['a1'] : []));
  f.respond('POST /api/skill', () => { purchased = true; return ok({}); });
  await f.turn();
  const requests = f.calls.filter(call => call.url === '/api/skill');
  assert.equal(requests.length, 1);
  assert.ok(requests[0].job.pending);
  assert.equal(f.data().jobs.a.skills, 1);
  assert.equal(f.data().jobs.a.pending, null);
});

test('fresh skill ownership prevents a stale planned purchase', async t => {
  const data = initial();
  data.jobs.a.prefs = { ...prefs, starter: 'frequency' };
  const f = fixture({ data });
  t.after(f.stop);
  let reads = 0;
  f.respond('GET /api/me', () => ok({ ...me(), skillPoints: 1 }));
  f.respond('GET /skillmaps/de_dust_2', () => skillResponse(++reads > 1 ? ['a1'] : []));
  await f.turn();
  assert.equal(reads, 2);
  assert.equal(f.calls.some(call => call.method !== 'GET'), false);
  assert.equal(f.data().jobs.a.skills, 0);
});

test('an unconfirmed skill purchase remains pending and is never automatically repeated', async t => {
  const data = initial();
  data.jobs.a.prefs = { ...prefs, starter: 'frequency' };
  const f = fixture({ data });
  t.after(f.stop);
  f.respond('GET /api/me', () => ok({ ...me(), skillPoints: 1 }));
  f.respond('GET /skillmaps/de_dust_2', () => skillResponse());
  f.respond('POST /api/skill', () => ok({}));
  await f.turn();
  assert.ok(f.data().jobs.a.pending);
  assert.equal(f.data().jobs.a.skills, 0);
  await f.turn(60000);
  assert.equal(f.calls.filter(call => call.url === '/api/skill').length, 1);
});

test('fractional cash reserve also applies to skill purchases', async t => {
  const data = initial();
  data.jobs.a.prefs = { ...prefs, starter: 'frequency', keepCash: 0.001 };
  const f = fixture({ data });
  t.after(f.stop);
  f.respond('GET /api/me', () => ok({ ...me(), money: 1, skillPoints: 1 }));
  f.respond('GET /skillmaps/de_dust_2', () => skillResponse());
  await f.turn();
  assert.equal(f.calls.some(call => call.url === '/api/skill'), false);
});

test('case-choice UI failures cannot block a valid case operation', async t => {
  const f = fixture();
  t.after(f.stop);
  f.ctx.settings.setOptions = () => { throw Error('synthetic settings UI failure'); };
  await f.turn();
  assert.equal(f.data().jobs.a.opened, 1);
  assert.equal(f.data().jobs.a.pending, null);
});

test('skill planning respects prerequisite points, unlocked maps and cycle detection', () => {
  const account = { ...me(), skillPoints: 2 };
  const stage = milestoneOf(account);
  const tree = skillMap(skillResponse().body, 'a');
  tree.skills.set('a2', { id: 'a2', name: 'Goal', cost: 10, parent: 'a1', map: 'Dust II', frequency: 20, price: 0 });
  const maps = new Map([['a', tree]]);
  const custom = { ...prefs, starter: 'custom', starterIds: ['a2'] };
  assert.equal(nextSkill(stage, custom, maps, account).skill.id, 'a1');
  assert.equal(nextSkill(stage, custom, maps, { ...account, skillPoints: 1 }), null);
  tree.owned.add('a1');
  assert.equal(nextSkill(stage, custom, maps, { ...account, skillPoints: 1 }).skill.id, 'a2');
  assert.deepEqual(relevantMaps(stage, { ...custom, starterIds: ['a2', 'b1'] }, account), ['a']);
  const premier = { ...account, rank: { id: 18 }, premierRating: 5000, premierRank: { id: 1 } };
  assert.equal(milestoneOf(premier).key, 'premier');
  assert.equal(relevantMaps(milestoneOf(premier), { ...prefs, premier: 'frequency' }, premier).includes('f'), false);
  tree.owned.clear();
  tree.skills.get('a1').parent = 'a2';
  assert.throws(() => nextSkill(stage, custom, maps, account), /prerequisite/);
});

test('preview and refresh attempts during a server wait never extend the saved wait', async t => {
  const f = fixture();
  t.after(f.stop);
  f.respond('GET /api/me', () => ({ kind: 'rate', retryAfter: 120 }));
  await f.turn();
  const before = f.data();
  const count = f.calls.length;
  for (const name of ['preview', 'refresh-cases']) assert.equal((await f.actions[name]()).ok, false);
  assert.deepEqual(f.data(), before);
  assert.equal(f.calls.length, count);
});

test('concurrent enrollment cannot replace a plan while its Hub start is pending', async t => {
  const gate = deferred();
  let starts = 0;
  const f = fixture({ controls: { start: () => { starts++; return gate.promise; }, auto() {} } });
  t.after(f.stop);
  f.account.running = false;
  const first = f.actions.enroll();
  f.settings.target = 9000;
  assert.equal((await f.actions.enroll()).ok, false);
  assert.equal(f.actions.remove('a').ok, false);
  assert.equal(starts, 1);
  assert.equal(f.data().jobs.a.prefs.target, 5000);
  f.account.running = true;
  await f.turn();
  assert.equal(f.calls.length, 0);
  gate.resolve();
  assert.notEqual((await first).ok, false);
  await f.turn();
  assert.equal(opens(f).length, 1);
});

test('numeric rank reports obey the Premier target and missing/invalid rating never starts opening', async t => {
  for (const report of [
    { rank: 18, premierRating: 5000 },
    { rank: { id: 18 }, premierRating: null },
    { rank: { id: 18 }, premierRating: '5000' },
    { rank: { id: '18' }, premierRating: 5000 },
  ]) {
    const f = fixture();
    t.after(f.stop);
    f.respond('GET /api/me', () => ok({ ...me(), ...report }));
    await f.turn();
    assert.equal(f.calls.some(call => call.method !== 'GET'), false);
    assert.equal(opens(f).length, 0);
  }
});

test('irrelevant malformed effect entries do not stop otherwise valid progress', async t => {
  const f = fixture();
  t.after(f.stop);
  f.respond('GET /api/me', () => ok({ ...me(), activeSpecialEffects: [null, {}, false] }));
  await f.turn();
  assert.equal(f.data().jobs.a.opened, 1);
});
