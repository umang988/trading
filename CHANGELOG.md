# Changelog

All notable changes to Trading Insight are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Versioning

Each release updates three things together:

1. `version` in `package.json` and `package-lock.json`: `MAJOR.MINOR.PATCH`. `npm version minor --no-git-tag-version`
   (or `major`, `patch`) changes both.
   - **MAJOR**: changes that need you to do something when you update, such as a new required setting, or saved
     data in `data/` that the old version can't read
   - **MINOR**: new features that stay compatible
   - **PATCH**: bug fixes only
2. An annotated git tag `vMAJOR.MINOR.PATCH` on the release commit (`git tag -a v1.2.0 -m "..."`), so
   `git push --follow-tags` sends it.
3. A new section in this file.

Work that is not released yet goes under **Unreleased** at the top.

Then publish the release, so running copies of the app offer the update:

```sh
git push --follow-tags
powershell -ExecutionPolicy Bypass -File scripts/publish-release.ps1
```

The script creates the GitHub release for the tag. The app shows the notes (this file's section for that version)
under "What's new", so write them for the people using the app. Copies update by fetching the tag with git, so a
release is only the tag and its notes: nothing is built or attached.

## [Unreleased]

## [1.1.0] - 2026-12-11

### Added
- The app tells you when a new version is out. **Update available** appears in the top bar: tap it to see what's new, then **Update now**. The server downloads the new version from GitHub, installs it and restarts, and the page reloads by itself when it's back. Your paper account, alerts and notification settings are kept. If you use Zerodha, log in again afterwards.
- The bottom of every page shows the version you're running, with **Check for updates**. The server also checks by itself when it starts and every 6 hours.
- Other open windows and phones still running the old version show **Reload** in the top bar to switch to the new one.
- Only a browser on the computer running the server can start an update, or any device with the app PIN when the server has `APP_PIN` set.

### Changed
- `npm start` now runs the server under a small launcher that starts it again after an update. `npm run dev` and `node server.js` work as before, but after an update you restart them yourself.
- Browsers now check every file for changes each time the app loads, so after an update the new version is used straight away instead of up to 5 minutes later.

## [1.0.0] - 2026-12-08

### Added
- Market scanner that ranks a watchlist by a combined buy/sell score from technical indicators, chart patterns, a walk-forward-tested ML model and similar past setups.
- Chart and analysis view with indicators, support and resistance, chart and candlestick patterns, a projected path, a trade plan and backtests.
- NSE/BSE market strip with session status in IST.
- Paper trading with Indian broker rules and charges, and live orders through Zerodha Kite Connect.
- Alerts on price levels, daily moves and signal changes, delivered by Web Push and Telegram.
- Installable as an app on desktop and phone, with light and dark themes.

[Unreleased]: https://github.com/umang988/trading/compare/v1.1.0...HEAD
[1.1.0]: https://github.com/umang988/trading/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/umang988/trading/releases/tag/v1.0.0
