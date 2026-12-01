'use strict';

const { MAPS, itemId, pageData, parseCatalog, skillMap, whole, cash } = require('./planning');

const TIMEOUT = 15_000;
const inventorySale = () => ({
  type: 'filter', currency: 'money',
  filters: { favoriteSkinsFilter: 'none', showStickers: true, showUpgradedSkins: true },
});

// Normalize documented fields so object-key order cannot make an old result
// look like a different job. The endpoint does not expose job IDs.
function saleStatusOf(status) {
  if (status === null) return null;
  if (status && typeof status === 'object' && !Array.isArray(status)) {
    if (status.state === 'queued' && whole(status.position) && whole(status.total)) {
      return { state: 'queued', position: status.position, total: status.total };
    }
    if (status.state === 'running') {
      const p = status.progress;
      if (p === null) return { state: 'running', progress: null };
      if (p && whole(p.sold) && whole(p.total) && cash(p.value)) {
        return { state: 'running', progress: { sold: p.sold, total: p.total, value: p.value } };
      }
    }
    if (status.state === 'done' && whole(status.count) && cash(status.value) &&
        (status.currency == null || ['money', 'tokens'].includes(status.currency))) {
      return { state: 'done', count: status.count, value: status.value, ...(status.currency == null ? {} : { currency: status.currency }) };
    }
    if (status.state === 'failed' && typeof status.error === 'string') return { state: 'failed', error: status.error };
  }
  throw Error('Could not verify inventory cleanup status.');
}

function retryDelay(result, failures = 0) {
  const seconds = Number(result?.retryAfter);
  if (result?.retryAfter != null && Number.isFinite(seconds) && seconds >= 0) {
    // Due timestamps are used instead of long setTimeout calls. Never shorten
    // the server's minimum wait; bound only at JavaScript's timestamp range.
    return Math.max(1000, Math.min(8e15, seconds * 1000 + 250));
  }
  return Math.min(900_000, 30_000 * 2 ** Math.min(5, Math.max(0, failures)));
}

class SiteError extends Error {
  constructor(result) {
    super('Case Clicker is ' + (result?.kind === 'rate' ? 'limiting requests.' : 'unavailable on this account’s route.'));
    this.result = result;
    this.retryMs = retryDelay(result);
  }
}

function routedSite(ctx, id, request = (path, options) => ctx.request(id, path, options)) {
  async function read(path) {
    const result = await request(path, { tries: 1, timeoutMs: TIMEOUT });
    if (result?.kind !== 'ok') throw new SiteError(result);
    return result;
  }
  async function write(path, body, method = 'POST') {
    return request(path, { method, body, tries: 1, timeoutMs: TIMEOUT });
  }
  return {
    me: async () => (await read('/api/me')).json,
    stock: async () => {
      const stock = (await read('/api/cases')).json;
      if (!Array.isArray(stock) || stock.some(row => !itemId(row?._id) || !whole(row.amount)) ||
          new Set(stock.map(row => row._id)).size !== stock.length) {
        throw Error('Could not verify case stock.');
      }
      return stock;
    },
    async catalog() {
      const page = pageData((await read('/cases/cases')).body);
      if (page.props?.pageProps?.cases) return parseCatalog(page.props);
      if (!/^[\w-]{1,64}$/.test(page.buildId || '')) throw Error('Could not read the case catalog.');
      const data = await read('/_next/data/' + page.buildId + '/en/cases/cases.json?cases=cases');
      return parseCatalog(data.json);
    },
    map: async prefix => skillMap((await read('/skillmaps/' + encodeURIComponent(MAPS[prefix].path))).body, prefix),
    skill: skill => write('/api/skill', { mapName: skill.map, skillId: skill.id }),
    buy: plan => write('/api/cases', { id: plan.item.id, type: 'case', amount: plan.count }),
    open: plan => write('/api/open/case', {
      id: plan.item.id, quickOpen: true, count: plan.count,
      useEventTickets: false, caseOpenMultiplier: 1, autoOpen: false,
    }),
    async recentSkins() {
      const data = (await read('/api/inventory?page=1&sort=true')).json;
      if (!Array.isArray(data?.skins) || data.skins.length > 100 ||
          data.skins.some(item => !itemId(item?._id))) {
        throw Error('Could not verify recent inventory items.');
      }
      return data.skins;
    },
    sell: id => write('/api/inventory', { id }, 'DELETE'),
    async previewInventorySale() {
      const result = await write('/api/inventory', inventorySale(), 'PATCH');
      if (result?.kind !== 'ok') throw new SiteError(result);
      if (!whole(result.json?.count) || !cash(result.json?.cost)) throw Error('Could not verify inventory sale preview.');
      return result.json;
    },
    async sellInventory() {
      const result = await write('/api/inventory', inventorySale(), 'DELETE');
      if (result?.kind === 'ok' && result.status === 202 && result.json?.message === 'queued') {
        return { ...result, json: { ...result.json, status: saleStatusOf(result.json.status) } };
      }
      return result;
    },
    async saleStatus() {
      const data = (await read('/api/queues/status')).json;
      if (!data?.jobs || typeof data.jobs !== 'object' || Array.isArray(data.jobs)) throw Error('Could not verify inventory cleanup queue.');
      return saleStatusOf(Object.hasOwn(data.jobs, 'bulk-sell') ? data.jobs['bulk-sell'] : null);
    },
  };
}

function cheapDropIds(drops, max) {
  if (!Array.isArray(drops) || max <= 0) return [];
  return [...new Set(drops.filter(item => itemId(item?._id) &&
    (item.rarity === 'Mil-Spec Grade' || item.rarity === 'Mil-Spec') &&
    Number.isFinite(item.price) && item.price > 0 && item.price <= max &&
    Number.isFinite(item.float) && item.float >= 0.01 && item.float <= 0.85 &&
    !item.isFavorite && !item.patternName && !item.pattern?.name &&
    !item.isStatTrak && !item.statTrak && !item.isSouvenir && !item.souvenir &&
    (!item.stickers || (Array.isArray(item.stickers) && !item.stickers.some(Boolean))) &&
    !item.appliedKeychain && !item.event).map(item => item._id))];
}

const refused = result => result?.kind === 'api' && [400, 403, 404, 422].includes(result.status);

module.exports = { routedSite, SiteError, cheapDropIds, refused, retryDelay };
