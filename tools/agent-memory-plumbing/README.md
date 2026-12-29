# Fixed-memory adapter preparation

Portable curation on verified master `3b7f11b`; the initial public projection retained accepted `7319392` bytes. The PR200 follow-up narrowly repairs Date/array validation and confirmation; it is no longer byte-identical to that historical input. Historical 74 references below are fragment provenance, not inclusion of its runtime CAS patch. Compiler/test paths are repository-relative; no native or runtime integration is added.

UNIMPORTED SOURCE/MOCK prototype. This cannot connect to Mongo. Default/native
modes return HELD before reading fixture/context properties or constructing ports.
The only executable path uses fixed, private in-memory functions and opaque
WeakMap-owned handles. There are no injected IO callbacks, driver instances,
connection strings, credentials, app imports, native constructors or listeners.

This is not a trusted proof factory, eligibility validator, actual raw adapter,
terminal protocol integration or release authority. Every outcome says
`runtimeProof: false`. `observed-memory` means a fixed mock returned data; it does
not mean a server acknowledged a write, journal persisted, majority read happened
or a real lock was released. Deliberately malformed protocol DATA can be planned
in tests because this slice only validates identity preservation and plumbing.

## Ownership and entry boundaries

`createMemoryFixture('FIXED_MEMORY_TEST_ONLY', seed)` is a source-test factory.
It creates known memory client/database/collection/session identities. Registry
membership and owning-client relationships are checked; forged/foreign sessions
or fixture-shaped objects are rejected. Seeds contain only supported synthetic
plain data/Dates and closed per-stage fault enums. Accessors, functions, cycles,
proxies and custom instances are rejected without invoking supplied code. Nothing
accepts a caller's IO operation or a native client/session constructor.

`prepareMemoryPlumbing(mode, fixture, session)` returns HELD for every mode other
than the explicit fixed-memory mode. Even that mode requires registered handles.
The immutable captured original fixture event must match each command's context.
A changed `_id`, fingerprint, sequence, request, before, itemId or createdAt is
rejected before any command. Input plans are cloned so later caller edits do not
change an in-flight synthetic plan. Unsupported EJSON/BSON/instance conversion is
not silently simulated; real compatibility remains unexecuted.

## Finite methods

- `snapshotCas`: one logical call per original ID in this fixture, snapshot
  selector and fixed `$set` lock/modifiedAt, updateOne/no-upsert, same session,
  explicit `{w: majority, journal: true}`. Retains full acknowledged/matched/
  modified/upsert fields, including matched1/modified0. No numeric-wrapper
  inference and no origin brand.
- `readItem`: primary, majority and the same fixed memory session. This is an
  option assertion, not causal ordering evidence.
- `terminalWriteAndReadback`: original pending-qualified ID/fingerprint/sequence
  plus original request/before/itemId/createdAt selector. Sets ONLY the proposed
  six mutable terminal fields. The input terminal core is DATA, not proof of
  prior CAS0 or a valid terminal transition. A full raw acknowledged matched1
  result and exact expected synthetic readback are needed for the memory-only
  confirmation. Update0, malformed/unacknowledged/throw/concern or read mismatch
  remains uncertain and cannot enable the memory release stage.
- `releaseAndObserve`: only after exact same synthetic terminal confirmation,
  one exact-owned deleteOne (no unsupported upsert option), full raw result,
  then one primary/majority/session owner query. Unknown delete still gets one
  observation, never a retry; even a later positive absence cannot erase an
  unknown result in this bounded mock. Same owner or unknown query is uncertain.
  A different owner is preserved and is not a claim of global availability.

All private ports return promises and are awaited. One-shot stage guards are
process/fixture-local, shared by adapters from that fixture. Concurrent mock
invocations exercise the guard but prove no native concurrency, restart or
at-most-once protocol. There is no service/body rerun, new mutation ID or automatic
retry. Logical call counts are not wire counts; metadata explicitly says
internalWireCount UNMEASURED.

## Evidence, inspection and source references

`inspectMemoryFixture` is test-only access to fixture-owned SYNTHETIC command and
payload DATA for exact assertions. It must not be used as a household diagnostic
or log. `memoryMetadata` and uncertain/denied results contain only fixed roles,
methods, stages and counts; no selectors/request IDs/payloads/raw errors. There
are no logs. Canary controls distinguish detailed test data from diagnostic
metadata. Closed faults model throws, unacknowledged/malformed results, concern
errors and local apply-then-throw; these are not actual ACK-loss/network faults.

The selector expression body is byte-equal to pinned74 items.ts. The a1d3578
text audit's selected Meteor bundled driver6.16.0 public update/delete/read/session
and writeConcern surfaces inform the option shape only; no driver is loaded,
no driver4 runtime/session cast is used, and no same-client native guarantee is
inferred from memory handles. Before any real adapter: exact effective versions,
logical invocation versus internal retries, server dedup, concerns, causal
ordering, EJSON/BSON transforms, observer/refresh/search scheduling, interruption,
restart/admission and durability all remain UNEXECUTED gates. The memory module imports no eligibility component or running application;
portable test composition separately loads the current hash-pinned eligibility derived from historical e586. W0 remains withdrawn pending direct
user approval; this prototype is not a workaround.

See the public [validation and scope note](../../docs/AGENT_SOURCE_TOOLS.md).
Detailed local receipts remain outside this public projection. The fixed memory
suite is wired into Script tests; there is no application runtime or public schema
integration.

## PR200 validation boundary follow-up

Dates must be ordinary valid Dates with NO own string or symbol keys; timestamp
comparisons use the intrinsic Date operation without reading a supplied method.
Array subclasses are rejected before cloning. Plain dense/empty/sparse arrays
and enumerable extra data properties remain supported. Confirmation compares
all admitted own keys (including length and index presence) and nested values,
so an extra-property edit or undefined↔hole change after confirmation denies
before any release command and retains the synthetic owner. No normalization or
real release authority is added. New paired controls extend the memory suite
from60 to77 cases. All outcomes remain runtimeProof false.
