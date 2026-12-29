# Session-bound transaction experiment — bd-1fp.1

This is a PARTIAL, unimported source/test slice based on accepted master4139bc8,
following the independently accepted93a68ef resource contract. Existing production
HTTP/service/backend/global agent_locks writer and all app startup files are
unchanged. No deployment, household connection/write, migration, old-event repair,
unlock, deletion, replay, auth or network change occurred.

`createScopedTransactionPrototype` refuses databases outside the
`inventory_scoped_prototype_` prefix and requires explicit isolated-participant
mode plus replica-set/session capability. Its seven scoped_* collections are
separate from production collections. It is not a configurable production backend.
The public v1 parser still rejects dependsOnRequestIds; this experiment adds no
endpoint or live tool.

Each attempt starts one snapshot/majority transaction. It reads the original
request key and returns exact completed replay BEFORE deriving current-state
versions, so completed updates replay after subsequent moves/edits. The adapter
stores the existing service fingerprint plus a separate dependency-aware admission
fingerprint. _id uniqueness protects original request IDs, identity keys and guards.

Authoritative item/tag/identity/ancestor snapshots, dependency and pending-scope
checks, per-resource guard writes, domain changes, before/after audit readbacks,
request completion and idempotent outbox reservation all use the SAME Mongo
ClientSession. Actual existing createAgentService validation/replay/mutation
sequencing is reused with a session-bound raw-Mongo backend; no Meteor collection
helpers are called. The adapter lock/unlock functions perform no database work.
Every participating scope claim writes a guard (including read claims); this is
conservative and can serialize shared read guards transiently, but does not create
a durable global writer row. A brief transactional journal sequence counter also
creates commit contention. Three attempts with bounded backoff rederive/revalidate
from a new snapshot; exhausted conflicts report resource_busy. No throughput or
wait-freedom claim is made.

The current application has GLOBAL case-insensitive tag-name uniqueness. In
addition to the prototype's parent predicate, the adapter guards the global tag
name predicate, preventing duplicate names created under different parents.
Device normalization/patch clearing, leading-zero text, explicit tags/identities
and deterministic create IDs are preserved. Clearing a root parent omits the
containerId field; the actual BSON-null regression was caught and repaired.

Completion reserves one unique pending outbox document inside the transaction.
No external search/network side effect occurs inside it, and replay adds no
duplicate outbox work. A worker, index-readiness integration and idempotent external
consumer are NOT implemented; existing production journal/search scheduling is
untouched.

Unknown commit results never rerun the transaction body or create a new request
key. A majority read of the same original ledger may resolve a completed receipt.
Otherwise ScopedCommitUnknownError retains the original requestId, fingerprint
and scope for caller retention/reconciliation. This is NOT durable quarantine for
a commit that remains unobservable: that unresolved case, replica failover and
actual network fault injection remain release blockers. The tested failure is a
lost acknowledgement injected AFTER a real successful commit; no false rollback
is inferred.

## Actual isolated Mongo evidence

Explicit opt-in harness under docs/verification/bd-1fp-resource-contract/transactions
uses existing local mongo:4 (actual4.4.29), one replica-set member bd1fp, wire9,
logical sessions30minutes, Node Mongo driver4.17.2. Mongo has networknone; the Node
runner and standalone capability control share that isolated network namespace,
with ZERO published ports. No live URI, token or household data is read. The
harness uses this host's installed dependency paths and compiles the source under
test; it is not an automatic CI test or supported deployment command.

Actual transactions demonstrate:

- Two disjoint transactions both reach a barrier after their guard writes before
  either is released, then both commit. This proves actual overlap, not two pure
  admission calls. Same-item/version concurrency admits exactly one writer.
- Missing dependencies block only dependent requests; completed dependencies
  permit them. A synthetic reviewed scoped pending event blocks overlapping
  resources while unrelated writes proceed; it remains pending and unmodified.
- Create/update/move/bindIdentity/createTag/lock/unlock audit/readback semantics
  work, including property clear preservation, locked moves and root move/re-move.
  All seven replay from completed receipts using a new client/adapter; stale
  current-state versions do not defeat replay.
- Abort before commit leaves no item/ledger/outbox effects; the original key can
  subsequently succeed. Losing the successful commit acknowledgement resolves
  the original completed majority-visible receipt without repeating the body.
- Case-insensitive same-name tag creation across different parents admits one.
  Each completed ledger has exactly one pending outbox record.
- Standalone Mongo, mixed-writer mode, household namespaces and unreviewed legacy
  pending scopes fail closed before new domain effects. No legacy event is repaired.
- Mongo monitorCommands retains only command/collection names, hashed lsid and
  txnNumber/start flag. Collection-specific assertions establish item/identity/
  tag/guard/ledger/outbox/commit commands share their transaction/session.

RED controls: removing session propagation ONLY from a disposable compiled copy
leaves1 durable request after abort and fails the zero-effects assertion. Before
the root-clear fix the actual BSON record retained containerId:null and failed
the omission assertion. GREEN receipts retain exact source hashes. Type checks,
scoped lint, formatting and86 existing combined script tests also pass.

Early harness dependency-path/readback assertions were corrected before final
proof; they were not product defects. A bounded retry fix avoids leaking raw112
conflict errors. The final test suite passed; its initial cleanup check found4
owned anonymous Mongo volumes retained after container removal. Exact captured
mount names were proven detached and removed, without a broad prune; harness now
uses explicit volume removal for its own containers. Earlier fixture runs lacked
mount-name receipts, so possible anonymous-volume residuals from those runs are
not claimed cleared. No unrelated volume was inspected or removed.

## Remaining release gates

This is NOT full bd-1fp.1 completion. New-client restart is not process-kill,
replica-set failover or crash-recovery proof. Unresolved commit quarantine,
search/outbox worker/readiness, long-running contention/retry bounds, full
production business-invariant parity and mixed old/new/UI/import writers remain
unproven. The isolated-participant gate deliberately forbids mixed writer use.
Nonparticipating hierarchy/tag writers can violate snapshot predicates and need
reviewed integration before any real-world serializability claim.

Existing unscoped pending history requires owner-reviewed migration evidence;
there is NO automatic expiry, replay, relabel, unlock or delete path. No
production agent_locks row is removed. Full issue acceptance needs independent
source/transaction review and the remaining compatibility/migration/fault tests.
Live deployment still requires NEW explicit user authorization under the ticket.
