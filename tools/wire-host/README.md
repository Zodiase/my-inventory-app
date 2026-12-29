# W0 host-controller source composition

This is a dormant, **guarded-mock-only** host controller. It composes the frozen
380be52 Docker and journal adapters with injected bundle, resource and clock
ports. It does not provide or invoke native implementations for those ports.
`ACTIVE_W0_CONTRACT` remains null, default/import paths do no I/O, and a native
flag is rejected before any port operation. No native runtime is authorized.

The sequence is local bundle verification, owner/image/hash/socket/topology and
resource preflight, exclusive journal setup, two named volumes, network-none
anchor, one-member Mongo fixture, readiness, and one runner. Every returned ID is
verified and durably captured with mounts before a start or replica write.
Starting the runner executes its fixed entry exactly once. The controller waits
for its exit and reads one bounded log receipt; it never docker-execs a second
baseline. Child output must pass the closed metadata/proof/audit schema and a
1 MiB limit before any content is returned. Raw errors/stdout/stderr are not
logged or copied into failure receipts.

Run and cleanup are separate private phases. Lease expiry prohibits fresh work.
Cleanup has its own finite later deadline and can only inspect/stop/remove
already-captured owned IDs, with ownership reconfirmed by the frozen adapter.
Reverse cleanup respects runner→Mongo→anchor→volumes dependencies. Unknown
creation retains all possible dependencies, and unknown existence/ownership
retains that resource and the remaining dependency chain. No retries, new
owners, guessed IDs, broad prune, orphan scan or unknown-asset deletion occur.
The exclusive ownership journal and bundle are retained as evidence, not removed
by the controller. Filesystem journal setup failure authorizes no fixture work.

The tests use fake clock, process/Docker executor, filesystem and resource ports;
real Docker/session/socket bindings are never invoked. Tests cover success,
preflight drift, authority/lease/default guards, timeout/late creation,
lease-expired cleanup, unknown existence, ownership changes, receipt rejection,
exclusive journal failure, secret-canary redaction and one-body execution.

The controller intentionally accepts only mock resource and child-runtime
receipts. This prevents treating the mock composition as a native runner merely
by supplying a flag. A separately reviewed native port/activation composition
and concrete execution contract are still required. The proposed protocol and
missing real capabilities are in `ACTIVATION_DRAFT.md`; it is not active policy.
The OS owner can forge injected ports or modify files. These guards constrain
this prototype's normal entry path; they are not a security boundary against
arbitrary same-user code.
