# Representation candidate v1

Portable curation on verified master `3b7f11b`; functional source bytes remain exact to accepted `fcb193e`. Historical 74 references below are fragment provenance, not inclusion of its runtime CAS patch. Compiler/test paths are repository-relative; no native or runtime integration is added.

**UNIMPORTED, selected shape only.** No return authorizes a write or proves
acknowledgement, origin, durability, a valid request/event, or native compatibility.
Existing application, codecs, accepted eligibility and memory components remain
unchanged. This is a conservative candidate domain, not a repair/backfill policy.

## Function and exact result

`representationCandidate(value, context)` accepts one DATA value and exactly one
of REQUEST_DATA, STORED_ITEM or STORED_LEDGER. These are data contexts, never
Mongo selectors/operator plans: do not apply this key policy to `$set`/`$expr`
commands. Unknown context is unsupported before inspecting input.

Every result is a frozen object with EXACT fields:

| Field                 | Meaning                                                                                                                                  |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| contract              | inventory-representation-candidate/v1                                                                                                    |
| selectedCandidateOnly | true                                                                                                                                     |
| runtimeProof          | false                                                                                                                                    |
| classification        | CANDIDATE / CANDIDATE_WITH_CONDITIONS / UNSUPPORTED                                                                                      |
| reason                | one closed Reason enum from candidate.ts; no paths, keys, values, constructor names or raw errors                                        |
| codecOptionDependent  | true ONLY for conditionally selected ledger undefined                                                                                    |
| requiredCodecReview   | ledger_undefined_omission_and_version when conditional; none_for_selected_shape when ordinary candidate; not_applicable when unsupported |

The last field describes this shape qualifier only. `none_for_selected_shape`
does not waive semantic/native review. No origin brand, factory, permission or
operational object is returned. Data is neither copied, serialized, normalized,
coerced nor mutated; the predicate does not call a converter, hash, driver,
Meteor, database, environment or IO callback. Its sole import is node:util for
proxy/Date introspection.

## Selected domain

- Null, booleans and well-formed primitive strings; finite primitive numbers
  except negative zero. No wrapper objects, bigint, symbol or function.
- Dense ordinary local arrays with own enumerable data indices only and their
  intrinsic length. No holes, undefined elements, subclasses or extra properties.
- Ordinary local Object.prototype objects with enumerable own data properties.
  Unknown business fields and normal custom plain properties remain intact.
  Null-prototype/foreign-realm/custom instances are outside this initial subset;
  this is not a claim that all legacy data uses or fits these forms.
- Valid actual Dates with local Date.prototype and no own properties. Epoch is
  inspected with Date.prototype.getTime.call, never a supplied method. Invalid,
  decorated/subclass/foreign-realm Date shapes are unsupported, not flattened.

Accessor/nonenumerable properties, own symbols, proxies, cycles and unsupported
instances are rejected before invoking their methods/getters. This includes
ObjectID/Long/Decimal/Binary/custom EJSON instances and typed arrays: no codec or
constructor is loaded to normalize them. Unit class stand-ins test the generic
prototype rule, not a real BSON/native compatibility claim. Repeated acyclic
references may be inspected as value data without changing their identity; no
native reference-alias preservation is proved.

Traversal is limited to10000 nodes,4096 own keys per container and depth32.
These are finite traversal limits, not a hard memory/time quota: own-key
collection and scanning strings still cost input-sized work. The first rejected
shape in deterministic own-key traversal returns a fixed reason. No raw input or
path is included in diagnostics.

### Text and reserved keys

All primitive string DATA keys/values must be well-formed UTF-16: unpaired high
or low surrogates are unsupported. Correct pairs/multiple emoji, literal U+FFFD,
composed/decomposed Unicode and control characters in VALUES remain unchanged.
No replacement, Unicode normalization, casefolding or trimming occurs.

Reject own DATA keys that start with `$` or `EJSON$`, contain NUL or `.`, or equal
`_bsontype` exactly. This policy applies at any depth, independently of value.
Ordinary `EJSONNotes`, `EJSONVersion`, `_bsontypeNotes`, lowercase names and normal
custom keys are allowed. Dot/NUL/$ text inside a STRING VALUE is not a key and is
not blacklisted. Ordinary noncallable `toJSON`/`toBSON` string fields are not
blacklisted; callable/accessor values fail generic rules without invocation.

`_bsontype` is a known BSON dispatch marker (selected bson.cjs3798–3823 and
3926/4031). Blocking its presence even null/undefined is chosen conservatism,
not a claim those values always dispatch. NUL/dot restrictions are v1 choices
under unverified checkKeys/server behavior; not all Mongo versions reject dots.
EJSON$ blocks registry-dependent reinterpretation/custom-falsy gaps, not every
EJSON-prefixed business name. No household corruption is inferred.

Negative zero is a chosen version-domain restriction, not codec-loss evidence:
selected BSON serializeNumber3469–3476 explicitly keeps -0 as Double. The
existing JSON-based version domain does not distinguish its sign. Other finite
numbers remain candidates only; no native numeric guarantee is added here.

## Contextual undefined and absent fields

Absence is not represented data: missing fields are not fabricated. All explicit
undefined is unsupported in REQUEST_DATA and STORED_ITEM, at root or nested.
Arrays and nested objects also never get a ledger exception.

STORED_LEDGER permits a conditional exception only for a structurally recognizable
legacy completed root: ordinary object, enumerable own DATA status exactly
completed, and NO own protocol/noWrite/terminalHash/releaseObservations/rejectedAt
marker, even when such a marker's value is undefined. This is recognition only,
not a completed-event schema or semantic eligibility check.

ONLY direct top-level itemId/tagId/before/after/afterTag/journalSequence may be
explicitly undefined there. Classification MUST be CANDIDATE_WITH_CONDITIONS,
codecOptionDependent true, and requiredCodecReview exactly
ledger_undefined_omission_and_version. Actual omission/presence/version/readback
compatibility must be separately reviewed before any future action. This does
not claim a live default or safe codec setting. Other undefined, pending/new/
unknown states and new-marker records are unsupported with no exception.

A new no-write-shaped object MISSING sequence but with otherwise selected DATA
can be a shape CANDIDATE with no codec flag. It is still semantically invalid:
the actual accepted e586 gate rejects it and its prefix blocks. Explicit undefined
in the same new record is UNSUPPORTED. The single actual cross-gate test retains
this factorization; no required-field rule is smuggled into shape preflight.
All records still require separate semantic validation, origin and native gates.

## Verification and exclusions

The actual module has finite paired unit controls and one exact-hash-pinned e586
semantic/prefix cross-case. This portable layout re-runs69 eligibility and60
memory controls because base and loaders changed; old23/22 and codec suites are
not rerun. The
cross-case uses existing fixed pure hash/selector semantics on known synthetic
fixtures only; the predicate itself performs no hash/serialization. Source
hashes and compiler bytes are checked before the accepted component is loaded;
only its relative pure-helper import is relocated to verified bytes.

Scope is SOURCE/PURE candidate preparation. No app/schema/service/backend/codec/
observer/index/waiter/prototype behavior changes or native adapter/origin factory.
Prior24/18 native integration matrices remain unexecuted. Native acknowledgement,
retry, BSON/EJSON/Date/session/observer compatibility, durability, historical and
mixed writers still need independent authorization and acceptance. W0 remains
withdrawn; this does not bypass pending direct-user native approval.

See the public [validation and scope note](../../docs/AGENT_SOURCE_TOOLS.md) for
prior checked results and the separate clean hosted-CI/native compatibility gates.
