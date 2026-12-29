# Isolated wire codec — in-memory component only

This experimental, default-import-side-effect-free module is based on accepted
writer reference f46238ff2eca223e4351a3f3ccc5aa788b3d8c4b. It is **not a proxy**:
there are no sockets, listeners, Mongo clients, process faults, Docker fixtures,
packet drops, replica-set operations or production imports. No app/package/lock
files change. Full bd-1fp.1 and all integration/release gates remain open.

## Contract

`createWireCodec({ bson, limits? })` takes the existing pinned BSON4.7.2 library;
it does not resolve or install dependencies itself. The test harness loads the
already-installed local package at the explicit Mac workspace path and verifies
its version. Dependency source/package hashes are retained in the evidence.
No dependency lifecycle scripts or downloads run.

- `openEpoch()` returns a fresh monotonically increasing connection identity.
  The future transport must bind that ID to the actual connection, never relabel
  an old connection's bytes as a new epoch. Numeric request IDs may be reused
  across epochs; replies pair by epoch, direction and responseTo. Same-session
  commit retransmission correlation additionally uses hashed UUID + exact signed
  nonnegative BSON int64 transaction number, retained as decimal text.
- `feed(epoch, 'client'|'server', Buffer)` accepts fragments/coalesced frames and
  returns complete `{bytes, metadata}` frames. Accepted bytes are independent
  copies, byte-for-byte unchanged. Metadata has allowlisted command names,
  numeric headers/counts, handshake flag, hashed session, exact transaction text,
  boolean reply status/writeConcernError only. No BSON documents, collection/
  database names, raw UUIDs, tokens, identifiers, error text or arbitrary command
  names are metadata. Unknown command name is the fixed string `other`.
- Raw `bytes` necessarily contain the payload needed for future forwarding:
  **never log/JSON-serialize the entire returned frame**. Only metadata/errors
  are sanitized. The caller owns/releases returned buffers; retention by the
  caller is outside this component's buffer bound.
- Legacy OP_QUERY/OP_REPLY is supported only for the pinned initial/reconnect
  handshake subset (admin.$cmd, no selector, one reply document, no reply cursor).
  OP_MSG supports exactly one body and zero or more plain-identifier document
  sequences, either section order. Body/sequence collisions, duplicate names,
  sparse array indexes and ambiguous BSON fail closed. Nested BSON is validated
  structurally before the native decoder; functions are never evaluated.
- Compression negotiation must be empty/absent; OP_COMPRESSED, checksum,
  moreToCome/exhaust, any nonzero flags, unknown sections/opcodes, legacy
  non-handshake messages, dotted sequence paths or unreviewed session shapes are
  explicit unsupported capability errors. This intentionally restricted
  experiment subset is **not a general protocol-compliant forwarder**. In
  particular, unknown optional flags are rejected, not rewritten/forwarded.
  Newer telemetry sections are not silently interpreted as pinned4.4 traffic.
- Every epoch needs a successful uncompressed handshake before other requests.
  Duplicate outstanding request IDs, mismatched/unmatched replies, missing or
  lossy/negative transaction identity, malformed UTF8/length/BSON are fatal.
  Any fatal input poisons the instance and discards retained bytes/correlations;
  no later input is accepted and no partial `feed` result may be forwarded.
  A new instance is a new experiment, not recovery or mutation replay.
- `finish(epoch, direction)` detects truncated buffered frames. `closeEpoch()`
  discards a lost connection's partial bytes/pending correlations and reports
  only counts. Abandoning transport correlation does not resolve a database
  outcome, release application claims or authorize a body retry.
- `status()` exposes bounded state and `canAcceptClient` advisory backpressure.
  Server replies can drain pending requests. This is a pure pressure signal,
  not implemented socket backpressure; the future transport must honor it.
  Over-cap input is an error, never an unbounded backlog or silent drop.

## Fixed ceilings (factory options may only reduce them)

16MiB frame;32MiB buffered/direction;64MiB aggregate retained partial bytes;
32 globally outstanding request correlations;8 active /128 lifetime epochs;
32 frames/feed;16 sections/frame;256 body/sequence documents/frame;8192 BSON
structural elements/frame;32 nesting levels;256-byte cstring keys and128-byte
plain sequence identifiers. Snapshot metadata objects and limits are frozen.
Copies, native BSON decoding and caller-held returned frames incur additional
transient memory; these limits are not a whole-process memory guarantee.

## Verification

Run `node --test tools/wire-codec/codec.test.cjs` on this Mac with the retained
pinned dependency. The suite is entirely synthetic and in memory: no database or
network connection. It tests every-byte handshake fragmentation, coalescing,
sequence order, exact int64 values above2^53, epoch ID reuse, capacity pressure/
drain, malformed/unsupported forms and canary absence from metadata/errors.
The import check rejects runtime-binding module imports. It is a bounded source/
unit check, not proof that a future process never opens a socket.

No app type/E2E/UI/Mongo regression is inferred from these focused tests; the
component is not imported by the app. In-memory fixtures are constructed by a
separate test harness using the pinned BSON encoder. Actual4.4/4.17 handshake,
monitoring, reconnect/bypass, options and coherent causal oracle proof remain W0.
Pinned driver monitoring may use streaming/exhaust messages that this subset
rejects: resolving that capability question belongs to the separately reviewed
W0 gate, not silently passing unsupported traffic here.

## References and next gate

Official structure inspected, not copied as implementation:

- [Wire format](https://www.mongodb.com/docs/manual/reference/mongodb-wire-protocol/)
- [OP_MSG specification](https://github.com/mongodb/specifications/blob/master/source/message/OP_MSG.md)
- [Pinned4.17.2 connection selection](https://raw.githubusercontent.com/mongodb/node-mongodb-native/v4.17.2/src/cmap/connection.ts)
- [Pinned4.17.2 handshake](https://raw.githubusercontent.com/mongodb/node-mongodb-native/v4.17.2/src/cmap/connect.ts)

First independent component review; then a separately bounded coordinator W0
no-fault capability/resource gate; then separately authorized W1 single-reply
loss. No authority for W2–W6, election, quorum loss, live integration or rollout.
