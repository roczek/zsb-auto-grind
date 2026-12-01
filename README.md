# Auto Grind for ZSB Hub

[![CI](https://github.com/roczek/zsb-auto-grind/actions/workflows/ci.yml/badge.svg)](https://github.com/roczek/zsb-auto-grind/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A JavaScript plugin for managing Case Clicker Online leveling plans inside
ZSB Hub. This repository publishes the continued development of the original
plugin, including saved plans, inventory cleanup, and compatibility checks.

## Features

- Per-account case budgets, cash reserves, skill priorities, and progress targets.
- Restart recovery for saved plans and pending operations.
- Server-directed retry delays and checks before repeating uncertain writes.
- A read-only compatibility guard against reviewed Hub integration files.
- Optional enrollment from [Routed Account Setup](https://github.com/roczek/zsb-account-setup).

## Install

ZSB Hub is currently in **closed beta**. These plugins are intended for existing
beta participants; arrange Hub access with the beta organizer.
[Testing and contributing without Hub access](https://github.com/roczek/roczek/blob/main/BETA-TESTING.md).

Install ZSB Hub first using the [Hub download repository](https://github.com/GothGirlZSB/zsb-hub-releases)
and its [latest release](https://github.com/GothGirlZSB/zsb-hub-releases/releases/latest).
The Hub README includes Windows installation instructions; release notes list
the available platform downloads. Plugin compatibility is checked separately below.

1. Download the plugin ZIP from [Releases](https://github.com/roczek/zsb-auto-grind/releases).
   Use the named plugin asset, rather than GitHub's automatic source archive.
2. In ZSB Hub, open **Plugins → Custom plugins → Import .zip**.
3. This community build is unsigned; Hub must allow unverified plugins to load it.
4. Enable the plugin and check that its panel reports **Compatibility OK**.
5. Open **Farming → Auto Grind**, select an account, preview a plan, then save it.

Reviewed compatibility profiles cover Hub **1.2.30–1.2.33** and Electron
**41.1.1**. A version number alone does not establish compatibility.
See [usage and release history](USAGE.md) for all settings and limitations.

## Development

Requires Node.js 22+ and Git. The offline Node tests need no dependencies.

```sh
npm run check
npm test
npm run package
```

The suite contains **74 offline tests**, covering rate limits,
restart recovery, inventory handling, persistence failures, and compatibility.
Tests use synthetic data and mocked Hub interfaces. They do not establish
current live-service compatibility.

For the isolated panel integration suite, use Node.js 22.12+:

```sh
npm ci
npm run test:electron
```

This uses pinned Electron **45.5.0**, a synthetic local panel, and temporary
data with automatic cleanup. Windows CI checks RPC arguments, refusals,
hung requests, and closed-panel behavior. It does not boot Hub or change the
reviewed Hub/Electron compatibility profiles.

Packaging creates `dist/auto-grind-1.3.2.zip` from committed files in `HEAD`.
See [CHANGELOG.md](CHANGELOG.md) for the imported stability fixes.

## Maintenance and attribution

Originally created by **Rowan Kavanagh ([rowkav09](https://github.com/rowkav09))**.
Antoni ([roczek](https://github.com/roczek)) is continuing development from
version **1.0.0**, with the original author's permission.

This repository starts from the local **1.3.1** archive. It does not reconstruct
the upstream Git history. The original MIT copyright notice is preserved in
[LICENSE](LICENSE).

Bug reports and contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).
