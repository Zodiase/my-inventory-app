# bd-1fp.1 bounded admission-contract evidence

Base dab73093efddb9c3e45673b7aa0eb97729a4fe03. New pure module is not imported by
production service/backend. No runtime, Mongo schema, guard or global-lock change.

- RED negative control: actual existing createAgentService with its global writer
  held returns busy in three unrelated-work cases; 6 pass / 3 fail as expected.
- GREEN admission prototype: 9 pass / 0 fail, including the explicit demonstration
  that pure admission does not reserve resources and cannot replace a transaction.
- Full script suite on this branch: 81 pass, 0 skips/failures.
- App TypeScript, scoped ESLint, changed-file Prettier and whitespace checks pass.
- meteor lint generated normal Meteor package types without launching an app.
  Before generating them, App.tsx had a callAsync generic type error; no source
  fix or dependency change was used to suppress it. Initial prototype type/lint
  errors were corrected before final checks.
- Existing service/device/identity/agent script tests passed unchanged. No live
  API calls, household reads/writes, database migration or service restart.

Restart proof is JSON-persisted admission decisions for the seven current mutation
operations, not actual Mongo transaction replay or concurrent domain writes. No
replica-set acceptance, crash injection or commit-uncertainty proof is claimed.
Migration guidance is design only. Full bd-1fp.1 remains in progress.

Next: source-contract review, then a separately bounded transaction-bound adapter
and disposable Mongo replica-set acceptance before any proposal to replace the
global writer. Live rollout requires explicit authorization under the ticket.
