# Dormant W0 integration candidate

SOURCE/MOCK/LOCAL-ARTIFACT preparation only. No native authority, approval record,
activation pin or runtime permission is installed. Both the historical native
gate and this slice's `ACTIVE_APPROVAL` remain null. Default/import paths do no
native I/O, and no CLI/env/JSON record can activate a null policy. New code lives
only in tools; the production app, HTTP agent and global writer are unchanged.

The candidate contains one integration controller, fixed native port source,
source/payload/record validation, probe and usage observers, phase-aware cleanup,
entry composition and a closed native child-receipt schema. Native factories
require an internally registered capability before loading native modules. Pure
record/proof/resource validators are not authority constructors. Mock ports and
synthetic native-schema JSON are validation tests, not runtime evidence.

## Proposed native sequence (unexecuted)

1. Coordinator approval/record, all host and bundle source hashes, fixed daemon
   socket, existing image digests, owner-name absence and exclusive journal.
2. Two empty named owned volumes and one capped, read-only network-none probe
   anchor. Capture exact IDs/mounts before start. Volume mounts are RO/nocopy;
   no driver, listener, Mongo or runner yet.
3. Positive VM MemAvailable, both actual volume filesystem availability, and
   independently correlated active Docker.raw host backing filesystem space.
   Cgroup cap and VM availability are distinct. No historical locator fallback.
4. Fresh positive measurements before larger allocations, initial owned usage,
   then Mongo/readiness and one runner. The runtime observer records one body,
   replay, roles/routes, wire commits, and a coherent eight-collection causal
   snapshot. The snapshot barrier is captured from the witness session before
   startTransaction, independently of the first-read afterClusterTime.
5. Initial/startup/interval owned usage monitoring; stop work/owned workload on
   excess or unknown. Captured-only cleanup has its own finite deadline after
   run expiry. Unknown creation/existence/ownership retains dependencies.

The controller starts the runner once, waits for it and validates its receipt;
it does not run a second body through docker-exec. Probe output is bounded and
initial log readiness is polled only finitely. Probe-check and usage actions are
read-only observations. No mutation retry, owner change, privilege escalation,
service endpoint, network exposure, household URI or credential transfer exists.

## Resource/provenance policy

MemAvailable accepts exactly one kB field from /proc/meminfo, with an independent
256 MiB cgroup cap. Both exact RO ext4 mounts require distinct mount IDs and
positive BigInt bavail×bsize; free bytes are not summed across shared storage.
A settings DataFolder locator is accepted only when the resolved Docker.raw is
open by the selected Docker backend and that backend also owns the resolved
fixed daemon socket. Only selected locator metadata is returned as hashes.
Unknown layout, process identity, permission or measurement fails closed.

Owned volume usage uses lstat allocated blocks, bounded entries/depth/time and
rejects observed symlinks/crossmounts. Writable container layer size, bounded
control files and a conservative 128 MiB log reserve are separately included in
the 2 GiB target. The target is not a hard quota or reservation: observation and
stop latency permit overshoot. All three container roots are RO; only the two exact Mongo volumes are RW.
See [the permission policy](../../docs/verification/bd-1fp-resource-contract/w0-integration-preparation/PERMISSION_POLICY.md) and the exact conditions and limits below.

## Remaining execution gates

- Independent frozen source/artifact/resource-policy review, explicit native
  W0-only permission and coordinator-provisioned approval policy/registry. None
  exists in this slice. The loader validates metadata; it does not independently
  authenticate a Codex conversation. Registry issuance/provenance is an external
  operating gate. There is no security claim against arbitrary same-OS-user code.
- The approved source permission policy/ECI UID mapping, actual entry-file readability and
  owned Mongo directory traversal must be positively proven. Do not add DAC,
  chown, privileged mounts or erase/chmod data to make a failing probe pass.
- Actual current settings/socket/backend/disk layout and selected CLI behavior;
  actual VM-vs-cgroup memory provenance, mount type, availability and freshness.
  Locator code has no fallback to total allocation or the historical disk path.
- Actual Node/driver/optional-module, legacy handshake/monitoring/reconnect/ALS,
  backpressure/no-bypass/session/wire/causal-snapshot compatibility. Omitted
  optional driver integrations remain omitted; no runtime library was loaded.
- The traversal rejects observed symlinks, device drift and unreadable
  paths, but adversarial same-user path replacement races are not proven absent.
  It is restricted to fresh private synthetic volumes and the fixed workload;
  it is not a general secure filesystem walker. Concurrent directory changes
  can stop the run conservatively. No file contents are inspected by the meter.
- Polling is one active check, no backlog, nominally 1 second with a 20-second
  observation timeout. Timed-out reads may finish late; authority stops subsequent
  fresh work. Stops/cleanup are themselves bounded and can retain resources.
  No hard storage quota or absolute instantaneous capacity guarantee is claimed.
- Process restart does not adopt old ownership or replay workload automatically.
  The durable journal survives; separately authorized recovery handles unknowns.
- Current mock/native result schemas remain distinct. A runtime flag alone is
  rejected; positive synthetic schema controls do not prove a database outcome.

No W0 run, probe allocation, resource query, native driver/binding invocation,
Docker/build/pull, socket, Mongo connection, process fault, installation,
household operation or live configuration change occurred. Local bundle
compilation/copy/hash/mode/static checks are the only artifact operations.
W1-W6/election/quorum, production writer integration, business/mixed-writer,
numeric journal/readiness and legacy gates remain open. Full bd-1fp.1 stays open.
