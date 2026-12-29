# Parent-tag retrieval — bd-6tx

Source candidate based on origin/master `1d851e0`. Development owns code and tests;
intake source task is `01a0b660-3659-7503-b298-bf71b05fb8a5`. No descendants,
production changes, or household mutations were performed.

Selecting Electronics includes explicit assignments to Electronics, Audio,
Headphones and Wireless. Audio excludes the Video sibling. Matching is computed
from current parent links, not cached display paths. Mongo returns each item once,
with normal ID-ordered agent pagination. Explicit assignments and physical parents
are unchanged; an untagged child of a tagged container does not match.

## Changes

-   Shared pure subtree expansion for tag query selectors; includes and exclusions
    expand independently, preserving AND between fragments and OR within a fragment.
-   Structured/ranked UI search, local list filters, tag browsing publication, and
    agent `taggedItems` use the same expansion semantics.
-   Tag browsing tracks hierarchy changes and re-subscribes when a branch moves.
-   No additional hierarchy read for server searches without tag filters.
-   Assignment usage counters in tag management remain explicit-assignment counts.

## Verification

Executed on 2026-12-27 (America/Los_Angeles), Node 22.23.3, locally installed
project dependencies reused by symlink; not a clean dependency-install claim.

-   `node --test scripts/*.test.mjs`: **72 passed**, zero failures/skips.
-   App TypeScript (`tsc --noEmit --incremental false`): **passed**.
-   ESLint on all six changed app modules: **passed**.
-   `git diff --check` and changed-file Prettier checks: **passed**.
-   Chromium `tests/e2e/app/tag-descendants.spec.ts`: **3 passed**, no retries,
    final run 4.2 seconds. Raw result: [e2e.log](e2e.log).
-   Actual disposable Meteor/Mongo at internal port 48591, isolated synthetic
    Meilisearch container at 48593. Synthetic agent credential only; no production
    environment/token copied. Test services are stopped after verification.
-   CI's existing `test:scripts` and Chromium `tests/e2e/app/` include the new tests.
    Playwright supplies a public synthetic agent credential only to its loopback
    disposable app. Hosted PR results remain separate from these local receipts.

The E2E cases prove deep nesting, direct assignments, duplicate matching tags,
sibling/leaf behavior, multiple physical locations, tag reparenting while browsing,
AND/exclusion semantics, parent-only DDP publication without UI ID expansion,
agent pagination, and unchanged item assignments/physical parents after retrieval.

## Render review and limits

The development owner personally inspected full-app 1280×720 screenshots:
[browsing](browse.png), [structured search](search.png). Correct five distinct
results and physical location labels are visible; the search page scrolls within
its results area. The automated flow also exercises Clear Selection and branch
reparent/recovery, with no page errors or console errors. No layout/style changed.

**Manual interactive acceptance is pending.** CUA reported no available browsers;
screenshots and automated interactions are not claimed as the separately required
hands-on full-shell review. No independent review or production rollout is claimed.

Early attempts exposed a sandbox Chromium launch denial, an incorrect test locator,
a missing import, and import ordering; these were corrected before the final passing
run. They are not product runtime failures or evidence of production changes.
