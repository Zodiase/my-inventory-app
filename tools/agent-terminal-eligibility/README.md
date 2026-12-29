# Stored terminal semantics — isolated pure candidate

Portable curation on verified master `3b7f11b`; the initial public projection retained accepted `e586361` bytes. The PR200 follow-up narrowly rejects decorated Dates using intrinsic timestamp validation, so current source is not byte-identical to that historical input. Historical 74 references below are fragment provenance, not inclusion of its runtime CAS patch. Compiler/test paths are repository-relative; no native or runtime integration is added.

This directory is UNIMPORTED by the application. It has no adapter, proof-origin
factory, trusted brand, ledger writes, release, replay, index scheduling, waiter,
server, or native database integration. An `eligible: true` result is only a
statement about stored data's semantics. It cannot authorize a no-write operation
or establish acknowledged execution, durability, ownership, or search readiness.

## Additive contract clarification

The bounded stored-data contract selects the following meanings. These are
pure validation rules, not execution or native authority. See the public
[validation and scope note](../../docs/AGENT_SOURCE_TOOLS.md) for provenance and
remaining integration gates.

- `attemptOrdinal: 1` is one logical helper/application invocation, not one wire
  command. No new request ID, body rerun or retry authority is created. Driver
  retransmission/dedup/ack/concern semantics must be separately proved before a
  future adapter could create a trusted private proof.
- Completed success uses closed source-shaped Event keys. Both createdAt and
  completedAt must be actual finite Dates; chronology is not an authority.
- Existing-item update/move/lock/unlock/bindIdentity require the captured before
  with original expected-version and target links. Create/createTag allow before
  absent or undefined only. CreateTag permits absent/undefined itemId, never a
  populated itemId; create and createTag retain deterministic IDs.
- Legacy completed sequence ABSENT or explicitly undefined is unsequenced and
  can be semantically eligible for replay, but contributes no numeric coverage.
  A no-write terminal requires a sequence. Null, NaN/Infinity, string, boolean,
  nonpositive/fractional/unsafe numbers are malformed: prefix zero globally.
  A duplicate valid numeric sequence blocks its group, before either member is
  counted. Unknown states and bad proofs block their positioned group.
- Item/property data is not normalized, stripped or rewritten. Core fields,
  readback hashes and identity links are checked. Unknown nested own data is
  preserved, including custom objects' enumerable data. No custom constructor or
  serialization method is invoked. Unsupported cyclic/accessor/function/symbol
  data and nonfinite values fail closed. This is a deserialized-data API, not a
  security boundary for hostile JavaScript proxies/prototypes.

These choices match source-emitted forms; they do not prove all historical data
satisfies the grammar. Activation compatibility remains a separate gate, with
no data repair/backfill/adoption authorized.

## Modules and purity

`eligibility.ts` exports `storedTerminalEligibility` and
`contiguousTerminalPrefix`. The prefix accepts a complete, coherent ledger
snapshot, not a filtered page. It returns through, blocker location and a closed
reason, and delegates every positioned terminal to the same eligibility check.
It cannot establish the coherence or completeness of a caller's snapshot.

`pinned-semantics.mjs` is generated from exact existing pure source fragments:
service request parsing/canonical/version, device-property request validation,
and item snapshot selector. Its only runtime import is node:crypto. It never
imports service/items/Meteor or the driver. `SEMANTICS_PINS.json` records each
fragment/full-source/output hash and the installed TypeScript compiler version.
`build-semantics.cjs --check` regenerates bytes in memory and checks exact parity.
That developer-only generator reads source and loads the already-installed
compiler, and is not a validator runtime dependency. The generated helper's
request normalizer is used as the original parser does: validation only, without
normalizing the caller's stored record.

New top-level event/proof/release objects are closed and crosslinked. A new
terminal hash is recomputed excluding itself and releaseObservations; every
proof field is checked even when an invalid fixture has a consistent hash.
Release observations allow only the four selected ordered prefixes, deterministic
IDs and fixed facts. Duplicate observations are rejected as stored shape; an
identical retry of an append belongs to future persistence behavior and is not
implemented here. Same-owner observation is valid evidence of unresolved release,
not evidence of availability. Eligibility never interprets release as permission.

Legacy completed checks cover all seven source mutation forms, appropriate
readbacks/versions and target IDs; requested identity binding must be present in
the captured after readback. These are semantic consistency checks, not proof of
business invariants or actual mutation effects. No current public Event schema,
service/backend/items/journal/index/waiter/prototype file was changed.

## Checks

Run the pure suite with Node's test runner on `eligibility.test.mjs`. The test
transpiles the actual new TS module with the existing installed compiler and
imports that output with its fixed generated dependency. Import paths are checked
against the closed allowlist. Tests contain wholly synthetic records and no
Mongo/server/native/household operations. Strict scoped `tsc --noEmit` separately
checks the actual module and declaration graph; transpilation is not called a
semantic type check.

Historical source-mutant controls removed phase or duplicate-group guards and
failed the corresponding assertions. The public scope note distinguishes prior
local validation from unexecuted clean hosted CI. The fixed pure suite is wired
into Script tests; application runtime integration is absent. Native proof,
version rollout, reserve-ACK admission, mixed writers, index/waiter integration,
proof origin and actual durability remain unimplemented/unverified. No W0 retry.

## Prefix repair after independent review

The unsequenced exemption applies ONLY after shared eligibility positively
classifies a valid legacy completed success with an unsequenced result (absent
or explicit undefined input; literal null input is invalid). Every new
no-write, pending, unknown or malformed unsequenced row is unpositioned and
returns global through0, blockedAt null, reason ineligible. This corrects the
4ae517b skip-before-validation defect without relaxing stored validation or
changing positioned numeric blockers. Historical 4ae evidence stays unchanged.

## PR200 Date boundary follow-up

Only undecorated ordinary valid Dates are supported. Own string/symbol/function
or accessor properties and Date subclasses fail before caller-owned methods are
read. Intrinsic Date timestamps preserve ordinary Date epochs. Seven paired pure
controls extend the eligibility suite from69 to76; no origin, durability, native
or application authority is created. Existing prefix/semantic logic is unchanged.
