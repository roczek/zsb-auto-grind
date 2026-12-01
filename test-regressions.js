'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { retryDelay, cheapDropIds } = require('./site');
const { planCases, parseCatalog } = require('./planning');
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

function fixture({ data = initial(), settings = {}, version = '1.2.33', now = 1_000_000, compatible = true } = {}) {
  let tick, tab, persist = structuredClone(data), failSave = false;
  const actions = {}, calls = [], overrides = new Map(), shared = new Map(), marks = new Map();
  const values = { ...prefs, ...settings };
  const account = { id: 'a', name: 'Test account', type: 'auto', running: true, healthy: true };
  const ctx = {
    coreVersion: version, stopping: false,
    data: {
      get: () => structuredClone(persist),
      set: value => {
        if (failSave) throw Error('simulated storage failure');
        persist = structuredClone(value);
      },
    },
    settings: { get: key => values[key], setOptions() {}, onChange() {} },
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
      : require(name),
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
  for (let n = 0; n < 40 && !f.calls.some(call => call.url === '/api/open/case'); n++) await Promise.resolve();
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
  for (let n = 0; n < 40 && !f.calls.some(call => call.url === '/skillmaps/de_dust_2'); n++) await Promise.resolve();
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
  for (let n = 0; n < 40 && !f.calls.some(call => call.url === '/api/open/case'); n++) await Promise.resolve();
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
  await assert.rejects(f.turn(), /storage failure/);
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
  for (let n = 0; n < 40 && !sales(f).length; n++) await Promise.resolve();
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
  await assert.rejects(f.turn(), /storage failure/);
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
