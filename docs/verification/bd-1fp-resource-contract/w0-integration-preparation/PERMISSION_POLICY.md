# Approved source-only permissions and export sequencing

The immediate coordinator approved this source/mock policy and reconciled the
independent conditional resource/permission design reviews. It is not permission
to run a container, probe, driver, resource query or VM-root operation.

## Process and filesystem policy

All three isolated containers have explicit configured UID0:GID0, cap-drop ALL,
no-new-privileges and read-only root filesystems. There is no privileged flag,
userns-host, PID-host, Docker socket, extra host mount or extra capability. The
only RW mounts are the two exact owned Mongo volumes. Direct entrypoints remain
node/mongod. `--nounixsocket` disables the unused Unix socket path so the proposed
mongod does not need a /tmp socket on its RO root. If the pinned process needs
other scratch space, startup fails; there is no tmpfs/mount/permission fallback.
Actual pinned compatibility remains unexecuted.

Configured UID is not effective-identity proof. Proposed runtime observations
parse actual Node self and Mongo PID1 status/maps/executable/version. Positive
identity requires UID/GID/groups/capability/no-new-privileges checks and retains
UID/GID mapping/executable hashes. Mongo identity is collected from only its
captured container before replica initialization; Node identity precedes driver
loading. Effective access and ECI mapping still need actual W0 proof. Inability
to read or traverse an owned path is unknown/failure, never zero bytes or a
reason to grant DAC/chown/privilege or alter data permissions.

## Private originals versus nonsecret exported copies

The private control/journal stays0700 with0600 new journal files. It is never
mounted into a fixture or chmodded for readability. A separate probe version and
baseline version contain only four new copied metadata files: closed approval,
record, phase-specific ownership and a closed readiness/hash manifest. No raw
journal, environment, credentials, private Docker configuration or workload data
is exported. There are no hardlinks or symlinks and no original-inode permission
changes. The export functions reject unknown keys/paths, secret-shaped extra
fields, hash/mode/symlink drift, partial state and duplicate publication.

## Exact lifecycle

1. Verify external record/source/bundle, existing images/socket/owner absence;
   exclusively create the private journal/control path. Create/capture volumes.
2. Create a fresh private0700 `entry-probe` staging directory. Docker-create the
   stopped anchor with a RO bind to that exact phase directory; inspect it as
   not-running and capture its actual ID/mounts before starting anything.
3. Materialize closed NEW metadata files exclusively in the private stage,
   fsync each, and write/fsync the final hash/ready manifest. Freeze the version
   to0555/files0444 and fsync the directory. This final read-only mode is the
   publication commit: readers require both the complete manifest and0555 mode.
   Validate it again before start. A crash before publication leaves an unusable
   private/partial version, not an authorized record to resume automatically.
4. Start the anchor only after publication. Never modify that version again.
   Initial probe, later probes and usage processes all see this same immutable
   probe view. Mongo starts only after positive resource proof.
5. Before Docker-creating the runner, create a DIFFERENT private baseline stage.
   Capture the stopped runner's ID, publish/freeze its complete five-resource
   ownership snapshot identically, validate and only then start it once. The
   running anchor's mounted probe version is never changed.

No mounted running version is made writable or edited. Preparation is restricted
to a never-started owned container and a new private version; actual Docker mount
lifecycle/visibility and crash durability are W0 capability checks. A mismatched
running state blocks publication/start. Same-OS-owner adversarial interference
is outside the security claim; metadata/source validation is not authentication
of a chat message. Coordinator approval/registry provenance remains an external
operating prerequisite, and the activation policy remains null here.

## Resource monitoring

RO probe views inspect only exact own volume mounts; nocopy/empty-volume,
UID/GID/mode, cgroup/VM memory and BigInt filesystem evidence are mandatory.
Freshness is checked again immediately before larger allocations. Thresholds do
not reserve capacity. Usage accounts allocated blocks with entry/depth/time and
no-follow/device guards, owned layers, bounded control exports/journal and a
conservative log reserve. Pending own metadata writes reserve bytes; missing
committed journal/version paths are unknown rather than zero.

The2GiB target is not a hard quota. Poll/query/stop latency and late read completion
can permit overshoot. One active check/no backlog, a20-second observation budget,
finite captured-only stop/cleanup and retained unknowns bound the proposed
response. Node/Mongo permissions, mappings, backing-file locator, CLI version and
actual transport remain unexecuted and must fail closed if unsupported.
