# Audited JSONL command sessions — bd-38c

The optional `--jsonl` mode processes one complete JSON request per physical line,
sequentially, through one captured running app container. It resolves Compose
service configuration once and starts one persistent in-container client. The
existing single-request mode and its unwrapped response/exit codes remain intact.
A JSON array is still unsupported. This is transport batching, not a bulk
transaction, workflow scheduler or replacement for per-request audit/version rules.

```sh
node scripts/inventory-agent.mjs --project-dir /absolute/checkout --jsonl \
  < requests.jsonl > responses.jsonl

# Mutations require the same explicit authorization flag as single requests.
node scripts/inventory-agent.mjs --project-dir /absolute/checkout \
  --allow-mutation --jsonl < audited-requests.jsonl > receipts.jsonl
```

Keep the original request file and receipts together. Each mutation needs its own
requestId/source, current expectedVersion where required, and normal server
validation. Do not invent a new request ID to retry an uncertain mutation. Optional
device fields, leading-zero serial text, MAC entries and search queries are passed
unchanged; no record names, properties, IDs or preconditions are synthesized.

Example read input (each line is a separate complete JSON object):

```jsonl
{"op":"lookup","name":"Synthetic device"}
{"op":"search","query":"Harbor ZX-04","limit":10}
```

Example output framing (actual response bodies are preserved inside response):

```jsonl
{"line":1,"op":"lookup","attempted":true,"status":200,"response":{"ok":true,"result":{"items":[]}}}
{"line":2,"op":"search","attempted":true,"status":200,"response":{"ok":true,"result":{"matches":[],"nextCursor":null}}}
```

Every attempted valid request has its physical line number, operation and supplied
string requestId outside the intact server response. The response retains its
journalId, replay status, versioned readback or error. `attempted` means the
request was forwarded to the bridge or conservatively classified as uncertain;
it does **not** mean a domain mutation occurred or committed.

## Failure and resume rules

- Empty, malformed, invalid UTF-8, oversized or unsupported-operation lines produce
  an attempted:false error frame and continue. No body is forwarded for that line.
  Blank lines count as physical lines; a trailing newline adds no phantom record.
  CRLF and a final valid line without newline are supported. Maximum request line
  size is 32768 bytes. Oversized lines are discarded without unbounded buffering.
- A mutation without --allow-mutation produces an attempted:false error frame and
  continues. The server still owns all request/schema/version/auth validation;
  the host does not replace it with a weaker batch schema.
- Only recognized pre-write rejection responses are retained and continued.
  This policy is for independent requests. There is no implicit rollback of prior
  successes, and later commands do not become conditional on earlier success.
- Authentication denial (401/403), server indeterminate outcome, internal/unknown
  error, malformed/inconsistent response/status or transport/
  correlation/protocol failure stops the session. Later lines are not attempted.
  A transport failure produces a transport_uncertain frame where possible and
  never retries. Reconcile the original mutation requestId via status/history
  before resuming. Prior complete frames remain authoritative, not rolled back.
- A startup failure prints a fixed diagnostic on stderr with no stdout frames;
  no inventory request was sent. Missing/multiple containers fail closed. The
  selected container ID stays fixed: replacement/deployment does not silently
  retarget the remaining session. Restart only after reviewing prior receipts.
- If stdout/input itself fails, there may be no final frame. Preserve prior frames
  and the original input; the next line after the last trustworthy final response
  may have been attempted. Inspect status/history rather than assuming it did not.

Continuation is an explicit current-server allowlist: `invalid_input` with
400/413/415, `not_found`404, `method_not_allowed`405, and `conflict`/`busy`409.
For the read-only search operation only, recognized search availability/readiness
errors503 can continue. Shapes and status/code pairs must match the current
HTTP/service contract. These paths reject before reservation; failures after
reservation become indeterminate. Crucially, `finally`/unlock can fail after a
completed write and produce500/internal_error: it now preserves the complete
error response and **stops with75**, never inferring that a complete HTTP error
means no write. Unknown codes and inconsistent bodies/statuses also stop with an
intact response plus `response_uncertain` annotation when parseable. No automatic
retry/new IDs/rollback occurs. Future error codes default to stop.

Exit codes for JSONL: 0 all complete requests succeeded;1 at least one local or
recognized pre-write rejection;69 startup unavailable;75 stopped/uncertain stream.
Original single-request exit codes remain unchanged.

For dependent operations, use an interactive producer: send one request, read its
final receipt, author the next request with the returned identity/version, then
send it. The CLI neither interpolates earlier results nor adds dependencies. A
fixed file with dependent writes must already contain valid preconditions; stop
its producer on a failed response. All requests in one session are sequential,
not concurrent, and each still reserves/completes its own server-side audit event.

## Security and bounds

The token is read only inside the captured app container; no token is returned,
passed as a CLI argument or copied out to the host. Agent calls still use the
existing loopback API and bearer guard. No listener, auth change, LAN agent
endpoint or new service is introduced. Request fields cannot select executables,
containers, Compose projects or transport targets. Process arguments use no shell.
Child/config stderr is suppressed in batch mode; host diagnostics are fixed.

Only one backend call is active. Request framing is bounded; response body limit
is8MiB. Container-side fetch deadline is15s, host response deadline30s and startup
readiness deadline10s (Compose resolution itself has15s). Cleanup kills only the
owned Docker client. It does not guarantee cancellation of an in-container fetch;
a disconnected fetch can remain until its own15s deadline. There is no background
queue/retry. Independent callers remain subject to the server's existing writer
lock, which this CLI change does not replace.

## Verification and benchmark

`node --test scripts/inventory-agent-jsonl.test.mjs` runs an isolated fake Docker
executable that executes the actual single/JSONL bridge code with synthetic fetch
responses and persistent fake audit receipts. It covers operation mapping,
unchanged bodies, replay, failures, framing, correlation, credential-safe errors,
large output, timeout and process restart. Existing agent service tests cover
server validation; mock transport tests are not a new real-server acceptance claim.

`node scripts/benchmark-agent-jsonl.mjs` compares20 read requests across3 repeats,
checks response identity/order and records startup counts. The fake Docker route
measures subprocess/startup amortization, not real Docker/Meteor throughput,
network latency or household-write performance. No production or household data is
used. See `docs/verification/bd-38c-jsonl/` for exact candidate receipts and limits.
