# W0 source / mock-I/O preparation — not an executable runtime baseline

Base: frozen accepted codec22872cb and isolated writerf46238f. This directory adds
source and synthetic mock tests only. No app/package/lock/codec/writer changes,
new dependencies, sockets/listeners, Docker/Mongo services, resource queries,
process faults or wire experiments were executed. Full bd-1fp.1 stays open.

## Entry and dependency boundaries

`createW0Preparation().run()` returns `not-run` with no adapter reads/I/O unless
`{run:true,mode:'mock-only',owner:<fresh UUIDv4>}` is supplied. Runtime mode is
unconditionally held. There is no CLI runner, environment activation flag,
native network/Docker/process adapter, shell fallback or implicit install/pull.
Calling the module directly or importing it does not start work. The injected
ports are trusted mock code, not an OS security boundary or authentication of
arbitrary caller-supplied JavaScript. No native adapter is bundled in this stage.

Only run/mode/owner are options: no URI, credentials, live project, config path,
network or image selectors. The namespace is inventory*prepared_prototype* plus the FULL32 owner hex
characters (61 UTF8 bytes); there is no UUID truncation or weaker writer prefix.
Generation and preflight enforce that exact owner-bound shape and the less-than64
byte database-name limit. Fixture names keep the full hyphenated owner.
All endpoints are fixed loopback27017/28017 INSIDE the future isolated fixture;
they are not a user-facing app link. Configuration pins codec/writer source,
Mongo driver4.17.2, BSON4.7.2 and retained immutable Mongo/Node image digests.
Pins come from prior source/dependency/fixture receipts, not a fresh runtime probe.

## Modules and intended flow

- `config.cjs`: fixed pins, loopback endpoints, numeric ceilings and immutable
  create-not-start plans: networknone anchor; one Mongo and one read-only Node
  runner share ONLY its namespace, zero published ports. Only Mongo data/config
  get writable owned named volumes; fixture artifact mount is read-only. Root
  memory ceilings total1.5GiB, CPU2, pids128/container (within plan caps).
- `runner.cjs`: no-I/O default and mock-only gate; strict namespace/hash/version/
  resource/endpoint checks; fresh-owner checks; exact container IDs / fixed owned
  volume names; inspect owner/name/image/network/ports/mounts; persist only
  sanitized ownership before any simulated start or database write. Capture
  failures cannot proceed. Unknown creation identity/ownership is retained,
  never removed by guessing a name or sweeping other resources.
- Plans are declarative: `/fixture/inert-anchor.cjs` and `/fixture/w0-entry.cjs`
  are future artifact entrypoints, **not built runnable files in this stage**.
  Artifact state must be `mock-only-not-built`. `insideOwnedRunner` receives a
  fixed serializable W0_BASELINE directive, not a closure to execute on the host.
  A future native executor must run `scenario.cjs` in that owned namespace using
  a separately reviewed immutable artifact bundle and native bindings.
- `bridge.cjs`: dormant pass-through logic over injected mock socket interfaces.
  Accepted frames go unchanged to the fixed peer. Pressure pauses the source;
  drain resumes it. Owned queues + reported socket buffers + codec partial bytes
  have a32MiB bridge ceiling, transactions<=256. Unsupported forms poison/close
  the experiment, never silently bypass parsing. This is only mock-tested socket
  behavior, not proven Node/TCP backpressure or real reconnect support.
- `scenario.cjs`: normal first client/close/reconnect/replay, exactly one body;
  zero fault/drop counters; uncompressed handshakes; exact int64/session commit
  request/reply counters; fixed F/F-reconnect bridge route and direct witness
  route checks; matched successful commit replies. No fault policy or W1 code.
- `witness.cjs`: a majority synthetic control barrier precedes ONE primary
  snapshot transaction reading intent/ledger/domain/outbox/claims/history/
  identities/tags. Completed state requires old owners released. It checks
  original identity/fingerprint/generation/history, receipt agreement and
  telemetry: shared session/exact int64 transaction, first read concern snapshot
  and afterClusterTime>=barrier, positive majority commit. It never treats absence
  as abort. Telemetry adapters and majority behavior are mocked here, not proved.
- `audit.cjs`: closed metadata/log schema, fixed strings, validated IDs/hashes/
  int64s and4MiB cap. Raw BSON/bytes/tokens/DB names/session objects/errors/env/
  host mount paths are never copied to logs. Child result fields and types are
  checked before a receipt can include them. Returned codec raw frame buffers
  are used for mock forwarding only, never logged.

## Limits, failure and cleanup contract

Plan budgets: stage10min, case/operation20s; mock clock enforces guard paths,
monotonic time and deadline classification. Actual cancellation/late native
callbacks remain an unimplemented adapter acceptance gate. A timed-out create
can have an unknown outcome and is retained, not guessed absent. No retry/new
owner is silently manufactured. Resource preflight requires6GiB memory/10GiB
backing storage available; measured owned fixture budget2GiB. These are fake
values in tests, not current host allocation evidence.

The controller captures exact resource metadata before starting Mongo, rechecks
ownership at cleanup, stops/removes only those resources, checks exact absence
and retains uncertain resources/dependencies. It never prunes, resets shared
volumes, inspects raw env or cleans by prefix. Client/listener cleanup failure
prevents a stale successful baseline result. Unknown existence is not absence.
This is mocked cleanup evidence, not proof any actual assets were removed.
No runtime assets were created; only the owned worktree/evidence remain.

## Verification and unresolved runtime work

Run `node --test tools/wire-w0/w0.test.cjs` on this Mac using retained BSON4.7.2.
31 mock groups cover no-I/O default/runtime denial/native-import guard, fixed
plans, capture-before-start/write, normal reconnect/byte preservation, coherent
snapshot/int64 metadata, pressure/drain, protocol-capability abort, wrong scope/
ports/hash/version/resources, failure cleanup, unknown ownership/existence,
deadlines, disk budget, bypass, invalid child output and canary sanitation.
No types/app/E2E/Mongo/failover acceptance is inferred from these tests.

Before any W0 execution: independent source/mock review; exact native adapter and
artifact source/hash review; actual resource/image preflight; durable ownership
receipt sink and container-only executor; timeout/cancellation and late-create
outcome handling; pinned-driver options, handshake/streaming/exhaust capability,
no F bypass, real pressure/reconnect and coherent causal snapshot witnesses.
Native streaming/exhaust is unsupported by the frozen codec and must block W0
until a separately reviewed capability choice, never get passed through silently.
The current hard-held runtime mode must not be flipped as routine configuration.

Gate order: independent harness review -> new concrete coordinator W0 NO-FAULT
contract only -> separate W1 single-reply-loss gate. No W2-W6/election/quorum,
production route/writer deployment, migration or household authority follows.
Official mechanism references remain in the accepted Home wire-planv2; this
stage implements mock contracts, not new claims about Mongo failure semantics.

Namespace correction to historical e60: its longer wire_w0 marker produced69
bytes. The repair is source/mock-only; no database was created or renamed.
Reference: [MongoDB database-name limit](https://www.mongodb.com/docs/manual/reference/limits/#mongodb-limit-Length-of-Database-Names).
