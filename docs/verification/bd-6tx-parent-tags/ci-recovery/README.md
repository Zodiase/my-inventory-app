# PR197 CI runner recovery

All seven browser-bearing jobs at `b408cc282fd03f856b6a35388e76b246a581930f`
failed during browser installation, before executing application assertions.
GitHub resolved `ubuntu-latest` to Ubuntu26.04.1, image20261214.36.1. Locked
Playwright1.56.1 rejects Chromium/WebKit on `ubuntu26.04-x64`. The unchanged
origin/master workflows also use `ubuntu-latest`; this is inherited runner drift,
not evidence of a descendant-tag assertion regression. It also does not prove
that application tests will pass once setup is repaired.

[Original job receipts](original-failures.json) retain job URLs, exact log hashes,
byte counts and failure excerpts. Full downloaded logs remain at
`/private/tmp/bd-6tx-ci/` on the development host.

Pin only the five browser-bearing jobs (seven matrix executions) to Ubuntu24.04,
which this exact Playwright registry explicitly supports for both Chromium and
WebKit. Other jobs, dependencies, test lists, retries and quality gates stay
unchanged. The CI re-run on the new signed head is the Linux execution proof;
local macOS browser tests are not a substitute. No merge, rollout, household data
or live service changes are authorized by this recovery.
