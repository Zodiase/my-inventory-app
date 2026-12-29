# Proposed unresolved-commit protocol and deliberately RED baseline

Read docs/AGENT_UNRESOLVED_COMMIT_CONTRACT.md before interpreting results. No v2 PREPARE/fencing implementation exists. Existing c3c8204 adapter/resource scope and production service/backend remain byte-identical.

Actual disposable Mongo characterization executed3assertion failures against c3: no durable footprint before body, footprint absent after separate Node process SIGKILL and new-client observation, and caller-memory-only evidence after explicitly injected pre-network commit + majority-read exceptions. Case runner exits1 intentionally; harness verifies all3areRED (not infrastructure errors) and returns successfully for characterization only. These are NOT passing protocol acceptance tests. Commit/read injection is not real Mongo lost commit/network/failover proof.

acceptance-matrix.json separates these executed failures from10proposed unexecuted protocol race/ownership/drift/journal cases. Runtime receipt includes exact source hashes, isolated network/topology metadata and3ownedcontainers/4capturedvolumes removal. Harness is explicit opt-in and host-path-specific; no default test/production invocation or household connection. A test-proxy syntax error was corrected before final execution.

Existing86script tests remainPASS; no runtime source diff from c3. New docs and failing acceptance cases require coordinator+independent protocol review before any broad implementation. Numeric journal/search compatibility remains an explicit unresolved release gate. No lease expiry, TTL unlock, ledger repair/deletion, new-key resubmission, automatic body replay or production import/deploy is authorized.
