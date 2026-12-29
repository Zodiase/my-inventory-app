# Isolated v2 BEGIN refinement to a0 — coordinator-approved, not a live change

The a0 contract remains a frozen reference. PREPARED alone does not say whether a
body has already been authorized. Before its first body, the winning CURRENT
invocation must reserve one server-owned activeAttempt on the SAME original intent
key/PREPARED generation/fingerprint/scopeDigest, and append one immutable attempt
reservation, in a short majority transaction. The token is private correlation,
NOT a new mutation requestId or caller-resumable capability.

Only that invocation, which created the fresh local token and has never entered
the body, may proceed after positively confirming its exact token and ownership.
An unknown BEGIN keeps the same token/key; it neither manufactures another token
nor authorizes a body without positive proof. A new invocation/client/process
that finds activeAttempt must return exact replay, indeterminate or explicit
positive fencing; it NEVER resumes/reexecutes, even if it reads the stored token.

Every domain transaction must verify the same generation+activeAttempt and modify
the original intent in the same session as all domain/identity/tag/ledger/outbox
and terminal claim release. A winning fence invalidates late BEGIN and late body.
Known-abort/transient policy will conservatively retain quarantine rather than
silently rerun a domain body. PREPARE/fence-only aborted transactions may retry
with the same original key; no retry follows an unknown commit result.

Required actual isolated-Mongo controls include same-key concurrent BEGIN (one
body), unknown BEGIN/confirmation, process loss before and after body, new-client
no-body-replay, both BEGIN/fence winner orders, stale token/generation, and retained
claims when an outcome read is unavailable. Fault provenance must distinguish
injected pre-network calls from ack loss after successful commit and real Mongo
races. Numeric journal/readiness, mixed writers/legacy migration and production
business parity remain explicit release gates. No public parser/import/deploy or
household operation is authorized.
