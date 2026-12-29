# Local pure source tools

Run from an ordinary checkout with the declared app dependencies already present:

```sh
node tools/source-tools/run.cjs
```

The entry accepts NO arguments, source selectors, native flags, URI/config or
caller-selected commands. It verifies exact pinned functional bytes and the
project app package/lock/TypeScript package+entry pins, checks pure generation,
then runs five fixed test files. Child processes use the current Node executable,
fixed repository cwd, closed environment with compile cache disabled, and finite
60-second deadlines. Failed/missing dependencies do not trigger installation,
global/host fallback, server startup or runtime discovery.

Compiler resolution is only `meteor-app/node_modules/typescript` relative to
this repository. The declared range and locked/installed version must agree.
No original source worktree, host-specific path, Meteor cache, BSON codec audit
library or unpublished commit object is needed to run the curated tests. Pins
fail closed after dependency/source changes until separately reviewed updates.
These are developer checks, not an authority/security sandbox for hostile code.

The initial public projection was byte-identical to e586361 eligibility/prefix,
7319392 fixed-memory plumbing and fcb193e representation. The PR200 follow-up
changes only Date/array validation and exact memory confirmation in the first
two modules, with paired tests and refreshed functional hash pins. acceptedHeads
in the manifest now explicitly names HISTORICAL reviewed inputs, not a claim
that repaired bytes match those commits. Representation and generated pure
semantics remain unchanged. Current master `3b7f11b` has exactly the same
four source fragments. Generator WHOLE-FILE provenance is refreshed to this
master, including its different items.ts bytes; it does not pretend all of74
matches. No two-file74 CAS runtime patch is included.

The repaired layout runs209 local tests:76 eligibility,77 memory,39 representation,
1 actual representation/semantic cross-gate and 16 composition cases. Fixed
loaders read the actual curated modules in THIS checkout, verify import maps and
hashes, and relocate only the one pure-helper import to verified bytes. No
component functions are rewritten. Default/native memory modes remain HELD,
representation results stay selected-only/runtimeProof false, and no origin
factory or real adapter is added.

Tests do not use the running app or household data. No actual driver/Meteor/server,
Docker/registry/resources/API/private-config access, native codec/observer proof,
W0 retry, package/lock change or deployment is included. The fixed runner is
added to the existing Script tests job after locked installs with lifecycle scripts
disabled. Other standard workflows still include app integration and Docker builds;
only this new step is pure/memory. Prior24/18 native integration cases remain
unexecuted. Runtime integration requires separate gates.

The public [validation and scope note](../../docs/AGENT_SOURCE_TOOLS.md) records
prior checked results. Detailed host-specific author receipts remain local. No
clean-install proof, hosted CI or full app semantic/runtime acceptance is claimed.
