'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const baseline = require('./compatibility-baseline.json');

const valueAt = (object, name) => name.split('.').reduce((value, key) => value?.[key], object);
const missing = (object, names) => names.filter(name => typeof valueAt(object, name) !== 'function');
const versionLabel = value => typeof value === 'string' && /^[\w.+-]{1,80}$/.test(value) ? value : 'unknown';

// Reads selected application source only. No require/eval of the inspected
// files, account-data reads, network requests or writes are performed here.
function inspect({ root, coreVersion, electronVersion, ctx, electron, pluginId }, readFile = fs.readFileSync, rules = baseline) {
  const issues = [];
  const profiles = rules.profiles.map(profile => ({
    ...profile, files: { ...rules.common, ...profile.files },
  }));
  const files = [...new Set(profiles.flatMap(profile => Object.keys(profile.files)))];
  const hashes = {};
  for (const file of files) {
    try { hashes[file] = createHash('sha256').update(readFile(path.join(root, file))).digest('hex'); }
    catch { hashes[file] = null; issues.push('Unreadable integration file: ' + file); }
  }
  let installedVersion;
  try { installedVersion = JSON.parse(readFile(path.join(root, 'package.json'), 'utf8')).version; }
  catch { issues.push('Cannot read Hub package version.'); }
  if (versionLabel(installedVersion) === 'unknown' || installedVersion !== coreVersion) {
    issues.push('Hub package/context version mismatch or missing version.');
  }
  const api = rules.apis[pluginId];
  if (!api) issues.push('Unknown plugin compatibility contract.');
  else {
    for (const name of missing(ctx, api.context)) issues.push('Missing Hub API: ctx.' + name);
    for (const name of missing(electron, api.electron)) issues.push('Missing Electron API: ' + name);
  }
  const match = profiles.find(profile => profile.electron === electronVersion &&
    files.every(file => hashes[file] && profile.files[file] === hashes[file]));
  if (!profiles.some(profile => profile.electron === electronVersion)) issues.push('Unreviewed Electron runtime.');
  if (!match) issues.push('No complete reviewed integration profile matches; review required.');
  const rows = files.map(file => ({
    file, hash: hashes[file],
    known: !!hashes[file] && profiles.some(profile => profile.files[file] === hashes[file]),
  }));
  return {
    ok: issues.length === 0, pluginId, hub: versionLabel(coreVersion),
    electron: versionLabel(electronVersion), profile: match?.label || null,
    issues, rows,
  };
}

function summary(report) {
  return report.ok
    ? `Compatibility OK · Hub ${report.hub} · matches reviewed ${report.profile}.`
    : `Compatibility BLOCKED · Hub ${report.hub}. Automatic compatibility check failed; review required.`;
}

function format(report) {
  return [
    'ZSB plugin compatibility report v1', 'Plugin: ' + report.pluginId,
    summary(report), 'Electron: ' + report.electron,
    ...report.issues.map(issue => '- ' + issue),
    ...report.rows.map(row => `${row.hash ? row.known ? 'known' : 'CHANGED' : 'UNREADABLE'} ${row.file} sha256=${row.hash || '-'}`),
    'Checks selected integration files and API availability only, not all Hub dependencies or live game behavior.',
    'No account data, tokens, passwords, proxy credentials or source contents are included.',
    'Re-enable the plugin after restarting Hub to rerun checks. Do not bypass a failed check.',
  ].join('\n');
}

function guard(ctx, electron, pluginId) {
  let report;
  try {
    report = inspect({
      root: electron.app.getAppPath(), coreVersion: ctx.coreVersion,
      electronVersion: process.versions.electron, ctx, electron, pluginId,
    });
  } catch {
    report = { ok: false, pluginId, hub: versionLabel(ctx.coreVersion),
      electron: versionLabel(process.versions.electron), profile: null, rows: [],
      issues: ['Compatibility inspection could not complete.'] };
  }
  const button = { type: 'buttons', items: [{ label: 'Copy compatibility report', action: 'copy-compatibility-report' }] };
  // Even a broken context should fail closed rather than start automation.
  if (typeof ctx.panel?.action === 'function') ctx.panel.action('copy-compatibility-report', () => {
    if (typeof electron.clipboard?.writeText !== 'function') return { ok: false, error: 'Clipboard unavailable. Read the report in this tab.' };
    electron.clipboard.writeText(format(report));
    return { message: 'Compatibility report copied. No account secrets included.' };
  });
  function block(issue) {
    if (issue) { report.ok = false; report.issues.push(issue); }
    if (typeof ctx.panel?.tab === 'function') ctx.panel.tab(pluginId === 'auto-grind' ? 'Auto Grind' : 'Account Setup',
      () => ({ blocks: [{ type: 'notice', text: format(report) }, button] }));
  }
  if (!report.ok) block();
  return {
    get ok() { return report.ok; }, get summary() { return summary(report); }, button, block,
    report: () => format(report),
  };
}

function hostIssues(host) {
  const methods = ['runAction', 'plugins.get', 'store.get', 'store.saveAccounts',
    'engine.hasRoute', 'engine.routeDown', 'engine.hasRoom', 'engine.start',
    'engine.emit', 'engine.routes.entries', 'site.t.applyRoute'];
  const issues = missing(host, methods).map(name => 'Missing internal Hub API: ' + name);
  if (!Array.isArray(host?.store?.accounts)) issues.push('Missing internal Hub accounts array.');
  if (!host?.engine?.settings || typeof host.engine.settings !== 'object') issues.push('Missing internal Hub engine settings.');
  return issues;
}

module.exports = { inspect, format, guard, hostIssues };
