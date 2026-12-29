# W0 isolated source-policy readiness

This is a SOURCE / MOCK / LOCAL ARTIFACT checkpoint, not W0 execution permission.
Base: `55b4ea563084d6a4136bf8a25a45845e6d461ee6`. The runtime delta is exactly the packet's one-file policy object in `tools/wire-integration/record.cjs`. Historical `tools/wire-native/gate.cjs` remains null and byte-identical. No fixed registry, execution record, permit or lease is created/read on the host.

## Controls executed

`node --test tools/wire-integration/activation.test.cjs`: 27 groups PASS against actual policy source in isolated VMs. All registry filesystem methods are strict in-memory implementations. Module resolution allows reviewed local source plus pure crypto/path/TextDecoder; filesystem promises, process creation, networking, async hooks and driver loads cannot fall through. Positive host and entry metadata paths mint only VM-local capabilities. Forged/copy/cross-VM capabilities cannot reach native factories; deliberately trying factories with a positive VM capability is intercepted at the first native import. Default imports/controller/entry/build calls perform no filesystem access.

Negative controls cover missing registry, issuer/reference/schema/hash/owner/source/bundle/pins, lease timing/bounds, modes/symlink, payload writable/corrupt and host drift. Positive phase checks retain captured-only cleanup after run expiry and deny unknown IDs/fresh capture/expired cleanup. Toy approval UUIDs are memory-only fixtures; they do not authenticate conversation provenance. Actual coordinator execution-reference verification remains an operating gate before registry installation. Same-OS-user tamper resistance is not claimed.

The initial test loader omitted the codec's pure TextDecoder import: 26/27 passed, then the strict pure import was explicitly added and 27/27 passed. No native fallback was introduced. Do not interpret this harness correction as a product/runtime failure.

## Fresh artifact

See BUILD_SELECTION/BUILD_RECEIPT/ARTIFACT_VERIFICATION. The fresh UUID was selected once, local compilation/copy only, using already installed pinned dependencies. No driver module was loaded. All 245 payload files were compared against accepted held2f1: ONLY `tools/wire-integration/record.cjs` differs. All five compiled writer/service/scope/backend/device outputs and every dependency byte are unchanged. 243 build source/dependency mappings and 34 host runtime mappings hash-verified; 48 protected source files match. All 218 bundled JavaScript files parsed (CJS VM Script / ESM SourceTextModule), without evaluation, and all 47 artifact directories / 246 files have read-only modes. The first syntax-only attempt treated a copied browser ESM file as CJS and stopped; the final checker parses that file as ESM. No module execution or dependency import was used for syntax checks.

The builder's SOURCE_ONLY/HELD metadata is retained truthfully: the source policy route is enabled, but no execution approval is installed. The artifact is a NEW preparation artifact, never the old bundle relabeled active. Record/permit metadata stays external so no circular source/manifest/record hash is introduced.

## Carry-forward and remaining gates

The original 40 integration tests were NOT rerun unchanged: their explicit-run checks assume a null policy and would try the real registry without interception. The accepted prior 40 plus earlier 118 results are historical evidence for unchanged scopes only, not a fresh 158-test claim. Source/hash/artifact parity establishes which scopes are unchanged. No application or production-path tests were needed for the isolated policy/test/docs delta.

Independent source/artifact review is next. Only then may the coordinator separately issue a concrete W0-only authorization naming exact source/artifact/owner/provenance and short run/cleanup leases after all readiness. This SOURCE instruction is not an execution approvalReference. Actual resource/backing-store/permissions/mapping/protocol/dependency/one-body/causal-witness proof remains unexecuted. No Docker, containers, sockets, Mongo, resource queries, registry installation, live services/data, W1–6, election/quorum or live writer integration. Full bd-1fp.1 remains open.

A separate external bounded-snapshot successor is being prepared for the packet-review finding. It does not alter this runtime delta or the signed original packet.
