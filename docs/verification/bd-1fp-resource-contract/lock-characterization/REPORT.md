# Lock CAS and structural meaning — source characterization

Outcome: tests/evidence-only characterization complete. No production/prototype
behavior changed, no W0 authority restored. Base10062e9658760b524faa1a4bd5190fe44b812af8.
Source pins prove ten production application files equal both accepted3b7f11b and
4139bc8d, plus two prototype files equal f46238ff. All11 application modules
actually compiled by this harness are pinned. Existing local TypeScript compiler
path/version/package/entry hashes recorded. No dependency install or app build.

## LOCK-CAS-PARITY: current behavior and future expectation

The actual service checks `before.version === expectedVersion` before reserve:
[service.ts:475](../../../../meteor-app/server/agent/service.ts) (canonical source location:
meteor-app/server/agent/service.ts:475–477). It later delegates lock/unlock:
service.ts:511–514 → backend.ts:185 → items.ts:514–521. The actual helper performs
an existence read and an update selector containing ONLY `{_id:itemId}`; it does
not receive the expected item/version. A service precheck is not actual-write CAS.

The harness transpiles/executes these complete source modules in a strict VM.
At the fake item collection's update entry, a one-shot hook invokes ACTUAL
`updateInventoryItem` as a nonparticipant metadata writer. That call completes
between the service precheck/helper existence read and the lock write. This is
one deterministic nested pure-mock schedule, not an actual Mongo/process race.

| Paired case                                | Observed unchanged production behavior                                                                                                    |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Lock/unlock with unchanged snapshot        | Success; actual selector `_id` only                                                                                                       |
| Edit before service version check          | `conflict`; no request reservation or item write                                                                                          |
| Actual metadata-helper edit after precheck | Lock AND unlock succeed using old expectedVersion; complete audit keeps before/after readbacks                                            |
| Same schedule against agent metadata patch | Snapshot selector fails to match, preserves intervening edit; after reservation service reports `indeterminate` and retains pending event |

OBSERVATIONS.json records actual selectors/modifiers, request expectedVersion,
before/after readbacks/versions, and prototype calls. Both lock directions retain
the intervening description plus serial `00001234`, two labeled MACs, make/model,
purchaseFrom and custom property. This demonstrates acceptance of an expected-
version-stale lock write. It does NOT demonstrate unrelated metadata loss, a
real database race, or corruption. Content hashes are not monotonic revisions.

The separate explicit FUTURE BUSINESS RED mode asserts rejection after that
intervening edit. Both assertions FAIL on unchanged code with "Missing expected
rejection". They retain the audit's desired actual-write-CAS gate; no fix/policy
expansion is included. Default test execution skips those two unmet future
assertions and runs the18 current characterization controls green. Do not call
the future assertions existing-regression failures or claim their requirement
has shipped. An eventual repair must preserve original request/audit semantics,
including ambiguity after reserve, rather than silently relabel every failure.

## Actual f462 prototype comparison, narrowly bounded

The safely isolated actual `createPreparedBackend` was called with fake
collections and a synthetic session object. preparedMutationBackend.ts:38–44:
current read + version equality before `replaceOne({_id},next,{session})`.
Unchanged item succeeds; stale-before-guard returns false without replacement.
Both actual get and replacement receive the SAME session object. Its replacement
selector is also `_id` only; the session-bound transaction is material to the
intended database conflict behavior. No fake write-conflict oracle was invented.

After-guard interleaving, actual session snapshot isolation/write conflicts,
commit/retry/restart, durable prepared admission and mixed-writer serializability
are UNEXECUTED here. The fake collection cannot prove those Mongo guarantees.
Full prototype business parity is not certified: only its setLocked snapshot
helper was exercised, not a prepared-protocol end-to-end lock/move/delete run.

## LOCK-MEANING: actual production helper/service contracts

| Contract                                              | Source and executed control                                                                                                                    |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Locked item's metadata editable                       | actual service update → patch helper; items.ts:239–296 has no own-lock prohibition; locked flag/properties retained                            |
| Own locked move forbidden                             | backend.ts:155–156 prevalidation and items.ts:355 direct helper both reject before writes                                                      |
| Own locked delete forbidden                           | items.ts:466 direct helper rejects; unlocked leaf deletion is paired positive control                                                          |
| Child creation under locked container allowed         | actual service validate requires container type; items.ts:175–185 checks existence/type, not parent lock; parent unchanged                     |
| Unlocked child move into/out of locked parent allowed | actual service/helper target/type/cycle checks; parent locked state and all properties unchanged                                               |
| Locked noncontainer cannot accept child               | normal target type rule rejects; allowing contents does not bypass container typing                                                            |
| Repeated lock/unlock and exact request replay         | same-state fresh requests succeed; exact request replay performs no second write; inert exported alias handlers call actual helpers repeatedly |

No frontend, authentication/DDP registration or Meteor runtime was started.
The exported alias methods are invoked through an inert method-adapter stub,
not a browser/UI action. No semantics of ancestor locks are broadened.

## Harness boundary and commands

Real host file access is limited to explicit source/pin reads and opt-in own
evidence writes. TypeScript transpileModule runs locally; compiled application
modules see only a closed import map. Meteor is stubbed with isServer:false;
startup/publish calls throw. NamedCollection/Mongo.Collection are fake Maps;
search sync/journal are inert spies. Real server/main, Mongo driver, fs-native,
net, child-process, async-hooks and Docker imports cannot fall through. The
native-import guard is tested directly. Pure utility modules run actual code.

The fake matcher implements only selectors emitted by these exercised paths,
including snapshot `$exists`, locked `$in`, tag-array `$expr` and exact fields.
It does not model Mongo transactions, collation, durability, locks or indexes.
Neither native VM security nor same-user tamper resistance is claimed.

```sh
LOCK_CHARACTERIZATION_EVIDENCE=1 node --test scripts/agent-lock-characterization.test.mjs
# 18PASS, 2future controls explicitly skipped; writes only the fixed own OBSERVATIONS path.
LOCK_CHARACTERIZATION_BUSINESS_RED=1 node --test --test-name-pattern='FUTURE BUSINESS RED' scripts/agent-lock-characterization.test.mjs
# 2expected FAIL: desired future actual-write CAS, unchanged current source.
```

Compiler resolution uses the normal project installation first, then the existing
author-host compiler for this isolated worktree. No hosted CI run is claimed for
this slice; the new test follows the existing scripts test glob. No fresh app
E2E/typecheck or Mongo suite is claimed for this tests-only slice. Scoped syntax,
formatting/source-hash/whitespace checks accompany the frozen commit.

## Next gate

Independent source/harness review. Decide/implement a separately scoped lock
actual-write CAS repair only after acceptance; no behavior fix was authorized in
this characterization slice. Real Mongo conflict and mixed-writer protocol
acceptance remain separate release gates. Original business audit/future cases
retain their historical executed:false entries unchanged; this followup adds
pure VM evidence only. W0 release stays withdrawn pending direct human approval;
no registry, record/permit changes, lease, Docker/Mongo/resource queries or live
household work occurred. Full bd-1fp.1 remains open; coordinator owns tracking.
