# bd-38c audited JSONL candidate

Base dab73093efddb9c3e45673b7aa0eb97729a4fe03; own worktree /private/tmp/inventory-bd-38c.
Optional --jsonl uses one Compose ps/config resolution and one captured Docker
exec process; actual bridge handles one authenticated loopback request at a time.
No API, app, auth guard, network binding or deployment changed. Single-request
unwrapped response and existing exit behavior remain compatible.

Transport tests execute the actual old single client and new bridge under a
fake Docker executable with mocked fetch and persistent synthetic audit receipts.
The fixture PATH contains only that fake executable, so failure cannot fall through
to native Docker. Requests, versions, serial text, device properties, MAC arrays,
clear values and response/request correlation are checked unchanged. Tests cover
all supported operation names, explicit mutation guard, replay/content conflict,
recognized pre-write rejections, unknown transport stop/no retry, auth/indeterminate stop, malformed/
empty/oversize/UTF-8/array lines, CRLF/final EOF, chunk splits, large replies,
startup failures, shell characters as data and the actual15s fetch deadline.

Existing server/service tests remain part of the full script suite; transport
mocks do not prove a new Meteor/Docker deployment. No real Docker or household
read/write operation was used by the batch tests or benchmark. App TypeScript and
browser suites are unchanged and were not rerun locally for this JS CLI-only
change; fresh PR checks remain separate before any integration/release.

Benchmark:20 synthetic reads ×3 repeats, complete response identity/order checked.
Docker-client starts fall20→2; recorded median speedup about6.7×. This measures
subprocess startup amortization on Node22, not real Docker/Meteor throughput or
household-write latency. Raw samples and limitations are retained in benchmark.json.

Failure/resume policy and examples: docs/AGENT_JSONL_CLI.md. Each mutation remains
individually audited by the existing server; there is no implicit rollback,
transaction, result interpolation, background retry or new request ID generation.
Later lines stop on uncertain transport/auth/indeterminate outcomes; normal API
errors/local invalid lines preserve frames and continue for independent requests.
The in-container fetch may outlive a killed Docker client until its15s deadline.

Final local validation:83 full script tests pass (including11 JSONL transport
cases), zero skips/failures; Node syntax checks, changed-file Prettier and diff
whitespace checks pass.

Next: exact candidate independent transport/security review and fresh PR checks.
No live installation/deployment or household mutation is claimed or requested.
