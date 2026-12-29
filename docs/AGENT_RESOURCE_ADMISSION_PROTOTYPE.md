# Dependency-aware agent admission prototype — bd-1fp.1

## Status and ownership

Partial source-only contract slice based on accepted master `dab73093`. Recovery
found no earlier candidate in local/remote branches, reachable commit history,
worktrees, canonical source or named draft directories. Existing service and
backend still use the global agent writer. This module is **not imported by the
HTTP service**, adds no tool/API endpoint and removes no lock. No deployment,
runtime restart, household read/write, migration or pending-event repair occurred.

## Implemented contract

`server/agent/resourceScope.ts` parses a proposed mutation envelope using the
existing strict parser, allowing only the additional `dependsOnRequestIds` array.
Caller-supplied resource/scope lists are rejected. Up to 100 nonempty bounded
request IDs are deduplicated/sorted; self-dependency is rejected. No-dependency
requests retain existing fingerprints; adding or changing dependencies changes
the fingerprint. Existing public v1 does not accept the new field yet.

Server-held snapshots derive sorted read/write claims and preconditions:

- Item writes hash the complete current item and enforce expectedVersion. Create
  IDs remain `agent-${version(requestId)}`, with absence precondition.
- Create/move traverse and hash authoritative ancestor items, including current
  and destination chains for moves. Cycles/missing parents/locked moves reject.
  Shared read ancestors do not quarantine unrelated child creation; moving a
  shared ancestor overlaps. Reciprocal moves overlap before cycle validation.
- Assigned tags are read/versioned. CreateTag preserves deterministic ID and
  guards the parent's sibling-name predicate. Predicate guard claims deliberately
  omit expectedVersion; they do not assert that a sibling set is empty.
- Identity keys and current owner are server-derived. Binding to another owner
  rejects. The target item's identity-list aggregate is claimed for audit
  readbacks; binding writes conflict with identity aggregate readers/writers.

Admission first preserves exact completed replay and conflict behavior. It never
resumes an existing pending/indeterminate request. Incomplete/missing declared
dependencies block only that dependent request without reserving it. Pending
scoped records quarantine only overlapping read/write resources; read/read alone
is compatible. Persisted scopes require closed shapes, unique claims, canonical two-string JSON
keys of supported kinds, and kind-specific mode/hash/absence rules. Unknown,
malformed or unreviewed legacy pending scopes fail closed with
migration_required. Completed legacy records still replay.

## Transaction adapter — partial isolated experiment; release gates remain

Pure admission does not reserve anything: two calls over an empty snapshot can
both admit the same resource. A test explicitly demonstrates this limitation.
Do not wrap this prototype in a separate read-then-write lock implementation.

Before deriving any current-state preconditions, the adapter must resolve exact
completed replay by original request key/fingerprint. Re-deriving an already
completed update against changed current state would incorrectly reject replay.

The release adapter must verify replica-set/transaction capability and fail closed
if unavailable. Within one session/transaction it must read authoritative state,
derive scope, check dependencies/replay/quarantine, update shared per-resource
guard documents (including predicate guards), validate domain invariants, reserve
the request, perform all item/identity/tag changes and complete the durable ledger.
Every read/write helper must carry the same session; current Meteor collection
helpers cannot silently be mixed with session-bound raw Mongo calls. Retrying an
aborted transaction must rederive and revalidate the snapshot. Duplicate request
IDs require a unique ledger index, never a new request key.

Resource guard writes are necessary to prevent predicate/read-write skew among
participating transactions. There is no global held writer row. A short journal
sequence counter is distinct from a durable global mutation mutex. Search index
work belongs after commit with durable/idempotent scheduling, not inside a
transaction alongside external effects. Unknown commit results require original
request-key ledger inspection and retained evidence; do not assume rollback or
start a new mutation key. Mongo transactions/commit uncertainty and true concurrent
writes have **not** been tested by this slice.

## Legacy compatibility / migration guidance only

Do not delete agent_locks or relabel pending history because it is old. Existing
unscoped pending events need owning-intake evidence/reconciliation and a reviewed
conservative scope over before-state, request and relevant hierarchy/identity
state. Current state alone can omit resources affected before interruption. If
scope cannot be established, preserve the unresolved migration gate. Historical
rejected-before-write evidence is not permission for automatic replay, deletion,
marking complete or audit rewriting. Completed records/fingerprints/readbacks must
remain unchanged. Version the new ledger format and verify mixed old/new versions
before removing the global lock; old binaries must not run alongside new scoped
writers without a reviewed compatibility plan.

UI/import writers do not participate in proposed guard documents. Their hierarchy
or parent/tag changes may race an agent transaction; this prototype does not make
all household writes serializable. Affected UI/import paths need deliberate
integration or an explicit bounded limitation before release. New operations
such as identity reassignment or tag reparenting need additional derived scopes;
they are not inferred from the seven current mutation operations.

## Evidence and next action

Synthetic tests cover strict schemas, dependency fingerprints, disjoint admission,
overlap quarantine, parent/identity/tag predicates, preconditions and replay after
JSON serialization/restart. Negative control invokes the **actual old service**
with its global writer held: three unrelated-work cases fail before any domain
write; candidate pure admission passes them. This is RED/GREEN at the admission
contract boundary, not proof of a deployed or transactionally complete replacement.
Existing full agent script tests still run unchanged. Evidence is under
`docs/verification/bd-1fp-resource-contract/`.

Next: independent source-contract review; then a separately bounded session-bound
Mongo adapter and disposable replica-set concurrency/restart/commit-uncertainty
acceptance. bd-1fp.1 remains in progress. Live deployment still requires explicit
user authorization under its existing ticket; none is implied by this prototype.


## Latest session-bound experiment

The original pure-contract evidence above remains historical. The new unimported
`scopedTransactionPrototype.ts` experiment is based on accepted master4139bc8 and
runs only isolated prototype namespaces. Actual Mongo transactions now prove a
bounded subset of the adapter contract; see [the transaction experiment](AGENT_SCOPED_TRANSACTION_EXPERIMENT.md) for
exact coverage, RED/GREEN evidence and unresolved release gates. This does not
replace production's backend/global writer or complete bd-1fp.1.
