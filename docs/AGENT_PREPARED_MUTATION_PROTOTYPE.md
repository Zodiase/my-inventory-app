# Durable PREPARE / BEGIN / fencing prototype — isolated v2

## Status and boundaries

Reviewable PARTIAL prototype against frozen a0e6c33, including the coordinator-
approved [BEGIN refinement](AGENT_V2_BEGIN_REFINEMENT.md). Neither c3/a0 reference
modules nor production HTTP/service/backend/startup/public parser are changed.
`preparedMutationPrototype.ts` and its private session backend have no production
startup import, route, MCP tool or live configuration. Existing global agent
writer remains intact. No household connection/read/write, deployment, migration,
old ledger repair, index inspection, auth/network change or consumer was performed.

Only database names beginning `inventory_prepared_prototype_`, explicit isolated-
participant mode, a fresh version2 capability marker with evidenceSchema=1 and replica-set capability
are accepted. Nonempty unversioned namespaces (including legacy collections),
unknown capability fields, standalone Mongo and nonparticipant/household modes
fail closed. These are prototype misuse gates, not authorization to connect to a
household server. Tests use a genuinely isolated network namespace.

Private factory methods are initialize, prepare, inspect, execute and fence.
There is NO caller-provided scope, attempt-token resumption, lease expiry, TTL,
automatic body replay or automatic new-key retry. inspect returns terminal=false
for absence; it never claims absent means aborted. Attempt tokens stay in server
storage/current invocation, not the view/error evidence or a public input field.

## Implemented storage and transitions

- `prepared_intents`: unique ORIGINAL requestId, immutable parsed payload and
  dependency-aware fingerprint, canonical server-derived scope/digest, generation,
  revision, state and private activeAttempt. Terminal receipts retain exact outcome.
- `prepared_claims`: versioned resource tuple rows with bounded compatible owners
  (requestId/generation/mode/scopeDigest). Read/read grants coexist; write overlaps
  reject. Capacity64 rejects atomically without eviction. Schemas/owner/intent
  consistency are validated; missing/orphan/generation-corrupt ownership is never
  healed or expired automatically.
- `prepared_attempts`: one durable reservation per original key/generation with a
  fresh private server token. State reserved/completed/fenced is committed with
  the corresponding intent outcome. A new invocation seeing any activeAttempt
  cannot resume, even if it can inspect stored data through an admin fixture.
- `prepared_items`, `prepared_tags`, `prepared_identities`, `prepared_requests`,
  `prepared_outbox`: session-bound domain, exact before/after event and one unique
  pending outbox row. Tag initialization includes production's global unique name
  index/collation en/strength2; exhaustive Unicode business parity is not claimed.

PREPARE uses a short snapshot/majority transaction to discover exact original-key
replay, validate completed dependencies, derive item/tag/identity/ancestor scope,
insert immutable intent and grant all owners atomically. Matching duplicates
rediscover the intent; different original-key content conflicts. No body is
possible before positive majority confirmation. An unknown PREPARE result retains
the original key and can become visible late; absence permits neither body nor
fencing an imaginary record.

BEGIN uses a modifying CAS on the SAME PREPARED key/generation/fingerprint/digest,
requiring no activeAttempt, and atomically inserts one attempt reservation. Only
the current winning invocation that created and confirms the same fresh token,
without ever entering the body, can proceed once. An unknown BEGIN may be resolved
by that invocation's positive token confirmation. If confirmation is unavailable,
it stops; all new invocations see the durable active slot and cannot run the body.

The domain transaction first resolves exact completed replay, then verifies every
owned claim, generation and active token, rederives the exact authoritative
footprint, and performs a real modifying intent CAS BEFORE entering the body.
Changed parent/tag/identity snapshots or lost ownership reject without unclaimed
effects. Existing createAgentService sequencing/parser and device helpers are
reused through raw Mongo helpers sharing this SAME ClientSession. All item,
identity, tag, pending/completed ledger, receipt, outbox, terminal intent, attempt
state and release of exactly its generation's owners commit atomically. Final
intent CAS and claim-row writes also prevent late stale transactions committing.

No numeric journal counter or held global writer row exists here. Per-request
outbox only; public numeric journal/readiness compatibility is an unresolved
release gate, NOT silently weakened or replaced in production.

An explicit fence transaction verifies original content/schema/ownership and
modifying-CASes the SAME prepared intent to a higher terminal generation, appends
a positive fencing receipt, marks its attempt fenced and releases only its own
claims atomically. A late old BEGIN/body must write the same intent and cannot
commit if the fence wins. If the domain wins, fencing finds the saved completed
receipt instead. Absence/read failure/time does not release ownership. A fenced
key cannot automatically execute again; this prototype offers no retry workflow.

Known-abort PREPARE/BEGIN/fence transactions have at most3 bounded attempts using
the same original key (and same local token for BEGIN). No retry follows commit
uncertainty. Domain bodies have NO automatic retry, even after a known abort;
conservative quarantine remains until explicit positive fencing. This sacrifices
liveness to avoid silently repeating an attempted body. A majority-visible exact
completed receipt may resolve a lost domain acknowledgement without body replay.
Read errors or other unresolved outcomes retain original-key/fingerprint/scope
error evidence backed by durable intent ownership.

## Immutable audit-history repair after f058e49

The frozen f058 reference retained ownership but overwrote attempt projection
state without a separate immutable event trail. That required-contract gap is
repaired in [the audit-history contract](AGENT_PREPARED_HISTORY.md). Attempts remain
a mutable projection; `prepared_evidence` is insert-only and authoritative for
historical reservation, terminal, observed uncertainty and resolution facts.
Old f058 capability markers are refused, not backfilled or silently upgraded.
The historical 29-check receipts below stay unchanged; repaired exact-source
receipts are in `docs/verification/bd-1fp-resource-contract/history-repair/`.

## Historical f058 disposable Mongo acceptance

Evidence: `docs/verification/bd-1fp-resource-contract/prepared-v2/`. Final exact
source hashes match both positive and negative fixtures. Existing local Mongo
image is4.4.29, one-member replica set bd1fp, wire9; Node Mongo driver4.17.2. Mongo
runs networknone; Node runner/standalone control join its isolated namespace, ZERO
published ports. No live URI/config/token or household payload was read. Raw drift
writes below are deliberate synthetic faults, not mixed-writer integration.

29 checks pass, with5231 sanitized command/collection/hashed-lsid/txnNumber trace
entries establishing collection-specific same-session domain/identity/tag/ledger/
outbox/terminal release:

- All seven mutation operations, device patch/clear/leading-zero text, omitted
  optional fields (no BSON-null parent placeholders), root unset,
  exact replay across a new client, and per-request outbox with no numeric counter.
- Same-key concurrent PREPARE/disparate-content conflict; same-key concurrent BEGIN
  reserves one attempt and invokes the body once.
- PREPARE acknowledgement loss AFTER actual commit preserves durable ownership;
  overlap blocks and disjoint work proceeds. An actual transaction paused before
  PREPARE commit is absent to the observer; no fence/abort is inferred, and its
  later commit plus injected ack loss is rediscovered safely.
- Unknown BEGIN acknowledgement with positive same-fresh-local-token confirmation
  invokes once. Unavailable confirmation leaves active slot/claims; a new client
  cannot resume. Explicit fencing is terminal.
- Acknowledgement loss AFTER successful actual domain commit resolves the saved
  receipt. Injected known abort BEFORE the network commit leaves no domain/ledger/
  outbox effects but retains durable quarantine and prevents another body call.
- Actual old-snapshot domain versus fence races in both winner orders: fence-first
  produces no losing body/effects; domain-first forces the competing fence to
  abort, then returns completed replay. BEGIN-versus-fence ordering is also tested:
  late BEGIN loses; BEGIN winning its initial write conflict can still be fenced
  explicitly before body, invalidating that authorization.
- Actual separate Node child SIGKILL after confirmed BEGIN, before body and after
  body/before commit. New clients find prepared intent/active attempt, never resume
  the body, and unrelated writes commit without waiting for a numeric counter.
  This does NOT assert Mongo kept the dead client's transaction alive; durable
  quarantine remains independent of whether Mongo aborts it.
- Fence ack loss AFTER actual commit is terminal on new-client inspection. A
  known pre-network fence abort rolls back terminal state AND claim release.
  An unavailable per-intent outcome read blocks overlapping preparation while
  disjoint work commits; it is a targeted injected read error, not quorum loss.
- Parent/tag/identity drift, stale token/generation, capacity64, orphan ownership,
  legacy/mixed-writer/household/standalone gates, missing/completed dependencies
  and unreviewed capability fields fail closed as appropriate, without repair.

### Decisive negative controls and their limits

Only disposable compiled JS copies are modified; source TS is unchanged.

1. Move claim release outside the transaction. After an injected abort the target
   and request ledger have no effects, but ownerCount becomes0 and an overlapping
   update is WRONGLY admitted. The normal baseline retains2 owners and blocks it.
2. Remove the early modifying intent CAS, adjusting final revision bookkeeping so
   the fault does not merely break every transaction. A fence-winning old snapshot
   now enters the body once; normal baseline enters0 times. Crucially the FINAL
   intent CAS/Mongo conflict still aborts ALL domain/ledger effects. This is a RED
   authorization invariant, NOT proof that removing one redundant write permits
   both commits or causes data loss. That stronger claim is explicitly false for
   this control.

Type checks, scoped lint, formatting, syntax and86 existing script tests pass.
The two final fixture runs removed6 owned containers and8 captured anonymous
volumes; mount IDs were captured before removal, no broad prune or unrelated
volume access. The initial negative helper used an overlong test-only database
name; corrected before final negative results. Earlier historical prototype
anonymous-volume residuals are not claimed cleaned by this stage.

## Executed versus unexecuted / release limits

The matrix marks actual Mongo races, real child crashes and explicit fault hooks
separately. ACK hooks throw AFTER real successful commits; known-abort hooks throw
BEFORE a commit network call. No hook is described as real packet loss, unknown
server outcome, replica failover, multi-node majority loss or eventual late commit
from a dead session. Actual late PREPARE/domain schedules are paused concurrent
Mongo transactions with explicitly controlled release, not wire-fault injection.

Still unexecuted/full issue blockers: real network/driver ambiguity and multi-node
failover/quorum scenarios; production mixed UI/import/background participation;
legacy migration/reconciliation and approved same-key retry policy; exhaustive
business/index/collation parity; numeric journal/search readiness and outbox
consumer. Business parity audit signed Home1778e7c remains applicable: UI property
replacement differs from agent patch, lock meaning must not broaden, full-chain
strictness differs from legacy broken-chain repair, and production actual lock
helper CAS differs from this prototype.

Independent review of the frozen source and actual receipts is required before
any integration. Full bd-1fp.1 remains open. Live deployment still needs new explicit
user authorization. No production global writer or historical audit is modified.
