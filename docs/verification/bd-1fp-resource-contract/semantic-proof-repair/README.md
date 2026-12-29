# Required atomic proof semantics — narrow followup to86425ad

PARTIAL private prototype; independent delta review pending. No production
wiring/route/parser/mutation/ownership behavior change. No legacy data rewrite.

Finding reproduced using the unchanged independent resolver probe: completed
phase=begin was incorrectly accepted as completed. Now it is migration_required,
while phase=domain remains completed. Paired synthetic read-only-store controls23
PASS across prepared, BEGIN, completed, fence-before-BEGIN and fence-after-BEGIN:
valid proof, wrong phase/correlation/link, missing required link; no store rewrite.
The new helper ties atomic kind→phase→stable correlation and attempt presence;
required resolution also binds the actual intent attempt (including absence).
Dynamic observational correlations remain valid in actual history tests.

Actual fresh isolated Mongo4.4.29/driver4.17.2 suite42 PASS, including all prior
history/replay/fence/append-outage/process-loss controls.5627 sanitized transaction
command records retained compressed. 86 scripts/types/scopedlint/format PASS.
Only the validator and contract docs change existing files; support proof harness
and these receipts are additive. No unrelated UI/election/wire tests.

Final fixture uses networknone/0ports; its three exact containers/four captured
volumes are removed and separately checked absent. Prior intentional mutants
from86425 remain historical evidence; they were not rerun for this validator-only
change. Atomic mutation/release/CAS source paths are unchanged; all42 relevant
safety/history controls rerun. Independent paired resolver is synthetic-store
validation, not a claim that an administrator cannot rewrite the database.

Schema remains evidenceSchema1: existing valid86425 records work unchanged;
invalid proofs are rejected, never backfilled/normalized. Full bd-1fp.1 remains
open/unimported/nondeployed with real wire/failover, mixed writers/legacy/business
parity and numeric journal/readiness gates. External wire-fault plan revision is
unexecuted and separately review-gated.
