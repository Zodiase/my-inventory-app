# Storybook coverage-preserving CI candidate

This combined source candidate includes an accepted CI component that splits Chromium into two isolated native Playwright
shards and keeps the two existing WebKit smoke tests in an independent job.
Each test job retains one worker, two configured retries, Ubuntu 24.04, Node 22
and a 20-minute limit. The CI partition itself changes no test assertion, discovery rule, browser
fixture, timeout, package, lockfile or application source. The separate phone
repair/App-test contributions are described in their own contracts.

The existing `storybook-e2e` job and `Storybook E2E` status become an
always-running aggregate. PR Quality Gate's dependencies, environment and
failure handling remain unchanged. Both Chromium shard jobs and WebKit must
succeed, and the aggregate must validate their complete reports. Server-side
minimum required checks do not replace the project's all-expected-checks gate.

## Collection and results

Each job collects its full project and selected native shard before browser
execution, using the normal root configuration. JSON reporter data is additive
to readable line output. Collection and results have separate filenames;
diagnostics are retained separately. Artifact names include project/shard,
source head, run ID and run attempt. Metadata also records the checked-out
revision (the PR test-merge revision on pull requests), distinct from its head.
Missing, failed, skipped or cancelled jobs cannot clear the aggregate.
An aggregate in a later run attempt cannot borrow artifacts from an earlier
attempt; a failed-jobs-only rerun that omits the other roles therefore remains
blocked. Any rerun decision is separate from this source preparation.

The standard-library helper checks pinned Playwright 1.56.1 JSON fields. Stable
identity includes project, native test ID, source file/location and full suite
and test titles. Chromium shard selections must be disjoint and their exact
union must equal the complete collected project. WebKit must equal its complete
two-test selection. Results must account for every selected identity exactly
once; retries are attempt history, not additional test coverage. Final success
after an allowed retry is accepted and reported as flaky. Interrupted, absent,
duplicate, wrong-project, cross-head/run/attempt and incomplete reports fail.

Three preexisting Chromium `test.skip` declarations remain explicit: ItemForm's
name-length test, and TouchButton's minimum-target and loading-state tests.
Their native IDs, files and titles are fixed in the checker; additional or
changed declared/runtime skips fail closed. This does not claim those skipped
behaviors have been proved. Changes to that inventory require explicit review.

The checker validates CI accounting, not cryptographic provenance or native
application correctness. It executes no report text. Its CLI accepts only the
three fixed target roles and fixed collection/seal/aggregate operations, uses
fixed workspace-relative paths, creates receipts exclusively and emits a
fixed failure message. No driver, database, W0 controller or native authority
is involved.

## Local evidence and remaining gate

Actual list-only collection on the phone-repair source selects **657 Chromium
tests**, split **335/322**, and **two WebKit tests**. These are observations, not
hardcoded Chromium totals. Collection starts no server or browser. The root configuration and selected test bodies match the accepted phone
repair. The combined workflow also includes accepted App E2E provenance/mobile
selection additions, which do not select Storybook tests. Checker fixtures exercise complete and rejected accounting,
configured-retry success, known skips, metadata drift and failure propagation;
parsed-YAML mutation controls exercise the job graph and artifact wiring.

No shard browser suite, clean dependency install, Ubuntu runner, hosted
artifact transfer or capacity/timing experiment was executed in this stage.
The prior phone 145-case and earlier UI evidence remain historical, separate
proof. Local list/checker success cannot establish that the new jobs finish
within 20 minutes. Independent exact combined-source review and a separate publication
decision must precede one fresh all-expected hosted run. No automatic rerun,
worker/retry/budget increase, merge or deployment is authorized by this note.

Combined local validation ran the unchanged64 accounting/workflow controls together with49 target controls and145 selected phone Storybook cases. Exact normal-root collection again observed657 Chromium =335+322 disjoint identities and two WebKit selections. No full shard/WebKit/App browser run or hosted artifact transfer/capacity proof was performed. These source/selected-local results do not authorize publication or waive any required check.
