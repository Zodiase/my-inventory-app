# Isolated v2 immutable history contract (evidence schema 1)

This is an additive private prototype repair against frozen f058e49. Production
startup/service/backend/global lock, public parser, HTTP, identity contracts,
legacy records and numeric journal/readiness remain unchanged. Full bd-1fp.1 is
open; no deployment, household operation, migration or historical repair follows.

## Storage and identities

`prepared_evidence` only exposes inserts and reads in the module: no update,
upsert, delete, TTL, global counter, owner eviction or background writer. The
namespace requires protocolVersion=2 AND evidenceSchema=1 in its closed capability
marker. initialize refuses an older nonempty namespace before creating new
collections or changing its marker. There is no backfill.

Each immutable event has a unique composite ID of ORIGINAL requestId, generation,
kind and phase correlation; it retains fingerprint, authoritative scope/digest,
phase, schema/version, timestamp and a fixed non-payload observation. BEGIN/domain
correlation uses a SHA256-derived hash of the private token, never the token.
Random phase IDs correlate observations, not new mutation identities or body
resumption capabilities. Atomic prepared/begin/completed/fenced events have
stable kind-specific IDs. A repeated outside-transaction append is accepted only
if all content except the newly proposed timestamp matches the existing valid
record. Conflicting IDs fail closed without modifying either record. Atomic
terminal/BEGIN history is checked when resolving an intent. Missing proof is not
reconstructed. Same-OS-user direct database access can alter any collection;
insert-only module behavior is not a database permissions/security boundary.

## Required proof semantics

Required atomic records bind kind, phase and stable correlation together:
prepared / prepare / prepared (no attempt link); begin_reserved / begin / begin
(required matching attempt hash); completed / domain / completed (required
matching attempt hash); fenced / fence / fenced (matching hash only when fencing
an active BEGIN, absent when fencing before BEGIN). Required lookup also binds
exact original key, fingerprint, generation and authoritative scope/digest.
A syntactically valid phase enum with the wrong meaning is migration_required,
not acceptable terminal proof. Valid observational events keep dynamic phase
correlations. This corrects validator semantics without changing storage schema,
backfilling records or changing mutation/ownership behavior. It is data-proof
validation, not protection against an administrator rewriting all database data.

## Crash windows and facts

- PREPARE derives its authoritative scope inside the short transaction; a separate
  majority phase_reserved event is confirmed after derivation and before commit.
  An atomic prepared event commits with intent and claims. Crash before external
  reservation cannot commit this transaction. Reservation without a later terminal
  fact means only that an unacknowledged/unobserved outcome is possible.
- BEGIN phase reservation precedes its short transaction. Its immutable
  begin_reserved event commits with the activeAttempt CAS and mutable attempt
  projection. This is durable before the first domain body. Restart never resumes
  that stored authorization. Domain phase reservation precedes its body/commit.
- completed history commits in the SAME session as domain/identities/tags/ledger,
  terminal intent, outbox, mutable attempt completion and claim release. Append
  failure aborts all those transactional effects. Fence history likewise commits
  atomically with positive generation CAS, projection and exact claim release.
- A service-observed commit/ACK exception appends outcome_unknown BEFORE positive
  resolution can be returned, even if the ledger immediately proves completion.
  A correlated resolution_observed event preserves both facts. Confirmation-read
  failures and new invocations unable to resume an active attempt also record
  the observed uncertainty if storage is available. Positive replay/fence
  observations append stable resolution events without rewriting prior records.
- A process killed before its catch cannot record that it observed an exception.
  Prior phase/BEGIN reservation survives; the event explicitly admits an
  unobserved/unacknowledged outcome. Do not manufacture an observed-ACK event
  after restart. Later positive resolution/fencing adds new evidence.
- If majority storage is unavailable during an observation append, the error
  explicitly has auditPersistence=failed. Prior durable history remains. Ownership follows the actual atomic outcome:
  PREPARED holds claims; completed/fenced has already released them. The failed
  observation itself neither releases claims nor authorizes success/body replay.
  The fact may be absent from durable history. This gap is exposed, not hidden by
  claiming a durable catch. Later resolution can coexist with that prior possible-
  unobserved-outcome reservation. There is no independent filesystem log/outbox
  architecture or claim to persist a fact while all durable storage is unavailable.

## Verification and limits

The exact f058 baseline completes one mutation with zero immutable evidence rows:
that is the focused RED. The repaired suite covers historical safety checks plus
immutable completion/replay, immediately resolved domain and BEGIN ACK errors,
unknown/fence/repeated resolution, real process loss/restart, append failures,
atomic terminal rollback, conflicting IDs, schema refusal and missing proof.
Deliberate raw corruption is confined to synthetic databases. ACK errors are
injected AFTER a successful commit; audit outages are scoped API hook exceptions,
not actual network/quorum failures. Real packet loss/election is still untested.
The first added after-body crash/fence test correctly encountered resource_busy
while the killed worker transaction still held its intent write. The corrected
fixture uses transactionLifetimeLimitSeconds=3 only for that disposable case,
bounds positive fence retries to 20 seconds, checks retained history/claims
through contention, then restores the fixture default 60 seconds. Expiry aborts
the Mongo transaction; it never expires durable application ownership. The
original failed timing receipt is retained. Existing negative controls remain meaningful: release outside the transaction
leaks ownership on abort; removing early CAS permits unauthorized body entry but
final CAS/Mongo conflict still prevents committed losing effects.

The module makes no claim of complete business parity, mixed-writer participation,
legacy migration, actual failover recovery, numeric journal compatibility or
consumer/readiness delivery. Those remain independent release blockers.
