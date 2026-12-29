# W0 namespace correction to frozen e60f5ab

Exact independent probe RED: two valid owners each generated69bytes, invalid for
Mongo database names. GREEN: both61bytes with full32 owner hex retained and exact
inventory_prepared_prototype_ prefix. Closed owner-bound shape and UTF8 byte limit
are checked at generation and preflight. No UUID truncation/prefix weakening.

33 mock groups PASS = original31 plus generation/owner/bound/preflight pairs.
Tests include distinct owners,63-byte malformed,64/65-byte and multibyte names,
wrong full-owner mapping, and invalid characters/casing. Unchanged independent
probe confirms default/runtime-held no adapter reads and canary rejection.
Syntax/format/whitespace PASS. No Mongo/socket/Docker/resource probe or DB rename.
No runtime assets. Native preparation remains paused at its untracked source
checkpoint while this correction is frozen; it can carry this source repair later.

Only config/test/docs change; writer/codec/orchestration/bridge/witness/log logic
unchanged. Historical e60 remains preserved, full issue open/runtime held.
Next: independent narrow review; resume source/mock native bundle preparation.
Reference: https://www.mongodb.com/docs/manual/reference/limits/#mongodb-limit-Length-of-Database-Names
