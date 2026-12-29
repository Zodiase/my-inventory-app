# W0 dormant source / mock preparation

Author-only verification pending independent review; base22872cb remains frozen.
All new files are tools/wire-w0 plus these receipts. Writer/codec/app/package/lock
paths are unchanged. The stage is not an implemented native W0 executor.

31 synthetic mock groups PASS, plus syntax/format/whitespace checks. Fixed plans,
ownership capture before simulated starts/data writes, resource/hash/network
failure gates, exact cleanup/unknown retention, byte preservation, mock pressure/
drain, causal snapshot telemetry, body/replay/session-int64 counters and safe
log/result boundaries are exercised. Real pinned BSON/accepted codec process
synthetic bytes; Docker/net/clock/process/Mongo/workload ports are fake.

No sockets, listeners, Docker/Mongo, real resource preflight, packet faults,
process faults, dependency install or household access. No runtime assets need
cleanup; keep the separate worktree for review. No app/type/E2E or real connection
acceptance claimed. Native adapters, entry artifact bundle and actual immutable
execution permit remain unavailable, not hidden behind a usable runtime flag.

Contract: tools/wire-w0/README.md. Follow gate order: independent harness review,
new concrete W0 no-fault source/resource/capability contract, separate W1 gate.
No blanket seven-case/failover/quorum/live-writer authority. Full issue open.
