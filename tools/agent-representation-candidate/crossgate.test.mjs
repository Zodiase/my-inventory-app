/** Portable one-case factorization check; actual local accepted pure exports only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadAcceptedEligibility, loadAcceptedRepresentation } from '../source-tools/components.mjs';
const { representationCandidate } = await loadAcceptedRepresentation();
const { eligibility, semantics } = await loadAcceptedEligibility();
const { version, snapshotSelector } = semantics;
const { storedTerminalEligibility, contiguousTerminalPrefix } = eligibility;
function rehash(e) {
    const { terminalHash, releaseObservations, ...core } = e;
    e.terminalHash = version(core);
    for (const row of e.releaseObservations) row.terminalHash = e.terminalHash;
    return e;
}
test('shape candidate missing sequence is still rejected by actual semantic/prefix gate', (t) => {
    const d = new Date('2026-12-01T00:00:00Z');
    const item = {
        _id: 'fixture',
        name: 'Shape fixture',
        isContainer: false,
        locked: false,
        tagIds: [],
        properties: { serialNumber: '00001234' },
        createdAt: d,
        modifiedAt: d,
    };
    const before = { item, version: version(item), externalIdentities: [] };
    const request = {
        op: 'lock',
        requestId: 'shape-only-fixture',
        source: { system: 'pure-crossgate', reference: 'synthetic-only' },
        itemId: item._id,
        expectedVersion: before.version,
    };
    const e = {
        _id: request.requestId,
        request,
        fingerprint: version(request),
        protocol: 'agent-event-no-write/v1',
        status: 'no_write_rejected',
        journalSequence: 2,
        createdAt: d,
        itemId: item._id,
        before,
        rejectedAt: d,
        noWrite: {
            schema: 'lock-no-write-proof/v1',
            kind: 'acknowledged-zero-match',
            phase: 'lock-item-snapshot-cas',
            requestId: request.requestId,
            fingerprint: version(request),
            itemId: item._id,
            operation: 'lock',
            expectedVersion: before.version,
            selectorKind: 'inventory-item-snapshot/v1',
            selectorHash: version(snapshotSelector(item)),
            desiredLocked: true,
            attemptOrdinal: 1,
            acknowledged: true,
            matchedCount: 0,
            upsertedCount: 0,
            adapterContract: 'meteor-update-matched/v1',
            observedAt: d,
        },
        terminalHash: '',
        releaseObservations: [],
    };
    rehash(e);
    e.releaseObservations = [
        {
            id: e._id + ':release:1:planned',
            kind: 'planned',
            phase: 'owned-writer-release',
            requestId: e._id,
            terminalHash: e.terminalHash,
            attemptOrdinal: 1,
            observedAt: d,
            fact: { selectorKind: 'writer-and-request-id' },
        },
    ];
    assert.equal(storedTerminalEligibility(e).eligible, true);
    const missing = structuredClone(e);
    delete missing.journalSequence;
    rehash(missing);
    const shape = representationCandidate(missing, 'STORED_LEDGER');
    assert.equal(shape.classification, 'CANDIDATE');
    assert.equal(shape.codecOptionDependent, false);
    assert.equal(shape.runtimeProof, false);
    assert.equal(storedTerminalEligibility(missing).eligible, false);
    assert.deepEqual(contiguousTerminalPrefix([missing]), { through: 0, blockedAt: null, reason: 'ineligible' });
    const explicit = structuredClone(e);
    explicit.journalSequence = undefined;
    rehash(explicit);
    const unsupported = representationCandidate(explicit, 'STORED_LEDGER');
    assert.equal(unsupported.classification, 'UNSUPPORTED');
    assert.equal(unsupported.codecOptionDependent, false);
    assert.equal(storedTerminalEligibility(explicit).eligible, false);
    t.diagnostic(
        JSON.stringify({
            scope: 'PURE_FACTOR_GATE_ONLY',
            shape,
            semantic: storedTerminalEligibility(missing),
            prefix: contiguousTerminalPrefix([missing]),
            explicitUndefined: unsupported,
        })
    );
});
