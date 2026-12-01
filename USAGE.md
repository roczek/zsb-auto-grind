# Auto Grind usage and local release history

These notes were imported with the local 1.3.2 archive. Historical validation
reports describe the work recorded at those releases; see README.md for the
reproducible checks used by this repository.

Auto Grind levels a selected Case Clicker Online account inside ZSB Hub. It sets the account to Hub's **Auto** click mode and runs short, repeated case-opening batches toward a configurable Premier target. The default target is **5,000 Premier**.

## Start a plan

1. Import the local **Auto Grind 1.3.2** ZIP in Hub and enable it in Plugins. Startup checks selected Hub integration files, Electron and required APIs instead of a fixed Hub-version list. Reviewed profiles cover **1.2.30–1.2.33** on Electron **41.1.1**; installed **1.2.34** matches the reviewed 1.2.33 profile. Newer version numbers can pass if the checked code still matches a complete profile. This is a locally modified build, not a publisher-signed marketplace update.
2. Open **Farming → Auto Grind**, select a Hub account, and choose a weapon case. **Load case choices** fetches the current catalog and prices. The default selects the cheapest unlocked weapon case within the purchase limit.
3. Review the price limit, cash reserve, inventory selling mode and skillmap choices under **Case and cash settings**. **Preview plan** shows the next case and skill, or the inventory sale count/value in ALL mode, without changing inventory.
4. Select **Enable Auto Grind / save plan**. The account's plan is saved and Hub starts it when possible. The tab shows Premier progress, case spend, the current skill reserve and any reason the plan is waiting. Use **Pause** to suspend the leveling plan while Hub clicking continues.

Each account saves its own copy of the plan. To change it, select the same account, edit the preferences, and save again.

For new accounts, enable **Auto Grind after adding the account** in [Routed Account Setup](https://github.com/roczek/zsb-account-setup) before opening signup. The imported account takes the current Auto Grind settings and starts leveling once its pinned route has capacity and Hub starts clicking.

## Case and skill priorities

- **Clicking.** Hub Auto controls money and case clicking using Hub's normal threshold. Auto Grind can display an active starter boost reported by Case Clicker. The case loop runs alongside Hub clicking from the first eligible turn.
- **XP.** The loop opens owned stock first. When the selected stock runs out, it buys a small batch at the current catalog price within the per-case limit and rechecks stock before opening. It stops buying and opening at the target by default. Hub Auto and eligible skill upgrades continue.
- **Skillmaps.** Configure case-click frequency, case price, custom skill IDs in priority order, or skip skill spending at each milestone. The plugin checks skills and prerequisites as Dust II, Mirage, Inferno, Ancient, Anubis and Cobblestone unlock. Dynamic builds prioritize case benefits per point and account for the cost of prerequisites.
- **Cash.** The leveler sets aside the current price of the next eligible skill plus your cash reserve. Locked maps and goals that require more skill points do not consume the case budget.
- **Inventory.** Choose **Keep all items**, **New common drops below price limit**, or **Clean ALL non-favorite inventory (no price limit)**. ALL cleans existing items as well as new drops using the server's bulk-sale queue. Common mode saves eligible IDs from this plugin's own openings, checks the newest 100 items again before selling, and processes one queued item per turn. Defaults and existing plans retain their previous behavior; a zero common-drop price limit keeps drops.
- **Recovery.** Plans persist across Hub restarts. The leveler waits for busy accounts and keeps uncertain case or skill writes paused for review.

## Local version 1.3.2 — stability review

Reviewed all runtime modules, planning, persistence, the compatibility guard and
Account Setup enrollment. Fixes:

- Stop releases the plugin's waits and busy/want markers immediately. Late
  responses cannot continue a request chain, rewrite plans or clear a newer
  instance's busy marker.
- Host request waits have a 45-second outer deadline (including host pacing);
  the existing per-request timeout stays at 15 seconds. Panel start/Auto RPC
  waits are bounded to 15 seconds.
- A timed-out native operation remains tracked until its original promise
  settles. That account cannot start another operation or be manually resumed
  in the meantime, while the scheduler can serve other accounts. An uncertain
  mutation retains its saved pending record and still requires outcome review.
- Saved plans are validated before scheduling. Observable malformed data blocks
  startup without overwriting it. Plan writes preserve unrelated cache fields.
  Storage failures before a mutation prevent dispatch; failures after dispatch
  preserve the pending record. Pause/remove failures return an actionable error.
- Cleanup and nonessential logging/UI failures are isolated. A confirmed skill
  purchase is no longer treated as failed because its log callback throws.
- Shared read failures apply one backoff step. Clicking Preview/Load choices
  during an existing server wait does not lengthen that wait. Settings changes
  invalidate older in-flight previews.
- Enrollment prevents overlapping panel starts, validates ticket timestamps and
  rejects replayed tickets. Enrollment v1 remains compatible with Routed Account
  Setup **1.11.1**.
- Case purchases and skill purchases respect fractional cash reserves without
  rounding the budget up. A fractional price cap is not rounded up either.
  Duplicate stock IDs or malformed/duplicate opened-drop IDs are rejected.
- Numeric rank reports obey the Premier target. Missing/invalid Premier ratings
  at Global Elite or above wait for a valid report rather than continuing opens.
  Irrelevant malformed effect entries no longer interrupt valid progress.

Existing per-account preferences, common/ALL/off selling, favorite protection,
milestone priorities, pending-operation review and server waits are retained.

Validation:

- `node --test test-regressions.js test-compatibility.js test-operations.js`:
  **74 passed**, using synthetic data and mocked APIs.
- Separate Electron **41.1.1**: actual panel JavaScript execution against a
  temporary synthetic panel, correct RPC arguments, refusals, a hung promise
  deadline and closed-panel handling. External HTTP(S)/WebSocket traffic blocked.
- Actual setup/enrollment helpers passed with a mocked host. Read-only guard
  checks passed against installed Hub **1.2.34**; all nine checked files match the
  existing reviewed 1.2.33 source profile. Guard code and hash profiles are unchanged.

Limits: cancelling the plugin's wait cannot cancel an already queued native
request or accepted server job. Do not treat a timeout as a failed game operation.
The host data getter returns an empty object for both missing files and some read/
JSON failures; the plugin can validate returned data but cannot distinguish those
hidden failures through that API. No live purchases, openings, sales or account
changes were performed during validation.

Installation: let the current batch finish, disable Auto Grind, then use
**Plugins → Custom plugins → Import .zip** with `zsb-auto-grind-1.3.2.zip`.
Restart Hub, enable Auto Grind and check **Compatibility OK**. The release work
did not modify installed plugins, active Hub data or app.asar.

## Local version 1.1.0

- Adds reviewed compatibility with Hub 1.2.30 and retains the existing plan/settings format.
- Respects server Retry-After without a 15-minute cap. Wait timestamps are saved
  with each plan and survive restart, pause/resume and settings updates.
  Failures without a server wait use increasing 30-second to 15-minute backoff.
- Tracks ambiguous sales with the same pending-operation mechanism as opens and
  purchases. Resume rereads recent inventory before another sale; it does not
  skip an outstanding server wait. A missing item is skipped without claiming
  it was sold. Only the newest 100 inventory items are considered for queued sales.
- Applies the purchase-price cap to purchases, not already-owned cases.
- Uses quick-open responses (actual drops, without reel data) and numeric counts.
  Unexpected opening responses are held for review instead of increasing counters.
- Shares concurrent catalog/map reads and processes at most one account at a time.
  There is no measured throughput claim; per-account and Hub pacing still apply.
- Uses fresh drop eligibility checks and handles malformed sticker fields.

Tests: `node --test test-regressions.js`. These use synthetic data and a mocked
Hub; they do not execute purchases, sales or opens on real accounts.
The current Hub's panel RPC, plugin context, routing and account APIs were
reviewed in its installed source. Live site behavior has not been tested.

## Local version 1.1.1

Adds Hub 1.2.31 compatibility. Compared with the reviewed 1.2.30 source,
the plugin host, panel RPC/preload, engine, site client, auth and transport
are byte-identical. The Store adds flushed writes and account backup recovery
while retaining its public methods. Regression fixtures now target 1.2.31.

## Local version 1.2.0 — automatic inventory cleanup

Select **Clean ALL non-favorite inventory (no price limit)** under **Case and
cash settings → Inventory selling mode**, then **Enable Auto Grind / save plan**
for each account. Changing the selector alone does not update saved plans.
The saved account row shows **sell ALL non-favorites** when enabled.

- Sells every matching non-favorite inventory item for in-game money, without
  a price or rarity cap: existing items, rare drops, StatTrak, Souvenir,
  stickers and upgraded/special items are included. Favorites are excluded
  using the documented server filter and sell rules. This does not sell owned
  case stock or empty storage units.
- Uses PATCH `/api/inventory` to preview, DELETE to submit the bulk sale,
  and GET `/api/queues/status` to monitor it. The common-mode newest-100
  restriction does not apply to ALL.
- Cleans before leveling and schedules another scan after openings. Empty
  inventory scans normally wait 30 seconds; openings bring the next scan
  forward with a minimum 7-second delay. Accepted bulk submissions are at
  least 15 seconds apart. Server Retry-After and Hub scheduling can extend waits.
- Waits for background sales to finish before further leveling writes.
  Tracking survives restart and restores the busy marker. Pause stops new
  actions while an accepted sale is still monitored on a running, healthy Hub
  account. Stopping the plugin releases its marker; server work is not cancelled.
- Queue results have no job ID. Unchanged old results are checked against a
  fresh inventory preview. Unresolved outcomes and failed sales require review,
  rather than repeated submission. Active queued/running jobs keep being monitored.
- Before changing or removing a plan with an accepted cleanup, wait for it to
  finish. Existing **Review ...** operations still need checking in the game
  and **Resume** before saving a new plan.
- Cleanup continues on active plans after the Premier target is reached.
  Favorites can still fill inventory; they remain protected.

Validation: 36 mocked Node regression tests, including full inventories,
queued/running sales, restart recovery, stale results, rate limits, failed
responses, pause/stop and continued opening. No live sales were executed.

## Local version 1.3.0 — compatibility guard

On every plugin enable (including Hub startup), the plugin reads nine selected
integration files from Hub's app directory/ASAR and compares their SHA-256 hashes
to complete reviewed profiles in `compatibility-baseline.json`. It also checks
that the package/context versions agree, the Electron runtime is reviewed, and
required context/Electron functions exist. It does not execute inspected files
to guess whether new code is safe, and never approves a new baseline itself.

- **Compatibility OK**: checked code matches a reviewed profile, even if the
  Hub version number has changed. Existing plans/settings, including ALL cleanup,
  retain their values; saving or resuming plans is not done by the check.
- **Compatibility BLOCKED**: no leveling scheduler, enrollment service or game
  requests are started by this plugin. Existing Hub clicking is not stopped.
  Saved plans are not rewritten and already queued server jobs are not cancelled.
  Click **Copy compatibility report** and send it for review with the new Hub
  version. There is intentionally no force-run button.
- Reports contain version labels, selected relative code paths, hashes and
  missing-API names, not account data, tokens, passwords or proxy credentials.
- Full-file checks are deliberately conservative: comments, formatting or an
  unrelated edit inside a checked file can block. They do not cover every
  transitive dependency, site API change, third-party plugin or runtime behavior.
  **This is not a guarantee of compatibility with all future updates.**
- Restart Hub after an update, then re-enable the plugin to rerun the check.
  There is no background watcher/hot-reload of a running Hub installation.

Hub 1.2.32 closes the desktop panel instead of keeping it hidden in the tray.
Open the desktop panel when enabling a stopped account or changing it to Auto;
those two controls still use the panel RPC. Existing Auto-mode accounts can
continue leveling without that panel. The normal adapter reports a missing
panel instead of executing a guessed replacement API.

Release validation: `node --test test-regressions.js test-compatibility.js`
(45 tests). The real installed Hub 1.2.32 ASAR was also read successfully through
an isolated Electron 41.1.1 runtime. Inspection did not boot Hub or send game
requests. No live purchases, sales, openings or account changes were tested.

## Local version 1.3.1 — Hub 1.2.33

Adds the reviewed 1.2.33 integration profile without weakening the compatibility
guard. Of the nine checked files, only transport.js changed: non-GET requests
to `/api/auth/` without an explicit external URL now include an Origin header.
Inventory, opening, route partitions and proxy-auth registration retain their
contracts. No leveling or selling logic changed.

All 45 Auto Grind and 29 Account Setup tests passed. The actual extracted
transport was additionally exercised with mocked Electron requests to check
Origin scope and partition routing. Both guards passed against the installed
1.2.33 ASAR in isolated Electron 41.1.1. No real game operations were executed.

[Case Clicker progression and skill points](https://case-clicker.com/help) · [Case Clicker weapon cases](https://case-clicker.com/cases/cases)
