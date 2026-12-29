# Dormant agent source tools

Run `node tools/source-tools/run.cjs` with the exact declared app dependencies already installed. The runner accepts no arguments, verifies source/compiler pins, checks generation parity, and executes fixed pure/memory tests. It does not install dependencies or start the app. The existing Script tests job runs it on Node 22 and 24 after locked installs with lifecycle scripts disabled; existing PR Quality Gate depends on Script tests.

The INITIAL public projection af37527 retained the exact reviewed functional bytes from local candidate `0af38ca` (portability `415a75c`); only documentation and Git packaging changed then. The PR200 boundary-repair follow-up changes Date/array validation and exact memory confirmation in two dormant modules, adds24 paired tests and refreshes their pinned hashes. It is not claimed byte-identical to the historical accepted inputs. Four master `3b7f11b` source fragments and generated pure semantics match their reviewed inputs. No unreleased lock-CAS app patch or W0 execution/controller code is included.

Prior local validation of `415a75c` passed 185 tests (69 eligibility, 60 memory, 39 representation, 1 actual representation/semantic cross-gate, 16 composition), generation parity, scoped tools types/lint/format and pin/argument rejection controls. Independent review repeated the 185 checks and portability controls. The one-line CI recipe also received bounded independent static review. This public projection carries those results through exact functional-byte parity; it has not rerun 185 tests or executed clean installation/hosted CI. Detailed host-specific receipts remain local rather than in this public tree/history.

All components are dormant with respect to the application. Stored eligibility is semantic consistency only, representation is selected-shape only, and memory results always say runtimeProof false. No trusted proof-origin factory, native adapter, application import, database operation, public Event/schema change, journal/index/waiter integration or deployment is added. Prior 24/18 native integration cases remain unexecuted; codec/observer/session/retry/durability/mixed-writer and historical-compatibility gates remain open. Full `bd-1fp.1` remains open.

The new check alone is pure/memory. Opening a normal PR also triggers existing standard App Tests (including disposable app/search/browser fixtures) and Docker Image PR builds; DockerHub push is push-event-only. Standard CI must not be credited as W0 or real-adapter proof. Project acceptance requires both Script tests matrix entries, PR Quality Gate and all other expected checks above the readable server minimum; no branch rules are changed. Clean Linux/Node 22/24 execution and native integration remain separate gates.

The follow-up's fixed local runner now covers209 pure/memory cases (76 eligibility,
77 memory,39 representation,1 cross-gate,16 composition). New controls require
ordinary undecorated Dates without invoking supplied methods, reject Array
subclasses before cloning, and preserve admitted ordinary sparse/extra-property
arrays while rejecting post-confirmation shape/value edits before any modeled
release command. This is a component contract repair, not evidence of a native
lock release, database exploit or production data loss. Historical185 results
above remain historical; new exact-head local receipts and independent delta
review are separate. No new publication/hosted CI, clean-install, app/runtime or
full-issue acceptance is inferred from this local follow-up.
