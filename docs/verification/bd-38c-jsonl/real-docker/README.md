# Actual Docker transport proof

Exact source45844a041ad8de4e8cff4955c7699b0f946083d9 integrates accepted master4139bc8 and signed stop-policy repair d1a2c47. All89 combined script tests pass. App/server source and accepted CI job budget match master4139; only the CLI batch candidate and its documentation/tests differ.

The retained harness compiles current HTTP/service and tag/device utilities, reuses the existing synthetic in-memory unit backend, and runs them in an actual disposable Docker container using the already-local release image. It invokes the actual CLI and Compose/captured-container persistent bridge, bearer authentication, loopback HTTP, request/response frames and exit statuses. Network mode none, zero published ports, read-only code mount/root filesystem; fresh synthetic token is generated locally, used only in the fixture, never printed or retained here.

PASS: create/readback with serial zeros; ordinary not-found rejection preserves all3 ordered frames and permits the later independent lookup; original request ID replays the same item. Actual backend unlock throws once after completing a mutation: real HTTP500/internal_error receipt is retained, exit75 stops before the next request; original-ID replay returns completed. Synthetic backend counters prove no second request and exactly3 items/completed events. No retries or replacement IDs.

Three trials of10 read-only lookups measure approximately1500–1527ms repeated single mode versus169–176ms one JSONL session; median8.66x speedup. Docker daemon exec_create events directly confirm10 versus1 container executions. CLI source accounts for10 host Compose exec launches versus2 host launches (Compose ps + persistent Docker exec). Timings use unwrapped real Docker, not the earlier fake harness.

This is Docker plus actual HTTP/service with an in-memory synthetic backend, NOT full Meteor/Mongo, search-provider, durability/restart, household or production-throughput evidence. It does not establish release acceptance. Test container was stopped/removed, no volumes created, synthetic credential file deleted. Source files remain in the temporary fixture for inspection; they contain no token. Production/preview were not queried or changed by this proof.

Harness contains this host's absolute checkout/dependency paths and is an explicit opt-in evidence runner, not an automatically executed test. It creates only its own inventory-bd38c-real Compose project and cleans it in finally. Run only after confirming no existing fixture owns that project name; do not use against household configuration.
