# Contributing

## Reproduce a problem

Open an issue with the plugin, Hub, Electron, and operating-system versions.
Include the steps you took, expected behavior, actual behavior, and whether
the problem happens after restarting Hub. For a compatibility block, include
the plugin's compatibility report.

Use synthetic accounts and fixtures in tests. Omit account credentials and
personal account data from public reports.

## Make a change

1. Fork and clone the repository.
2. Use Node.js 22+ for offline tests, or 22.12+ for Electron integration.
3. Make a focused change and add a regression test when fixing behavior.
4. Run `npm run check` and `npm test`. On Windows, also run `npm ci` and
   `npm run test:electron` for the isolated panel fixture.
5. Open a pull request describing the problem, change, and verification.

Keep the original author's attribution and license notices.
Changes to compatibility profiles need an explanation of the reviewed host
changes; changing hashes alone does not demonstrate compatibility.

Helpful work includes reproducible bug reports, documentation improvements,
and fixtures for changed API responses.
