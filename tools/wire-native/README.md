# W0 native adapter source preparation

This is **partial source/artifact preparation**, not an executable W0 baseline or
permission to run one. `ACTIVE_W0_CONTRACT` is null. Imports, default entry calls,
and a caller-supplied native flag/contract perform no native I/O. The previous
mock-only orchestrator remains unchanged and cannot be used as a native runner.

The new source contains fixed-argument, no-shell Docker commands; bounded child
process handling; an exclusive, fsynced ownership journal; loopback socket role
checks; Mongo client/session wrappers and metadata-only transaction telemetry;
and an entry composition for the frozen W0 scenario. Container creation forbids
pulls and published ports. Owned images, IDs, mounts and labels must match before
start, replica initialization, or cleanup. An uncertain creation/ownership result
is not a deletion authorization. The host child environment is an allowlist;
no host credentials or private service configuration are loaded. The fixed Docker
socket path is a future capability assumption, not a verified current route.

`build-bundle.cjs` explicitly compiles/copies already-installed local dependencies
into an owner-specific read-only directory, with source/dependency/artifact hashes.
It does not install dependencies or invoke the native adapters. Its default call
has no I/O. `verify-bundle.cjs` explicitly checks that local artifact against its
manifest; it is not a container or runtime verification. Optional driver modules
for authentication, compression, native BSON and encryption are omitted. No
require-resolution or syntax result proves the actual driver handshake works.

## Checks

`node --test tools/wire-native/native.test.cjs` uses fake process, filesystem,
Docker, socket and Mongo adapters only. The combined codec/W0/native suite has
96 passing tests: 47 codec, 33 W0 preparation, and 16 native-source groups.
The two additional session/workload controls use fake driver classes, not a
Mongo connection. Imports are checked with native module loads denied; a mock
authority cannot fall through to system bindings. The process tests exercise
bounded stdout and owned-child timeout termination using injected timers/children.

## Remaining execution gates

- No reviewed native host controller composes resource preflight, artifact
  verification, exclusive ownership journal, fixture setup, readiness, scenario
  result validation and cleanup into one bounded run. The individual adapter
  functions are dormant and are not that controller.
- Fresh Docker/VM memory, disk, image/socket/topology/version/ownership capability
  proof is missing. No resource queries were performed in this slice.
- The contract and bundle must be reviewed and revised explicitly before any
  activation. A native flag or environment variable cannot activate this build.
  A future activation must account for bundle/source pinning without a circular
  self-hash, and permit narrowly owned cleanup after the run lease expires.
- Socket backpressure, AsyncLocalStorage propagation through the real pinned
  driver, monitoring/reconnect/legacy handshake compatibility and lack of bypass
  remain unproven. Unsupported streaming/protocol forms must fail, never bypass.
- The existing scenario sees only F/F-reconnect/W client routes; upstream bridge
  sockets are checked and retained separately in the network adapter. No route
  evidence is actual until a separately authorized native run.
- Native timeout cancellation only signals the owned Docker CLI child. A late
  daemon creation may survive; retain its uncertain identity rather than infer
  it absent. Native adapter cleanup is not tested against Docker.
- Files are read-only review artifacts, not tamper-proof against their OS owner.
  This is an isolated participating-writer prototype, not a production boundary.

No sockets, Docker commands, containers, Mongo sessions, resource probes, fault
injection, household records, live configuration, app dependencies, or production
writer paths were used or changed. W1–W6/election/quorum, production integration,
numeric journal/readiness, mixed writers and legacy migration remain outside this
slice. See the evidence folder for exact source base, hashes and retained assets.
