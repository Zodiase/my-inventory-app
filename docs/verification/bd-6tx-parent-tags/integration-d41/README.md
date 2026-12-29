# Parent-tag / device-details integration

Base: `dab73093efddb9c3e45673b7aa0eb97729a4fe03` (current deployed master).
Original PR head retained as parent: `6bf18a048e6755bdafeebc4f42135e6271f59449`.
This is a merge integration, without rewriting previously accepted commits.

Only conflicts were the shared test-transpilation setup and a comment in the
Playwright synthetic credential setup. Both tagHierarchy and deviceDetails are
now transpiled. Application code merged without conflict. Existing Ubuntu 24.04
browser-job pins remain; no dependencies, retries, assertions or gates weakened.

The master-relative behavior remains descendant expansion for tag selection,
including direct hits and arbitrary depth, across physical locations, once per
item. Explicit assignments and physical containment are unchanged. Device literal
augmentation still runs only after successful ranked search, respects the same
expanded structured selector and physical scope, and deduplicates ranked/literal
hits. Name-only fragments stay name-only. Search errors/journal readiness remain
explicit errors, not complete-looking empty or partial results.

## Fresh local verification

- Script tests: 76 passed, 0 skipped.
- Meteor server unit tests: 245 passed; client unit tests intentionally disabled.
- Chromium device-details + tag-descendants: 19 passed, no retries, 59.0 seconds.
- Agent acceptance: 3 passed, no retries, 21.8 seconds.
- TypeScript, scoped ESLint, changed-file Prettier and diff whitespace: passed.
- New server test combines parent-tag selectors, ranked/literal deduplication,
  physical paths, unchanged assignment, name-only behavior and provider-down error.
- New app test combines deep parent-tag filters with model/serial/MAC substrings,
  exclusion, location scope, deduplication, paths and actual routed UI results.

All tests used disposable Mongo/search fixtures. No live inventory operations.
Dependencies reused by symlink, not a clean-install claim. Initial acceptance
launch failed before tests because its temporary PATH omitted macOS sysctl;
corrected PATH and reran. Hosted CI on the new exact head is a separate gate.

## Review fixtures

App: http://mini-m4.local:48591/ (synthetic test-reset enabled; do not use household data).
Story: http://mini-m4.local:48621/?path=/story/ui-itemsbytagview--descendant-matches&nav=false
Exact app tag route is in fixture.json. Search and browse the synthetic Audio
branch; the direct-tagged Room B container intentionally appears as a fifth app
result. The four-card presentation story isolates item composition.

Story metadata contains expectations outside its render tree. Full manager
captures include manager chrome and controls; inner preview geometry is recorded
separately, not represented as full host viewport. App captures are exact host
390x844, 768x1024, 1280x720 and 1600x1000. Browser errors: none. No horizontal
content overflow in any measured surface. Self-review is distinct from pending
coordinator hands-on and independent acceptance. No merge/deployment acceptance.

Next gate: fresh exact-head hosted CI, coordinator real-render review and existing
independent verifier. Production and preview remain untouched at dab73093.
