'use strict';

const { hubControls } = require('./hub');
const {
  MILESTONES, cash, whole, itemId, milestoneOf, customIds, relevantMaps, nextSkill, planCases,
} = require('./planning');
const { routedSite, cheapDropIds, refused, retryDelay } = require('./site');
const { guard } = require('./compatibility');
const { createOperations, safely } = require('./operations');
const { loadState, validatePreferences } = require('./state');

const CASE_OPTIONS = ['case', 'caseMax', 'target', 'continueOpening', 'keepCash', 'sellMode', 'sellMax'];
const DEFAULT_CASE = { value: 'cheapest', label: 'Cheapest unlocked weapon case' };
const SHOP_TTL = 5 * 60_000;
const MAP_TTL = 2 * 60_000;
const money = value => '$' + value.toLocaleString('en-US', { maximumFractionDigits: 2 });
const number = value => value.toLocaleString('en-US');
const saleMode = prefs => prefs.sellMode ?? 'common';
const success = message => ({ message });
const fail = error => ({ ok: false, error });
let cleanup;

function run(ctx, hub, compatibility = null) {
  let saved, jobs;
  try { ({ data: saved, jobs } = loadState(ctx.data.get())); }
  catch {
    ctx.panel.tab('Auto Grind', () => ({ blocks: [
      ...(compatibility ? [{ type: 'notice', text: compatibility.summary }, compatibility.button] : []),
      { type: 'notice', text: 'Could not read valid Auto Grind plans. Restore the plugin data from a valid backup, then re-enable Auto Grind. Saved data has not been overwritten.' },
    ] }));
    return () => {};
  }
  let stopped = false;
  let catalog = [];
  let catalogAt = 0;
  let catalogFlight;
  let working = null;
  let preview = null;
  const due = new Map();
  const views = new Map();
  const mapsByAccount = new Map();
  const waiting = new Set();
  const cooldowns = new Map();
  const cleanupAt = new Map();
  const marks = new Set();
  const failures = new Map();
  const tickets = new Map();
  const enrolling = new Set();
  let previewVersion = 0;
  const isStopped = () => stopped || ctx.stopping;
  function setMark(id, value) {
    ctx.accounts.setBusy(id, value);
    if (value) marks.add(id);
    else marks.delete(id);
  }
  const operations = createOperations({
    stopped: isStopped,
    onIdle(id) {
      if (working !== id && !jobs[id]?.bulkSale && marks.has(id)) setMark(id, null);
    },
  });
  const site = id => routedSite(ctx, id, (path, options) =>
    operations.run(id, () => {
      if (!ctx.accounts.get(id)?.healthy) throw Error('Waiting for healthy Hub clicking.');
      return ctx.request(id, path, options);
    }));
  const setting = key => ctx.settings.get(key);
  const chosen = () => setting('account');
  const removed = id => !Object.hasOwn(jobs, id) || !ctx.accounts.get(id);
  const paused = job => !!(job.paused || job.pending);
  const active = (id, job) => !stopped && !ctx.stopping && !removed(id) && jobs[id] === job && !job.paused;

  function writeJob(id, job) {
    const next = { ...jobs };
    if (job) next[id] = job;
    else delete next[id];
    const data = { ...saved, jobs: next };
    ctx.data.set(data);
    saved = data;
    jobs = next;
    if (views.has(id)) views.get(id).storageError = false;
  }

  function retryAt(id) {
    return Math.max(cooldowns.get(id) || 0, jobs[id]?.notBefore || 0);
  }

  function postpone(id, result, status, cause = result) {
    if (stopped || ctx.stopping) return;
    const previous = failures.get(id);
    if (cause && previous?.cause === cause) return;
    failures.set(id, { cause });
    const job = jobs[id];
    const at = Math.max(retryAt(id), Date.now() + retryDelay(result, job?.failures || 0));
    cooldowns.set(id, at);
    due.set(id, at);
    let storageError = false;
    if (job) {
      try { writeJob(id, { ...job, notBefore: at, failures: Math.min(6, (job.failures || 0) + 1) }); }
      catch {
        storageError = true;
        status = 'Could not save Auto Grind state. Waiting before retrying; any pending change still needs review.';
      }
    }
    updateView(id, { status, storageError });
  }

  function checkCooldown(id) {
    if (isStopped()) throw Error('Auto Grind stopped.');
    if (operations.blocked(id)) throw Error('Waiting for the previous Hub operation to finish.');
    if (retryAt(id) > Date.now()) throw Error('Waiting for the site until ' + new Date(retryAt(id)).toLocaleTimeString() + '.');
  }

  function releaseWant(id) {
    if (waiting.has(id)) {
      ctx.accounts.want?.(id, null);
      waiting.delete(id);
    }
  }

  function options() {
    const values = Object.fromEntries(CASE_OPTIONS.map(key => [key, setting(key)]));
    values.sellMode = saleMode(values);
    if (!['off', 'common', 'all'].includes(values.sellMode)) throw Error('Choose an inventory selling mode.');
    if (values.case !== 'cheapest' && !itemId(values.case)) throw Error('Choose a case from the case catalog.');
    for (const key of ['caseMax', 'target', 'keepCash', 'sellMax']) {
      if (!cash(values[key])) throw Error('Check the amount entered for ' + key + '.');
    }
    values.target = Math.floor(values.target);
    for (const { key } of MILESTONES) {
      const mode = values[key] = setting(key);
      if (mode === 'custom') values[key + 'Ids'] = customIds(setting(key + 'Ids'));
    }
    validatePreferences(values);
    return values;
  }

  async function getCatalog(api, refresh = false) {
    if (catalogFlight) return catalogFlight;
    if (refresh || Date.now() - catalogAt >= SHOP_TTL || !catalog.length) {
      catalogFlight = (async () => {
        const items = await api.catalog();
        if (isStopped()) throw Error('Auto Grind stopped.');
        if (!items.length) throw Error('No weapon cases were found in the catalog.');
        catalog = items;
        catalogAt = Date.now();
        safely(() => ctx.settings.setOptions('case', [DEFAULT_CASE, ...items.map(item => ({
          value: item.id, label: item.name + ' · ' + money(item.price) + (item.buyable ? '' : ' · owned only'),
        }))]));
        return items;
      })().finally(() => { catalogFlight = null; });
      return catalogFlight;
    }
    return catalog;
  }

  function updateView(id, changes) {
    if (isStopped()) return;
    views.set(id, { ...views.get(id), ...changes });
  }

  function rememberProgress(id, me, stage) {
    const boost = Array.isArray(me.activeSpecialEffects) && me.activeSpecialEffects.find(item =>
      item?.name === 'Big Click Boost' && Date.parse(item.activeTill) > Date.now());
    updateView(id, {
      rank: me.rank?.name || stage.label, rating: cash(me.premierRating) ? me.premierRating : null,
      stage: stage.label, boostEnd: boost ? Date.parse(boost.activeTill) : null,
    });
  }

  async function readSkill(id, api, stage, prefs, me) {
    const prefixes = relevantMaps(stage, prefs, me);
    if (!whole(me.skillPoints) || !me.skillPoints || !prefixes.length) return null;
    const stamp = JSON.stringify([prefixes, me.skillPoints, me.rank?.id, me.premierRank?.id]);
    let cache = mapsByAccount.get(id);
    if (!cache || cache.stamp !== stamp || Date.now() - cache.at >= MAP_TTL) {
      cache = { stamp, at: Date.now(), maps: null };
      mapsByAccount.set(id, cache);
      cache.promise = (async () => {
        const maps = new Map();
        for (const prefix of prefixes) maps.set(prefix, await api.map(prefix));
        cache.maps = maps;
        cache.at = Date.now();
      })().catch(error => {
        if (mapsByAccount.get(id) === cache) mapsByAccount.delete(id);
        throw error;
      });
    }
    await cache.promise;
    return nextSkill(stage, prefs, cache.maps, me);
  }

  async function enroll(id, applySettings = false) {
    if (isStopped() || typeof id !== 'string' || !ctx.accounts.get(id)) return fail('Choose an account in Hub.');
    if (working === id || enrolling.has(id) || operations.blocked(id)) return fail('Wait for the current batch or Hub operation to finish.');
    const current = Object.hasOwn(jobs, id) ? jobs[id] : null;
    if (current?.bulkSale) return fail('Wait for the inventory cleanup to finish before changing its plan.');
    if (current && !applySettings && !paused(current)) return success('Auto Grind is already active for this account.');
    if (current && paused(current)) return fail('Review this account in Auto Grind and choose Resume.');
    enrolling.add(id);
    try {
      try {
        const prefs = options();
        writeJob(id, {
          opened: 0, spent: 0, skills: 0, saleQueue: [], ...current, prefs, paused: false, pending: null,
          ...(current && saleMode(current.prefs) !== prefs.sellMode ? { saleQueue: [] } : {}),
        });
      } catch (error) {
        return fail(error?.message || 'Could not save this plan.');
      }
      due.set(id, 0);
      mapsByAccount.delete(id);
      cleanupAt.delete(id);
      const account = ctx.accounts.get(id);
      if (!account) return fail('This account is no longer in Hub.');
      updateView(id, { status: account.running ? 'Starting Auto Grind…' : 'Waiting for Hub clicking.' });
      if (applySettings && !account.running) {
        try { await operations.run(id, () => hub.start(id), 15000); }
        catch (error) { updateView(id, { status: (error?.message || 'Hub could not start this account.') + ' Start the account in Hub when ready.' }); }
      }
      if (isStopped()) return fail('Auto Grind stopped.');
      return success('Auto Grind enabled for ' + account.name + (ctx.accounts.get(id)?.running ? '.' : ' · queued until Hub starts it.'));
    } finally { enrolling.delete(id); }
  }

  // Record a single write before sending it. An interrupted or ambiguous change is held for review.
  async function change(id, job, pending, send, settle) {
    if (!active(id, job) || retryAt(id) > Date.now() || !ctx.accounts.get(id)?.healthy || ctx.accounts.busy(id) || ctx.accounts.wanted?.(id)) return false;
    const inFlight = { ...job, pending };
    writeJob(id, inFlight);
    const result = await send();
    if (stopped || ctx.stopping) return false;
    if (result?.kind === 'rate' || refused(result) ||
        (pending.kind === 'bulk-sell' && result?.kind === 'api' && result.status === 409)) {
      writeJob(id, job);
      if (result.kind === 'rate') {
        postpone(id, result, 'Waiting for the site’s rate limit.');
      } else {
        postpone(id, result, pending.label + ' refused by the site · HTTP ' + result.status);
        catalogAt = 0;
        mapsByAccount.delete(id);
      }
      return false;
    }
    if (result?.kind !== 'ok') {
      postpone(id, result, 'Check outcome before resuming · ' + pending.label);
      return false;
    }
    const completed = await settle(result);
    if (stopped || ctx.stopping) return false;
    if (!completed) {
      updateView(id, { status: 'Check outcome before resuming · ' + pending.label });
      return false;
    }
    // A concurrent read (e.g. Preview) may have received a later server wait.
    // Completing this write must not erase that wait.
    const notBefore = retryAt(id) > Date.now() ? retryAt(id) : 0;
    writeJob(id, { ...job, ...completed, pending: null, failures: notBefore ? jobs[id]?.failures || 0 : 0, notBefore });
    if (!notBefore) cooldowns.delete(id);
    return true;
  }

  async function monitorCleanup(id, job, api) {
    const status = await api.saleStatus();
    if (stopped || ctx.stopping || jobs[id] !== job) return;
    const state = status?.state;
    if (state === 'queued' || state === 'running') {
      if (!job.bulkSale.seenActive) writeJob(id, { ...job, bulkSale: { ...job.bulkSale, seenActive: true } });
      updateView(id, { status: 'Inventory cleanup ' + state + '. Waiting for the site.' });
      return;
    }
    const freshResult = JSON.stringify(status) !== job.bulkSale.previous;
    if (state === 'failed' && (job.bulkSale.seenActive || freshResult)) {
      writeJob(id, { ...job, bulkSale: null, pending: { kind: 'bulk-sell', label: 'Inventory cleanup failed; check inventory' } });
      return;
    }
    let finished = state === 'done' && (job.bulkSale.seenActive || freshResult);
    // Stored queue results have no job ID. An unchanged older result is not
    // proof of completion; a fresh, empty inventory preview is sufficient.
    if (!finished && Date.now() - (job.bulkSale.lastVerifyAt || job.bulkSale.startedAt) >= 30_000) {
      const preview = await api.previewInventorySale();
      if (stopped || ctx.stopping || jobs[id] !== job) return;
      finished = preview.count === 0;
      if (!finished) {
        writeJob(id, { ...job, bulkSale: { ...job.bulkSale, lastVerifyAt: Date.now() } });
        job = jobs[id];
      }
    }
    if (finished) {
      writeJob(id, { ...job, bulkSale: null, saleQueue: [] });
      cleanupAt.delete(id);
      updateView(id, { status: 'Inventory cleanup finished. Checking remaining items next.' });
    } else if (Date.now() - job.bulkSale.startedAt >= 120_000) {
      writeJob(id, { ...job, bulkSale: null, pending: { kind: 'bulk-sell', label: 'Inventory cleanup outcome unknown; check inventory' } });
    } else {
      updateView(id, { status: 'Waiting for inventory cleanup confirmation.' });
    }
  }

  async function cleanInventory(id, job, api) {
    if (Date.now() < Math.max(cleanupAt.get(id) || 0, job.cleanAfter || 0)) return false;
    const status = await api.saleStatus();
    if (!active(id, job)) return true;
    if (status?.state === 'queued' || status?.state === 'running') {
      writeJob(id, { ...job, bulkSale: { startedAt: Date.now(), seenActive: true, previous: JSON.stringify(status) } });
      updateView(id, { status: 'Waiting for the existing inventory cleanup.' });
      return true;
    }
    const preview = await api.previewInventorySale();
    if (!active(id, job)) return true;
    if (!preview.count) {
      cleanupAt.set(id, Date.now() + 30_000);
      return false;
    }
    const queued = await change(id, job, { kind: 'bulk-sell', label: 'Clean ' + number(preview.count) + ' non-favorite inventory items' },
      () => api.sellInventory(), result => {
        if (result.status !== 202 || result.json?.message !== 'queued') return null;
        return {
          saleQueue: [], cleanAfter: Date.now() + 15_000,
          bulkSale: {
            startedAt: Date.now(), previous: JSON.stringify(status),
            seenActive: ['queued', 'running'].includes(result.json.status?.state),
          },
        };
      });
    if (queued) updateView(id, { status: 'Inventory cleanup queued · ' + number(preview.count) + ' items in preview.' });
    return true;
  }

  async function advance(id, job) {
    const prefs = job.prefs;
    const api = site(id);
    // Pausing stops new actions, but an already accepted background sale must
    // still be monitored so other plugins know when the account is released.
    if (job.bulkSale) return monitorCleanup(id, job, api);
    const account = ctx.accounts.get(id);
    if (account.type !== 'auto') await operations.run(id, () => hub.auto(id), 15000);
    if (!active(id, job)) return;
    if (saleMode(prefs) === 'all' && await cleanInventory(id, job, api)) return;
    if (!active(id, job)) return;
    // Finish one queued sale per turn, giving other accounts a chance to run.
    if (saleMode(prefs) !== 'all' && job.saleQueue?.length) {
      const drop = job.saleQueue[0];
      const skins = await api.recentSkins();
      if (!active(id, job)) return;
      const fresh = skins.find(item => item._id === drop);
      if (saleMode(prefs) === 'off' || !fresh || !cheapDropIds([fresh], prefs.sellMax).includes(drop)) {
        writeJob(id, { ...job, saleQueue: job.saleQueue.slice(1) });
        updateView(id, { status: 'Skipped sale: item is no longer eligible or not in recent inventory.' });
        return;
      }
      const sold = await change(id, job, { kind: 'sell', id: drop, label: 'Sell drop ' + drop },
        () => api.sell(drop), () => ({ saleQueue: job.saleQueue.slice(1) }));
      if (sold) updateView(id, { status: 'Sold one eligible drop.' });
      return;
    }
    const me = await api.me();
    const stage = me && milestoneOf(me);
    if (!stage || !cash(me.money) || !whole(me.skillPoints) ||
        ((me.rank?.id ?? me.rank) >= 18 && !cash(me.premierRating))) throw Error('Waiting for verified rank, Premier rating, cash and skill points.');
    rememberProgress(id, me, stage);
    const targetReached = cash(me.premierRating) && me.premierRating >= prefs.target && (me.rank?.id ?? me.rank) >= 18;
    const next = await readSkill(id, api, stage, prefs, me);
    const reserve = next?.skill.cost ?? 0;
    updateView(id, { reserve, next: next?.skill, goal: next?.goal });
    if (!active(id, job)) return;

    if (next && Math.floor(me.money * 100 + 1e-7) >= Math.ceil((reserve + prefs.keepCash) * 100 - 1e-7)) {
      const { skill } = next;
      const prefix = skill.id[0];
      const fresh = await api.map(prefix);
      const node = fresh.skills.get(skill.id);
      if (!node || node.cost !== skill.cost || node.parent !== skill.parent ||
        (fresh.rank && (me.rank?.id ?? me.rank) < fresh.rank) ||
        (fresh.premier && !((me.premierRank?.id ?? me.premierRank) >= fresh.premier)) ||
        fresh.owned.has(skill.id) || (node.parent && !fresh.owned.has(node.parent))) {
        mapsByAccount.delete(id);
        updateView(id, { status: 'Refreshing skill ownership and prices.' });
        return;
      }
      updateView(id, { status: 'Buying ' + skill.name + '…' });
      await change(id, job, { label: 'Skill ' + skill.id }, () => api.skill(skill), async () => {
        const refreshed = await api.map(prefix);
        if (!refreshed.owned.has(skill.id)) return null;
        mapsByAccount.delete(id);
        updateView(id, { status: 'Bought ' + skill.map + ' · ' + skill.name, reserve: 0, next: null });
        safely(() => ctx.log('Applied ' + skill.map + ' · ' + skill.name + ' (' + skill.id + ')', 'ok', id));
        return { skills: job.skills + 1 };
      });
      return;
    }

    if (targetReached && !prefs.continueOpening) {
      due.set(id, Date.now() + 60_000);
      updateView(id, { status: next ? 'Target reached · saving for the next skill' : 'Target reached · Hub Auto continues' });
      return;
    }

    const shop = await getCatalog(api);
    const stock = await api.stock();
    const plan = planCases(shop, stock, me, prefs, reserve);
    if (plan.wait) {
      due.set(id, Date.now() + 30_000);
      const selling = saleMode(prefs) === 'all' ? 'ALL non-favorites cleanup enabled.'
        : saleMode(prefs) === 'off' || !prefs.sellMax ? 'Selling is disabled in this saved plan.'
          : 'Common mode only sells eligible new drops; use ALL mode to clean existing inventory.';
      updateView(id, { status: plan.wait + (plan.wait === 'Inventory needs space.' ? ' ' + selling : '') });
      return;
    }
    const { item, count } = plan;
    updateView(id, { status: (plan.kind === 'buy' ? 'Buying ' : 'Opening ') + number(count) + ' × ' + item.name });
    if (plan.kind === 'buy') {
      await change(id, job, { label: 'Buy ' + number(count) + ' × ' + item.name }, () => api.buy(plan),
        result => result?.kind === 'ok' ? { spent: Math.round((job.spent + plan.cost) * 100) / 100 } : null);
      return;
    }

    const opened = await change(id, job, { label: 'Open ' + number(count) + ' × ' + item.name }, () => api.open(plan),
      result => {
        if (result?.kind !== 'ok') return null;
        const drops = Array.isArray(result.json) ? result.json : result.json?.openedSkins;
        if (!Array.isArray(drops) || drops.length !== count || drops.some(drop => !itemId(drop?._id)) ||
            new Set(drops.map(drop => drop._id)).size !== count) return null;
        return { opened: job.opened + drops.length, saleQueue: saleMode(prefs) === 'common' ? cheapDropIds(drops, prefs.sellMax) : [] };
      });
    if (!opened) return;
    if (saleMode(prefs) === 'all') cleanupAt.set(id, Math.min(cleanupAt.get(id) ?? Infinity, Date.now() + 7_000));
    updateView(id, { status: 'Opened ' + number(count) + ' × ' + item.name });
  }

  async function tick() {
    if (working || stopped || ctx.stopping) return;
    for (const id of waiting) {
      if (removed(id) || paused(jobs[id]) || !ctx.accounts.get(id)?.running) safely(() => releaseWant(id));
    }
    for (const id of marks) {
      if (!ctx.accounts.get(id)) safely(() => setMark(id, null));
    }
    const now = Date.now();
    const ids = Object.keys(jobs).filter(id => (!paused(jobs[id]) || jobs[id].bulkSale) && ctx.accounts.get(id)?.running &&
      !enrolling.has(id) && !operations.blocked(id) && Math.max(due.get(id) || 0, retryAt(id)) <= now);
    const id = ids.sort((a, b) => (due.get(a) || 0) - (due.get(b) || 0))[0];
    if (!id) return;
    const job = jobs[id];
    due.set(id, now + 5_000);
    if (!ctx.accounts.get(id)?.healthy) {
      safely(() => releaseWant(id));
      updateView(id, { status: 'Waiting for healthy Hub clicking.' });
      return;
    }
    const busy = ctx.accounts.busy(id);
    const wanted = ctx.accounts.wanted?.(id);
    if ((busy || wanted) && !job.bulkSale) {
      if (busy && !wanted && !waiting.has(id) && ctx.accounts.want) {
        ctx.accounts.want(id, 'Auto Grind');
        waiting.add(id);
      }
      updateView(id, { status: 'Waiting for ' + (busy || wanted).what });
      return;
    }
    safely(() => releaseWant(id));
    working = id;
    try {
      setMark(id, 'Auto Grind');
      await advance(id, job);
    } catch (error) {
      if (!stopped && !ctx.stopping) postpone(id, error?.result, error?.message || 'Auto Grind could not complete this check.', error);
    } finally {
      if (!isStopped()) safely(() => setMark(id, jobs[id]?.bulkSale ? 'Auto Grind inventory cleanup'
        : operations.blocked(id) ? 'Auto Grind awaiting Hub operation' : null));
      working = null;
    }
  }

  function toggle(id, action) {
    if (isStopped()) return fail('Auto Grind stopped.');
    if (typeof id !== 'string' || !Object.hasOwn(jobs, id)) return fail('This account has no Auto Grind plan.');
    if (working === id || enrolling.has(id) || operations.blocked(id)) return fail('Wait for the current batch or Hub operation to finish.');
    const job = jobs[id];
    if (action === 'remove' && job.bulkSale) return fail('Wait for the inventory cleanup to finish before removing its plan.');
    try {
      if (action === 'remove') writeJob(id, null);
      else writeJob(id, { ...job, paused: action === 'pause', pending: action === 'resume' ? null : job.pending });
    } catch { return fail('Could not save this plan change. Try again after restoring storage access.'); }
    safely(() => releaseWant(id));
    due.delete(id);
    mapsByAccount.delete(id);
    views.delete(id);
    cleanupAt.delete(id);
    failures.delete(id);
    return success(action === 'remove' ? 'Auto Grind plan removed.' : action === 'pause' ? 'Auto Grind paused.' : 'Auto Grind resumed.');
  }

  ctx.panel.action('refresh-cases', async () => {
    if (isStopped()) return fail('Auto Grind stopped.');
    const account = ctx.accounts.get(chosen())?.healthy ? ctx.accounts.get(chosen())
      : ctx.accounts.list().find(item => item.healthy);
    if (!account) return fail('Start one Hub account to load the case catalog.');
    let requested = false;
    try {
      checkCooldown(account.id);
      requested = true;
      await getCatalog(site(account.id), true);
      return success('Loaded ' + catalog.length + ' weapon cases.');
    } catch (error) {
      if (requested && !isStopped()) postpone(account.id, error?.result, error?.message || 'Could not load cases.', error);
      return fail(isStopped() ? 'Auto Grind stopped.' : error?.message || 'Could not load cases.');
    }
  });
  ctx.panel.action('preview', async () => {
    if (isStopped()) return fail('Auto Grind stopped.');
    const version = ++previewVersion;
    const account = ctx.accounts.get(chosen());
    if (!account?.healthy) return fail('Start the selected account in Hub to preview its plan.');
    let requested = false;
    try {
      checkCooldown(account.id);
      const prefs = options();
      requested = true;
      const api = site(account.id);
      if (saleMode(prefs) === 'all') {
        const sale = await api.previewInventorySale();
        const text = account.name + ' · ALL non-favorite inventory cleanup: ' + number(sale.count) +
          ' items, preview value ' + money(sale.cost) + '. No price or rarity limit. Existing items are included.';
        if (!isStopped() && version === previewVersion) preview = { id: account.id, text };
        return success(text);
      }
      const me = await api.me();
      const stage = me && milestoneOf(me);
      if (!stage || !cash(me.money) || !whole(me.skillPoints) ||
          ((me.rank?.id ?? me.rank) >= 18 && !cash(me.premierRating))) throw Error('Waiting for verified rank, Premier rating, cash and skill points.');
      const next = await readSkill(account.id, api, stage, prefs, me);
      const reserve = next?.skill.cost ?? 0;
      const reached = (me.rank?.id ?? me.rank) >= 18 && me.premierRating >= prefs.target;
      const plan = reached && !prefs.continueOpening ? { wait: 'Premier target reached.' }
        : planCases(await getCatalog(api), await api.stock(), me, prefs, reserve);
      const cases = plan.wait || ((plan.kind === 'open' ? 'Open ' : 'Buy ') + number(plan.count) + ' × ' + plan.item.name + '.');
      const skill = next ? ' Next skill: ' + next.skill.map + ' · ' + next.skill.name + ' (' + money(reserve) + ').' : '';
      const text = account.name + ' · ' + stage.label + '. ' + cases + skill;
      if (!isStopped() && version === previewVersion) preview = { id: account.id, text };
      return success(text);
    } catch (error) {
      if (requested && !isStopped()) postpone(account.id, error?.result, error?.message || 'Could not preview this plan.', error);
      return fail(isStopped() ? 'Auto Grind stopped.' : error?.message || 'Could not preview this plan.');
    }
  });
  ctx.panel.action('enroll', () => enroll(chosen(), true));
  ctx.panel.action('enroll-from-setup', async ticket => {
    if (isStopped()) return fail('Auto Grind stopped.');
    const now = Date.now();
    for (const [value, at] of tickets) if (now - at > 30_000) tickets.delete(value);
    const handoff = ctx.shared.get('zsb-account-setup/auto-grind-enrollment');
    if (typeof ticket !== 'string' || !ticket || ticket.length > 128 || tickets.has(ticket) ||
        !handoff || ticket !== handoff.ticket || !Number.isSafeInteger(handoff.at) ||
        handoff.at > now || now - handoff.at > 30_000) return fail('Account Setup enrollment expired.');
    tickets.set(ticket, handoff.at);
    try {
      const result = await enroll(handoff.id);
      if (result.ok === false) tickets.delete(ticket);
      return result;
    } catch {
      tickets.delete(ticket);
      return fail('Could not save the Auto Grind plan.');
    }
  });
  for (const action of ['pause', 'resume', 'remove']) ctx.panel.action(action, id => toggle(id, action));
  ctx.shared.set('enrollment', { version: 1 });
  ctx.on('started', id => { if (Object.hasOwn(jobs, id)) due.set(id, 0); });
  ctx.on('stopped', id => safely(() => releaseWant(id)));
  ctx.settings.onChange(() => { preview = null; previewVersion++; });
  // Restore the mark immediately, including during persisted server cooldowns.
  for (const id of Object.keys(jobs)) {
    if (jobs[id].bulkSale && ctx.accounts.get(id)) setMark(id, 'Auto Grind inventory cleanup');
  }
  ctx.every(1500, tick);

  ctx.panel.tab('Auto Grind', () => {
    const accounts = ctx.accounts.list();
    const activeCount = accounts.filter(account => Object.hasOwn(jobs, account.id) && !paused(jobs[account.id])).length;
    const blocks = [
      ...(compatibility ? [{ type: 'notice', text: compatibility.summary }, compatibility.button] : []),
      { type: 'settings', keys: ['account', 'case', 'target'] },
      { type: 'buttons', items: [
        { label: 'Load case choices', action: 'refresh-cases' },
        { label: 'Preview plan', action: 'preview' },
        {
          label: 'Enable Auto Grind / save plan', action: 'enroll', primary: true,
          confirm: setting('sellMode') === 'all'
            ? 'Save this plan? ALL mode sells existing inventory and new drops of every rarity and price, including StatTrak, Souvenir and special items. Favorites are kept.'
            : 'Set the selected account to Hub Auto and run this leveling plan? Auto Grind can spend in-game cash and skill points, open cases, and sell eligible new drops if enabled.',
        },
      ] },
      { type: 'card', id: 'limits', title: 'Case and cash settings', open: false,
        keys: ['caseMax', 'keepCash', 'sellMode', ...(setting('sellMode') === 'all' || setting('sellMode') === 'off' ? [] : ['sellMax']), 'continueOpening'] },
      {
        type: 'card', id: 'milestones', title: 'Skillmaps by milestone', open: false,
        keys: MILESTONES.flatMap(({ key }) => setting(key) === 'custom' ? [key, key + 'Ids'] : [key]),
      },
      { type: 'stats', items: [
        { label: 'Active accounts', value: activeCount },
        { label: 'Cases opened', value: number(Object.values(jobs).reduce((sum, job) => sum + job.opened, 0)) },
        { label: 'Skills applied', value: number(Object.values(jobs).reduce((sum, job) => sum + job.skills, 0)) },
      ] },
    ];
    if (preview && preview.id === chosen()) blocks.push({ type: 'notice', text: preview.text });

    const states = accounts.filter(account => Object.hasOwn(jobs, account.id)).map(account => {
      const job = jobs[account.id];
      const view = views.get(account.id) || {};
      const cached = ctx.accounts.stats(account.id);
      const rating = view.rating ?? cached?.premier;
      const status = operations.blocked(account.id) ? 'Waiting for the previous Hub operation; its outcome is not confirmed'
        : job.pending ? 'Review ' + job.pending.label
        : view.storageError ? view.status
        : job.bulkSale ? (job.paused ? 'Paused · finishing existing cleanup' : view.status || 'Monitoring inventory cleanup')
        : job.paused ? 'Paused'
        : retryAt(account.id) > Date.now() ? 'Waiting until ' + new Date(retryAt(account.id)).toLocaleTimeString()
        : !account.running ? 'Waiting for Hub clicking' : view.status || 'Queued';
      const next = view.next ? view.next.map + ' · ' + view.next.name + ' (' + view.next.id + ')' +
        (view.goal?.id && view.goal.id !== view.next.id ? ' → ' + view.goal.name : '') : '—';
      return {
        account, job, view, status, next, rating,
        rank: view.rank || cached?.rank?.name || 'Waiting for report',
      };
    });
    blocks.push({ type: 'table', columns: ['Account', 'Rank', 'Premier', 'Progress', 'Next skill', 'Reserved', 'Status', 'Control'], wrap: true,
      empty: 'Choose a Hub account and enable Auto Grind to start.',
      rows: states.map(({ account, job, view, status, next, rating, rank }) => [
        account.name, rank, (cash(rating) ? number(rating) : '—') + ' / ' + number(job.prefs.target),
        number(job.opened) + ' opened · ' + money(job.spent) + ' case spend',
        next, view.reserve ? money(view.reserve) : '—',
        status + (saleMode(job.prefs) === 'all' ? ' · sell ALL non-favorites' : '') +
          (job.saleQueue?.length ? ' · ' + job.saleQueue.length + ' queued sales' : '') +
          (view.boostEnd > Date.now() ? ' · starter boost active' : ''),
        paused(job) ? { label: 'Resume', action: 'resume', arg: account.id,
          ...(job.pending ? { confirm: 'Check this change in Case Clicker first. Resume reads fresh stock, skill ownership or recent inventory before deciding what to do next. Server wait times still apply.' } : {}) }
          : { label: 'Pause', action: 'pause', arg: account.id },
      ]) });
    const selected = states.find(row => row.account.id === chosen());
    if (selected) blocks.push({ type: 'buttons', items: [{
      label: 'Remove selected plan', action: 'remove', arg: selected.account.id, danger: true,
      confirm: 'Remove Auto Grind tracking for this account? Hub clicking continues.',
    }] });
    return { blocks };
  });
  ctx.panel.badge(id => Object.hasOwn(jobs, id) && !paused(jobs[id]) ? 'Auto Grind' : null);

  return () => {
    if (stopped) return;
    stopped = true;
    operations.stop();
    previewVersion++;
    safely(() => ctx.shared.set('enrollment', null));
    for (const id of waiting) safely(() => releaseWant(id));
    for (const id of marks) safely(() => setMark(id, null));
  };
}

module.exports = {
  start(ctx) {
    if (cleanup) { safely(cleanup); cleanup = null; }
    const electron = require('electron');
    const compatibility = guard(ctx, electron, 'auto-grind');
    if (!compatibility.ok) return;
    cleanup = run(ctx, hubControls(electron), compatibility);
  },
  stop() { cleanup?.(); cleanup = null; },
  run,
};
