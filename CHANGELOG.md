# Changelog

## 1.3.2

Import the substantive fixes from the existing local `zsb-auto-grind-1.3.2.zip`.
This records a source import now, not a reconstruction of past Git commits.
Archive SHA-256:
`e09c92728a9039ad975a73f1e4fd74fa910692835387f6b7ebadc3a22687899b`.

- Bound host/panel waits and retain tracking of timed-out native operations.
- Prevent late responses after stop from rewriting plans or releasing a newer
  instance's busy marker.
- Validate saved plans and preserve pending operations across storage failures.
- Isolate cleanup and notification failures from confirmed operations.
- Prevent overlapping enrollment, reject replayed tickets, and invalidate stale
  previews after settings changes.
- Preserve fractional cash reserves and reject malformed stock/drop IDs.
- Respect numeric rank targets and wait on missing or invalid Premier ratings.
- Include the archive's 74 offline tests and run its synthetic panel fixture
  through a pinned Electron 45.5.0 runner on Windows.

Historical Electron 41.1.1 and Hub inspection notes in USAGE.md belong to the
local archive. Current component tests do not establish live-service behavior.

## 1.3.1

Initial public snapshot based on the local archive, with attribution,
documentation, offline CI, and packaging.
