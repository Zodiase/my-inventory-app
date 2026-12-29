# bd-1fp.1 in-memory wire codec component

Author verification only; independent component acceptance next. Basef46238f
writer reference is unchanged. Only tools/wire-codec and these evidence files
are added. No app/package/lock/dependency or production import changes.

47 focused synthetic Node tests PASS, using existing pinned BSON4.7.2. Syntax,
format and whitespace checks PASS. Coverage includes every-byte handshake
fragmentation, coalesced/reordered responses, OP_MSG sections, reconnect ID reuse,
exact >2^53 int64 values, malformed BSON/length/sections, unsupported flags,
compression, capacity/advisory pressure, raw-byte preservation, canary sanitation
and no evaluation of BSON code. Import guard blocks runtime-binding modules.
These are bounded in-memory checks, not a network/host-side-effect guarantee.

No Docker/Mongo/sockets/listeners, process faults or wire-case execution. No new
runtime assets need cleanup; owned source worktree remains for independent review.
No app/type/E2E checks claimed because the component has no app imports/integration.
See tools/wire-codec/README.md for APIs, capability subset and hard ceilings.

Next: independent component review; separately authorized W0 no-fault capability/
resource baseline, then separately bounded W1 single-reply loss. Never infer
blanket W2–W6/election/quorum authority. Full issue remains open/nondeployed.
