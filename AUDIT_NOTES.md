# BountyBai diagnosis — unrelated fixes only

Baseline: BountyBai_Updated.zip. Compared with the original BountyBai.zip to locate pre-existing code. No changes to recent UI styling, phone registration, report/application restriction, firing, or completion/reopening slot logic.

## Confirmed defects corrected

1. Invalid WampServer/MySQL port configuration was passed to the database driver without validation. Startup now validates MYSQL_PORT before opening a connection; only integers from 1 through 65535 are accepted, and the default remains 3306.
2. A pending workplace lookup could overwrite newer manual coordinates, and previously displayed suggestions could remain clickable after the user selected a manual pin. Manual selection now invalidates outstanding requests and hides stale suggestions. A stale suggestion callback is ignored as well.

## Verification

- SQLite backend integration suite: 46/46 passed after the fixes. Before the fix the suite stopped at the invalid-port test (44/45 at that point). The remaining sample rollback test now also runs and passes.
- Map regression tests: 0/2 before the fix, 2/2 afterward. The tests use the actual workplace picker function and DOM doubles, rather than a real browser.
- Added invalid-port cases: text, zero, above 65535, fraction, negative and exponent notation.
- Full browser suite could not run: Chromium started but blocked navigation to the local test server with ERR_BLOCKED_BY_ADMINISTRATOR.
- Actual MySQL/MariaDB integration and adapter suite could not be verified in this environment: mysql2 and its dependencies were unavailable from the local npm cache; no WampServer/MariaDB service was available. The available Node version was 22.16.0 rather than the project's documented Node 24+.
- No live server or user database was accessed or changed. No new SQL migration is needed if schema version 6 from the previous update is already installed.

## Run on your computer

Keep your existing .env and database. Back up your project and database before replacing the source files. With Node.js 24+ and the database running, run `npm ci` and `npm start`. For the targeted checks, run `node tests/backend.cjs` and `node tests/workplace-race.cjs`. For the full suite, configure BOUNTYBAI_BROWSER to your Chromium-based browser executable and run `npm test`. For a live MariaDB integration test using a temporary database, see README.md.
