# Proposed W0-only activation and resource contract

**DRAFT / UNEXECUTED.** Source assignment from coordinator
01a0e625-deaa-7792-8930-c8649c432096. No native activation, resource query or W0
execution is authorized by this document. Writer/codec/adapter references remain
frozen; no live service, household database or production path participates.

## Pins without a circular self-hash

The current host source is outside the immutable fixture bundle. Its eventual
frozen Git revision and source-file digests can be recorded in a separate
coordinator-approved activation record after both artifacts exist. The bundle
manifest hashes only its payload files; the external activation record is not
part of that payload or its hash. The activation record would name:

- exact reviewed host source revision/digests, fixture bundle root, owner UUID,
  manifest digest and all source/compiled/dependency/image pins;
- exact approved W0-only ownership, start/end times, independent cleanup end,
  fixed topology/socket route, resource bounds, and output schema version;
- original approved source/verification references and the concrete execution
  authorization. A CLI switch, environment flag or self-authored record alone
  must not supply it.

The 380be52 bundle's gate is literally null and cannot be enabled by this record.
A future reviewed activation implementation must read a separate, fixed-path,
read-only coordinator-approved record and confirm its own/bundle pins before I/O.
The host verifies the complete bundle before any fixture creation; the fixture
entry must verify the same external record and manifest before binding sockets
or loading the driver. That is a future source change and review, not something
implemented or authorized here. No secret signing token or host credential is
copied into the fixture. Provenance/approval is an operating boundary; read-only
modes are not protection against the same OS owner. The retained old bundle is
historical and must not be relabeled active after a gate change.

## Fresh preflight that still needs a native implementation

Current preflight is a guarded mock port only. Future execution needs bounded,
nonsecret actual observations, retained before writes:

| Gate         | Required observation                                                                                                                                           |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owner        | Fresh full UUID, exclusive 0700 control directory; exact names/labels absent before creation, no shared fixture lease                                          |
| Bundle       | All bytes/digests and read-only modes, exact root, no symlinks/extra files; host revision/source pins match reviewed candidate                                 |
| Docker       | Fixed executable/socket route verified; daemon reachable without host credentials, empty owned CLI config; no auto-pull/build                                  |
| Images       | Both exact digests already present; actual Node/Mongo versions compatible; no substituted tags                                                                 |
| Dependencies | Driver 4.17.2/BSON 4.7.2/source/compiled pins verified; omitted optional integrations cannot be silently required                                              |
| Memory/disk  | At least 6 GiB usable available memory and 10 GiB free backing storage, measured in the correct Docker VM/backing-store context, not inferred from host totals |
| Isolation    | One owner network-none anchor; Mongo/runner share only its namespace, zero published ports, no host network or household URI/config; exact caps and mounts     |
| Authority    | Positive concrete W0-only permission and unexpired reviewed run/cleanup leases; no active writer/prod route involved                                           |

No such native capability/resource observations were performed in this slice.
Unsupported monitoring/legacy handshake/compression/streaming must stop the
baseline rather than bypass the codec. Actual AsyncLocalStorage routing,
backpressure and coherent witness/session telemetry remain unproven.

## Finite topology and time/resource limits

Exactly three containers (anchor, Mongo, runner), two explicitly named local
volumes and one read-only fixture bundle mount. Mongo digest remains
`sha256:52c42cbab240b3c5b1748582cc13ef46d521ddacae002bbbda645cebed270ec0`;
Node digest remains
`sha256:1898d4a5faea00281665b4292384302bde068ebbb1cd953148dadcf09b24f56d`.
The inherited fixed plans cap Mongo at 1 GiB/1 CPU and each Node container at
256 MiB/0.5 CPU, 128 PIDs, no capabilities, no-new-privileges, and local logs at
10 MiB ×2. Mongo cache is 0.25 GiB, oplog 64 MiB. No dependency acquisition.

Run lease at most 10 minutes; each operation at most 20 seconds; readiness at
most 10 checks and a 20-second aggregate deadline, no mutation retry. Cleanup
has at most 120 seconds after the run end and is independently bounded. Child
receipt at most 1 MiB; metadata audit at most 4 MiB/8192 records; frozen codec
and bridge memory limits remain. Target owned storage at most 2 GiB. Docker local
volume hard-quota support is not proven; the native stage must specify and verify
a bounded usage probe/stop policy, or retain this as a resource-execution blocker.
A target budget must not be called an enforced disk quota.

## Run authority versus cleanup authority

During run, every operation checks the monotonic observed clock and run lease.
Creation, starts, replica initialization and entry collection stop on expiry.
Only the current controller's captured and provenance-verified IDs can enter
cleanup. Cleanup phase has no creation/start/initialize/workload transition; only
ownership/existence confirmation and exact stop/remove/absence verification are
allowed until its deadline. Ownership, unknown daemon outcomes and dependencies
remain conservative. Expired cleanup authority retains assets and reports them;
it does not grant an indefinite cleanup lease or allow a new owner to adopt them.
A late daemon create may survive a timed-out CLI. No absence or deadline alone
proves that it did not happen. Unknown identity means retain the expected
role/name plus all potential dependencies for separately authorized recovery.

Ownership receipts must be durable before every start/write. Keep exact IDs,
selected mounts, labels, image/network/port/read-only observations, bundle/source
pins and timestamps; never raw Docker environment, credentials or workload
payloads. Cleanup receipts distinguish removed, positively absent, and retained
unknown assets. Do not perform broad enumeration, prune, unknown-volume removal,
TTL eviction or automatic tracker/service repair.

## Runtime gates and expected W0 result

Independent frozen host-source review comes first. A future native activation
and resource-preflight implementation must itself be reviewed, followed by a
specific coordinator W0-only permission. The actual no-fault run must prove
pinned handshake/reconnect compatibility and no bypass, zero injected faults or
protocol rejection, one body and original-key replay, coherent causal snapshot
across the eight collections, and terminal claim release. Count real commit
retransmissions separately from body count. A closed mock receipt is not proof
of those facts. Do not accept current `runtimeExecuted:false` mock output as a
native result; native result schema/validation needs its own reviewed transition.

W1 requires a separate later gate. W2–W6, reply loss, blackout, election/quorum,
production writer integration, mixed writers, numeric journal/readiness, legacy
migration and household operations remain excluded. Full bd-1fp.1 stays open.
