# Isolated durable PREPARE/BEGIN/fence prototype

Read docs/AGENT_PREPARED_MUTATION_PROTOTYPE.md and AGENT_V2_BEGIN_REFINEMENT.md. This is PARTIAL, unimported source-only work, not full issue or deployment acceptance.

positive-checks.json retains29PASS plus exact fault limits; session-commands.jsonl retains5231sanitized command/collection/hashed-session/transaction entries. Positive runtime receipt records exact source hashes and isolated Mongo4.4.29/driver4.17.2 topology. Negative controls use the SAME main/backend hashes and disposable compiled variants only. One leaks ownership and admits overlap after abort; another permits body authorization after fence but final guards still prevent ALL committed effects. Do not claim both commits or data loss from the latter.

Both final fixture runs removed their3ownedcontainers+4capturedanonymousvolumes (6/8total). Earlier historical residual volumes are not broadly pruned or claimed absent. Harnesses are explicit opt-in, host-path-specific evidence runners; they create isolated scratch databases and no published ports. They are not CI-default tests or household clients. Existing86scripts/type/scopedlint/format/syntaxPASS; c3/a0/production runtime source parity retained.

executed-matrix.json separates actual races/process crashes/injected ack/read/abort hooks from UNEXECUTED wirefault/failover/mixedwriter/legacy/journal/consumer/retry-policy release gates. No household data, live config, network, migration, audit repair or global lock removal. Independent exact-head review next.
