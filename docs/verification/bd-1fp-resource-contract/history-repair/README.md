# bd-1fp.1 immutable-history repair — author evidence, pending independent review

Baseline f058e49c4b238243fec0bef77bb548306a42cd95 remains a historical reference.
Private additive repair only; full issue remains PARTIAL/unimported/nondeployed.

- RED: exact baseline compiled from git show f058e49 completes one synthetic
  mutation with zero immutable evidence rows (expected exit1).
- GREEN: 42 real Mongo checks = original29 plus13 focused immutable-history
  checks. Mongo4.4.29, driver4.17.2, single-member bd1fp, networknone/0ports.
- Same-session traces include prepared_evidence in domain/identity/tag/ledger/
  outbox/intent/claim-release transaction groups. 5627 sanitized command records.
- Negative controls: baseline quarantine and body authorization GREEN. Compiled
  out-of-transaction claim release RED admits overlap after abort; no-early-CAS
  RED enters a losing body but final CAS/conflict still prevents all its commits.
- 86 existing script tests, types, scoped ESLint, formatting and diff whitespace
  PASS. No production module/public parser/package/wiring changes.
- Exact final positive/negative source hashes match the retained candidate.
- Final red+positive+negative fixtures: nine captured container IDs and twelve
  captured anonymous volumes independently checked absent. Other assets untouched.

`red-result.json` explains the historical source override (the generic harness
sourceHashes field alone describes its working tree, not that override).
`first-after-body-fence-timing.json` retains an initial test timing failure: a
killed worker's uncommitted Mongo transaction can still hold a conflict. Corrected
fixture alone sets transaction expiry3s, bounds explicit fence retries20s and
checks retained history/claims during contention; it restores default60s. No
application ownership TTL or automatic release was introduced.

Fault honesty: ACK exceptions occur AFTER actual successful commit; observation
append outages are scoped hook exceptions, not real packet/quorum loss. SIGKILL is
real child-process loss. Expiry is Mongo's transaction abort, not durable-claim
expiry. Prior immutable reservation says unobserved outcome possible; it does not
fabricate an observed exception when the process never caught one. Failed audit
persistence is explicit; terminal-committed claims are already released, whereas
PREPARED owners remain held. See ../../../AGENT_PREPARED_HISTORY.md for schema
and crash-window semantics.

Next gate: independent affected-delta review on the frozen signed followup.
Wire-fault planning remains unexecuted and needs its separate corrections/review.
No live deployment, migration, mixed-writer/business integration, numeric journal
or outbox consumer acceptance is implied.
