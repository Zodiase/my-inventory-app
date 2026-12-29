# Strict persisted-scope repair

Follow-up to independent review of cccdf59ab139e0a179ff3290fa5245abb6a35413.
All three reported unknown/malformed-key cases are reproduced in the new test.
Pre-fix focused run fails with the unknown future-resource being admitted.

Resource keys must now be canonical two-string JSON tuples using the five
supported kinds. Closed scope/claim shapes and unique keys are required. Identity
IDs must be hashes; item/tag IDs are bounded/nonempty; only root tag-siblings may
use an empty ID. Hash/absence/omission and read/write rules are kind-specific:
null item/tag state is allowed only for deterministic create IDs, identity absence
only for a write, identity-list aggregates require a hash, and sibling predicate
guards must be write-only with the version field omitted. Unknown coverage fails
closed with migration_required before overlap comparisons.

The new regression covers reported negatives plus malformed tuple/shape, unknown
kind, duplicate keys, invalid modes and absence cases, with positive JSON-roundtrip
claims for update/create/createTag/bindIdentity so valid scopes are retained.

Final: 10 focused tests PASS;82 full script tests PASS; app types/scoped ESLint/
Prettier/whitespace PASS. Historical original receipts are preserved. No service,
backend, HTTP parser, Mongo schema, global lock, runtime or deployment changes.
The prototype remains unimported. Docs explicitly require completed replay before
current-state scope derivation in the future adapter. Real Mongo transaction,
restart, unknown-commit and mixed-writer guarantees remain unimplemented.

Next gate: existing independent verifier delta recheck; full bd-1fp.1 remains open.
