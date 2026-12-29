# Durable unresolved-commit quarantine — proposed contract, not implementation

Status: DESIGN + deliberately RED characterization of frozen c3c8204. Coordinator
review and independent protocol review are required BEFORE implementation. This
adds no runtime import, endpoint, mutation path, migration, ledger repair, unlock,
delete, timeout expiry, body replay, new mutation key or production configuration.
Existing scoped prototype and production service/global writer stay unchanged.

## Why the current experiment is insufficient

A domain transaction's pending ledger/guards are invisible outside that
transaction until commit. If its client disappears, caller-memory
ScopedCommitUnknownError evidence can disappear too. A majority-visible completed
ledger proves exact replay; absence cannot establish abort or prevent a late
commit. Mongo transaction locks and session lifetime are not durable application
quarantine. Three actual isolated-Mongo RED characterizations retain these gaps,
including a separate Node process SIGKILL. Commit/read exceptions in the third
case are injected before a network commit and during resolution, NOT actual
network loss, late commit or replica failover proof.

## Proposed durable records

Use an explicit NEW protocol version in an isolated namespace. Do not reinterpret
c3, production pending history, old locks or legacy fingerprints as this protocol.
A reviewed capability marker must identify ALL participating writers; mixed
UI/import/old binaries and unreviewed legacy records keep the deployment gate shut.

- **Intent** keyed uniquely by ORIGINAL requestId: immutable protocolVersion,
  canonical parsed request/fingerprint, dependency keys, server-derived canonical
  resource footprint + preconditions/scopeDigest, initial generation and created
  evidence. Mutable fields are generation/fenceRevision, state, exact completed
  receipt or positive fencing receipt. Retain immutable attempt/resolution events;
  do not overwrite the fact that uncertainty occurred. No TTL.
- **Resource claims** keyed by canonical resource tuple: owners contain original
  requestId + generation + mode + scopeDigest. Read/read ownership is compatible;
  read/write and write/write are exclusive. Grant with conditional writes in the
  same PREPARE transaction as the intent. No caller-supplied footprint. Bound owner
  lists and resource counts; capacity exhaustion rejects rather than evicts.
- **Mutation ledger + outbox**: unique original requestId, matching fingerprint,
  scope/generation/attempt correlation, exact before/after readback and terminal
  outcome. Successful domain, identity/tag changes, ledger, outbox, intent terminal
  state and claim release commit in ONE transaction. Outbox is durable/idempotent;
  no external side effect or consumer is introduced by this design stage.
- **Attempt identity**: server-owned correlation (including original key,
  generation, opaque attempt ID and Mongo session/transaction metadata). It is NOT
  another mutation requestId and never authorizes body replay after uncertainty.
  Restart does not assume a new driver can resume an old ClientSession.

## States and transitions

`PREPARED(g)` holds claims durably before any domain attempt. An in-flight domain
attempt does not remove or weaken it. Optional append-only attempt-start evidence
may describe execution, but is not permission to release ownership.

`COMPLETED(g)` contains the exact committed receipt and atomically releases its
claims. `FENCED_NO_COMMIT(g+1)` contains positive fencing evidence and atomically
releases old-generation claims. It means no old-generation domain transaction can
commit after this fence; it does NOT claim no request was ever attempted.

Local `UNKNOWN` is a reporting condition, not a replacement for durable PREPARED
ownership. An unknown PREPARE or fence result cannot be converted to a local
"aborted" state. Keep the original key and immutable evidence. No automatic TTL,
lease expiry, new-key resubmission or body replay is allowed.

### PREPARE

In one short snapshot/majority transaction, first discover original-key replay or
existing intent, check exact fingerprint/dependencies, derive authoritative scope,
conditionally grant compatible owners and insert the intent. The original-key
unique index and resource claim writes prevent same-ID or overlapping concurrent
PREPARE transactions both succeeding incompatibly. Duplicate same-key/content
PREPARE discovers the existing durable intent; different content conflicts.

Do not execute a domain body until a matching PREPARED key/fingerprint/generation/
complete footprint is positively majority-confirmed. If PREPARE commit is unknown,
absence authorizes neither the body nor claim release. Rediscover only the same
original key; a late PREPARE may still become visible. Atomic insertion means it
cannot leave granted claims without its intent in a normal participating crash.

### Final mutation

Before effects, in the SAME session/transaction:

1. Read original terminal ledger for exact replay BEFORE current-state derivation.
2. Verify PREPARED state, generation, fingerprint, scopeDigest and EVERY owned
   claim token; no clock-based lease grants authority. A process nonce is not a
   substitute for durable generation ownership.
3. Rederive authoritative scope/preconditions from current snapshot. Require exact
   canonical keys/modes/versions, including current+destination ancestors, tags,
   global name predicates, identity key+aggregate. Any drift rejects without domain
   effects and retains quarantine. Do not silently expand/replace a stale footprint
   or write an unclaimed resource; future re-PREPARE policy needs separate review.
4. Perform an ACTUAL modifying CAS on the intent's original key + PREPARED state +
   generation/fenceRevision. A read-only check or optimized no-op update is NOT a
   fence. Every allowed domain transaction must write this exact intent document.
5. Apply all domain/identity/tag changes, complete unique ledger/outbox, mark intent
   COMPLETED and release exactly its own generation claims atomically. No helper
   may escape the session; no external index work or numeric global counter belongs
   inside an ambiguously committed domain transaction.

Participating hierarchy/identity/tag mutations must themselves own the relevant
write claims. This prevents parent/tag/identity changes from silently making a
prepared footprint incomplete. Nonparticipating writes are an explicit exclusion,
not inferred serializability. An orphan owner/missing intent or unknown schema
fails closed on affected resources and raises integrity review; no auto-repair.
Unreviewed legacy coverage prevents activating this protocol at all.

### Recovery and positive fencing

A majority-visible matching completed receipt resolves exact replay, including
when current domain state has since changed. Absence alone stays UNKNOWN.

Proposed **explicit** fencing is a NEW transaction, not an audit rewrite or
"assume aborted" command. Read original intent + ledger, require protocol/fingerprint/
generation/claim ownership, then modifying-CAS the SAME intent document from
PREPARED(g) to FENCED_NO_COMMIT(g+1), append resolution evidence and release exactly
old-generation claims in that transaction. A completed ledger discovered instead
returns replay. This operation must be separately reviewed before implementation.

The proof obligation is write/write conflict on that intent: every possible late
old domain transaction must modify it at generation g inside the same transaction
as ALL effects. If the mutation commits first, fencing must observe COMPLETED or
abort/retry its stale snapshot. If the fence commits first, any old mutation's
intent CAS/write conflicts or fails, so none of its domain/ledger effects commit.
No compatible history permits both commits. Missing this shared write, relying
on an existence read, releasing guards in a separate transaction, or allowing an
old writer to omit the intent INVALIDATES the proof.

If fencing commit is itself unknown, no caller releases claims locally. Rediscover
original terminal state. A positively visible COMPLETED or FENCED_NO_COMMIT is
usable; absent/unreadable state remains quarantined. After a positive fence this
stage authorizes NO body rerun, automatic retry or new mutation key. Any later
same-key retry policy is a separate reviewed contract.

If the outcome oracle is unavailable, a writer touching an owned resource fails
closed, retains evidence and claims, and does not invoke the body. Disjoint
writers inspect their own resource owners rather than depend on a successful
global scan/oracle for every unrelated intent. Loss of the entire Mongo majority
naturally prevents all writes; that is distinct from one unresolved intent.

## Crash-window matrix

| Window | Durable evidence / allowed action | Required race/control |
| --- | --- | --- |
| Before PREPARE commit | No body permitted; rediscover original key only | Crash before insert/commit, no domain effects |
| PREPARE commit acknowledgement unknown | Intent+claims may commit late; absence is unknown | Same-ID concurrent PREPARE, different-content conflict, late prepare |
| PREPARE confirmed, before body | PREPARED footprint remains after any client/process loss | Actual process kill + new-client claim discovery |
| Body active before commit | PREPARED remains visible; domain/ledger uncommitted | Owned parent/tag/identity drift rejected; no unclaimed effects |
| Domain commit unknown | Either PREPARED persists or atomic terminal COMPLETED exists | Both commit-then-ack-loss and not-committed/read-unavailable branches |
| Resolver/fence racing old transaction | Both MUST modify same intent/generation | Old wins⇒completed replay; fence wins⇒all late old effects abort |
| Fence commit acknowledgement unknown | Never locally release; rediscover terminal positive proof | Ack/read fault on fence, process restart, no TTL release |
| Restart / oracle unavailable | No process memory needed for footprint; scoped fail-closed | Overlap blocked, disjoint succeeds without old oracle |
| Terminal replay after subsequent edits | Original receipt retained, not derived current state | Original key/content replay; mismatched fingerprint conflicts |

## Journal/search compatibility — unresolved release gate

The c3 shared numeric journal counter can become a global contention point inside
an unresolved transaction. Do not hide this by leaving shared sequence allocation
inside the ambiguous domain transaction. This proposed protocol only reserves a
unique per-request durable outbox; it does NOT change or weaken existing public
numeric journalId/search_not_caught_up semantics. A reviewed ordered-journal/search
readiness integration is still required before production compatibility. No
consumer, new live token format, dropped barrier or API change is authorized here.

## Evidence, review gate and unexecuted acceptance

`commit-contract-red` retains three executed RED cases against unchanged c3:
transaction-local evidence invisible before body; actual separate-process kill
loses visible footprint; explicitly injected pre-network commit+majority-read
failures leave only caller-memory error evidence. The harness expects case exit1
and verifies all three are assertion RED, not module/connection errors. Its own
successful exit means characterization completed, NOT protocol acceptance.
Fresh isolated Mongo4.4.29/driver4.17.2 uses networknone/zero published ports; three
owned containers and their four captured anonymous volumes were removed. A syntax
error in the initial RED-runner proxy was corrected before these receipts.

The acceptance matrix JSON marks executed current-c3 failures separately from
proposed future protocol tests. No fencing/PREPARE implementation or successful
late-commit/real network-fault/failover proof exists. Independent review must assess
state/claim invariants, every crash window, fencing proof, same-key concurrency,
footprint drift and numeric-journal compatibility before a bounded implementation
stage. c3 remains frozen reference; full bd-1fp.1 remains open and live deployment
still requires new explicit user authorization.
