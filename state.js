'use strict';

const { MILESTONES, cash, whole, itemId, customIds } = require('./planning');

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const timestamp = value => whole(value) && value <= 8.64e15;

function validatePreferences(prefs) {
  if (!object(prefs) || !['off', 'common', 'all'].includes(prefs.sellMode ?? 'common') ||
      (prefs.case !== 'cheapest' && !itemId(prefs.case)) ||
      typeof prefs.continueOpening !== 'boolean') throw Error('Check the saved case and inventory settings.');
  for (const key of ['caseMax', 'target', 'keepCash', 'sellMax']) {
    if (!cash(prefs[key])) throw Error('Check the amount entered for ' + key + '.');
  }
  for (const { key } of MILESTONES) {
    if (!['frequency', 'value', 'custom', 'skip'].includes(prefs[key])) throw Error('Choose a skill mode for ' + key + '.');
    if (prefs[key] === 'custom') {
      const ids = prefs[key + 'Ids'];
      if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string') ||
          customIds(ids.join(',')).join(',') !== ids.join(',')) throw Error('Check the saved skill IDs for ' + key + '.');
    }
  }
}

function loadState(value) {
  if (!object(value)) throw Error('Saved Auto Grind data is invalid.');
  const jobs = value.jobs === undefined ? {} : value.jobs;
  if (!object(jobs)) throw Error('Saved Auto Grind plans are invalid.');
  for (const [id, job] of Object.entries(jobs)) {
    if (!id || !object(job) || !whole(job.opened) || !whole(job.skills) || !cash(job.spent) ||
        typeof job.paused !== 'boolean') throw Error('A saved Auto Grind plan is invalid.');
    validatePreferences(job.prefs);
    if (job.saleQueue !== undefined && (!Array.isArray(job.saleQueue) || job.saleQueue.some(id => !itemId(id)))) {
      throw Error('A saved sale queue is invalid.');
    }
    if (job.pending != null && (!object(job.pending) || typeof job.pending.label !== 'string')) {
      throw Error('A saved pending operation is invalid.');
    }
    for (const key of ['notBefore', 'cleanAfter']) {
      if (job[key] !== undefined && !timestamp(job[key])) throw Error('A saved wait timestamp is invalid.');
    }
    if (job.failures !== undefined && !whole(job.failures)) throw Error('A saved retry counter is invalid.');
    if (job.bulkSale != null && (!object(job.bulkSale) || !timestamp(job.bulkSale.startedAt) ||
        typeof job.bulkSale.previous !== 'string' || typeof job.bulkSale.seenActive !== 'boolean' ||
        (job.bulkSale.lastVerifyAt !== undefined && !timestamp(job.bulkSale.lastVerifyAt)))) {
      throw Error('A saved inventory cleanup is invalid.');
    }
  }
  return { data: value, jobs: { ...jobs } };
}

module.exports = { loadState, validatePreferences };
