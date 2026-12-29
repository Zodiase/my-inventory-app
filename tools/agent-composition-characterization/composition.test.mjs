import test from 'node:test';
import assert from 'node:assert/strict';
import { memory, eligibility, semantics, pins } from './loader.mjs';
const { version, snapshotSelector } = semantics;
const { storedTerminalEligibility: eligible, contiguousTerminalPrefix: prefix } = eligibility;
const mode = 'FIXED_MEMORY_TEST_ONLY';
const date = () => new Date('2026-12-01T00:00:00.000Z');
const clone = structuredClone;
function synthetic({ sequence = 2, faults = {}, owner = 'composition-lock', operation = 'lock', requestId } = {}) {
    const item = {
        _id: 'synthetic-device',
        name: 'Composition fixture',
        description: 'Preserve',
        isContainer: false,
        locked: false,
        tagIds: [],
        properties: {
            serialNumber: '00001234',
            macAddresses: [
                { label: 'Ethernet', address: '00:11:22:33:44:55' },
                { label: 'Wi-Fi', address: '66:77:88:99:AA:BB' },
            ],
            custom: { value: 'unchanged', createdAt: date() },
        },
        createdAt: date(),
        modifiedAt: date(),
    };
    const before = { item, version: version(item), externalIdentities: [] };
    const request = {
        op: operation,
        requestId: requestId ?? 'composition-' + operation,
        itemId: item._id,
        expectedVersion: before.version,
        source: { system: 'composition-tests', reference: 'synthetic-data-only' },
    };
    const original = {
        _id: request.requestId,
        request,
        fingerprint: version(request),
        status: 'pending',
        createdAt: date(),
        journalSequence: sequence,
        itemId: item._id,
        before,
    };
    const terminal = {
        ...clone(original),
        protocol: 'agent-event-no-write/v1',
        status: 'no_write_rejected',
        rejectedAt: date(),
        noWrite: {
            schema: 'lock-no-write-proof/v1',
            kind: 'acknowledged-zero-match',
            phase: 'lock-item-snapshot-cas',
            requestId: original._id,
            fingerprint: original.fingerprint,
            itemId: item._id,
            operation,
            expectedVersion: before.version,
            selectorKind: 'inventory-item-snapshot/v1',
            selectorHash: version(snapshotSelector(item)),
            desiredLocked: operation === 'lock',
            attemptOrdinal: 1,
            acknowledged: true,
            matchedCount: 0,
            upsertedCount: 0,
            adapterContract: 'meteor-update-matched/v1',
            observedAt: date(),
        },
        terminalHash: '',
        releaseObservations: [],
    };
    rehash(terminal);
    terminal.releaseObservations = [
        {
            id: original._id + ':release:1:planned',
            kind: 'planned',
            phase: 'owned-writer-release',
            requestId: original._id,
            terminalHash: terminal.terminalHash,
            attemptOrdinal: 1,
            observedAt: date(),
            fact: { selectorKind: 'writer-and-request-id' },
        },
    ];
    const fixture = memory.createMemoryFixture(mode, { item, event: original, owner, casMatched: 0, faults });
    assert.ok(fixture.fixture);
    const api = memory.prepareMemoryPlumbing(mode, fixture.fixture, fixture.session);
    assert.equal(api.state, 'memory-only');
    return {
        fixture,
        api,
        context: {
            original: clone(original),
            terminal,
            beforeItem: clone(item),
            modifiedAt: date(),
            desiredLocked: operation === 'lock',
        },
    };
}
function rehash(e) {
    const { terminalHash, releaseObservations, ...core } = e;
    e.terminalHash = version(core);
    for (const observation of e.releaseObservations) observation.terminalHash = e.terminalHash;
    return e;
}
function success(sequence = 1, { unsequenced = false } = {}) {
    const f = synthetic({
        sequence,
        operation: 'unlock',
        requestId: unsequenced ? 'legacy-unlock' : 'success-unlock-' + sequence,
    });
    const e = {
        ...f.context.original,
        status: 'completed',
        completedAt: date(),
        after: clone(f.context.original.before),
    };
    if (unsequenced) delete e.journalSequence;
    return e;
}
const inspect = (f) => memory.inspectMemoryFixture(f.fixture.fixture);
const trace = (f) =>
    inspect(f).calls.map((c) => ({
        role: c.role,
        method: c.method,
        originalRequest: c.filter._id,
        sequence: c.filter.journalSequence ?? null,
        sameMemorySession: c.options.session === f.fixture.session,
        writeConcern: c.options.writeConcern ?? null,
        readConcern: c.options.readConcern ?? null,
        readPreference: c.options.readPreference ?? null,
    }));

test('actual frozen sources loaded by exact pins, no substituted component functions', () => {
    assert.equal(pins.memory.sha256, '941ad6231a822567b5d757b13c9f4a5399c60fcde4b7f01406707da78ec4aecf');
    assert.equal(pins.eligibility.sha256, '3ce83627d9da88b1bcf54587cd96157d1c7db7307b4e5e6baf0f3f461578303a');
    assert.equal(typeof memory.prepareMemoryPlumbing, 'function');
    assert.equal(typeof eligibility.storedTerminalEligibility, 'function');
});
test('raw ACK0 -> fixed synthetic terminal/readback -> actual eligibility/prefix', async (t) => {
    const f = synthetic();
    const raw = await f.api.snapshotCas(f.context);
    assert.deepEqual(raw, {
        state: 'observed-memory',
        runtimeProof: false,
        stage: 'cas',
        value: { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedCount: 0, upsertedId: null },
    });
    // The terminal above was fixed synthetic DATA, not manufactured as trusted proof from raw.
    assert.equal(eligible(f.context.terminal).eligible, true);
    const terminal = await f.api.terminalWriteAndReadback(f.context);
    assert.equal(terminal.state, 'observed-memory');
    assert.equal(terminal.runtimeProof, false);
    assert.deepEqual(eligible(terminal.value.readback), { eligible: true, kind: 'no_write_rejected', sequence: 2 });
    t.diagnostic(
        JSON.stringify({
            scope: 'SYNTHETIC_MEMORY_TRACE_ONLY',
            raw,
            eligibility: eligible(terminal.value.readback),
            prefix: prefix([success(1), terminal.value.readback]),
            calls: trace(f),
        })
    );
    assert.deepEqual(prefix([success(1), terminal.value.readback]), { through: 2, blockedAt: null, reason: null });
    assert.deepEqual(
        inspect(f).calls.map((c) => [c.role, c.method]),
        [
            ['items', 'updateOne'],
            ['events', 'updateOne'],
            ['events', 'findOne'],
        ]
    );
});
test('Date/original tuple/serial/MAC/custom data survive actual memory roundtrip', async () => {
    const f = synthetic();
    const before = clone(f.context);
    await f.api.snapshotCas(f.context);
    const out = await f.api.terminalWriteAndReadback(f.context);
    assert.deepEqual(out.value.readback.before, before.original.before);
    assert.deepEqual(out.value.readback.request, before.original.request);
    for (const key of ['_id', 'fingerprint', 'journalSequence', 'createdAt', 'itemId'])
        assert.deepEqual(out.value.readback[key], before.original[key]);
    assert.equal(out.value.readback.before.item.properties.serialNumber, '00001234');
    assert.equal(out.value.readback.before.item.properties.macAddresses.length, 2);
    assert.ok(out.value.readback.createdAt instanceof Date);
    assert.ok(out.value.readback.before.item.properties.custom.createdAt instanceof Date);
    assert.deepEqual(f.context, before);
    assert.equal(eligible(out.value.readback).eligible, true);
});
for (const invalidKind of ['consistent-hash-wrong-phase', 'missing-sequence', 'undefined-sequence'])
    test('test-only semantic preflight blocks plan ' + invalidKind, async () => {
        const f = synthetic();
        if (invalidKind === 'consistent-hash-wrong-phase') f.context.terminal.noWrite.phase = 'domain';
        else if (invalidKind === 'missing-sequence') delete f.context.terminal.journalSequence;
        else f.context.terminal.journalSequence = undefined;
        rehash(f.context.terminal);
        const decision = eligible(f.context.terminal);
        // Local test-only gate, not an exported/production orchestration helper.
        if (decision.eligible) await f.api.terminalWriteAndReadback(f.context);
        assert.equal(decision.eligible, false);
        assert.equal(inspect(f).calls.length, 0);
        assert.equal(
            prefix([success(1), f.context.terminal]).through,
            invalidKind === 'consistent-hash-wrong-phase' ? 1 : 0
        );
    });
test('tuple mismatch actual component denial makes no command', async () => {
    const f = synthetic();
    f.context.terminal.fingerprint = '0'.repeat(64);
    rehash(f.context.terminal);
    assert.equal(eligible(f.context.terminal).eligible, false);
    assert.deepEqual(await f.api.terminalWriteAndReadback(f.context), { state: 'denied', runtimeProof: false });
    assert.equal(inspect(f).calls.length, 0);
});
test('memory apply + readback unknown: eligible local row does not confirm release', async (t) => {
    const f = synthetic({ faults: { readback: 'throw' } });
    await f.api.snapshotCas(f.context);
    const out = await f.api.terminalWriteAndReadback(f.context);
    assert.equal(out.state, 'uncertain');
    assert.equal(out.runtimeProof, false);
    const local = inspect(f).event;
    t.diagnostic(
        JSON.stringify({
            scope: 'SYNTHETIC_MEMORY_UNKNOWN_READBACK',
            outcome: out,
            eligibility: eligible(local),
            prefix: prefix([success(1), local]),
            calls: trace(f),
        })
    );
    assert.equal(eligible(local).eligible, true);
    assert.equal(prefix([success(1), local]).through, 2);
    assert.deepEqual(await f.api.releaseAndObserve(f.context), { state: 'denied', runtimeProof: false });
    assert.equal(inspect(f).calls.filter((c) => c.method === 'deleteOne').length, 0);
    assert.equal(inspect(f).owner, 'composition-lock');
});
for (const faults of [{ delete: 'unacknowledged' }, { delete: 'throw-after-apply' }, { owner: 'throw' }])
    test('release uncertainty separate from eligible domain/prefix ' + JSON.stringify(faults), async () => {
        const f = synthetic({ faults });
        await f.api.snapshotCas(f.context);
        await f.api.terminalWriteAndReadback(f.context);
        const out = await f.api.releaseAndObserve(f.context);
        assert.equal(out.state, 'uncertain');
        assert.equal(out.runtimeProof, false);
        assert.equal(eligible(inspect(f).event).eligible, true);
        assert.equal(prefix([success(1), inspect(f).event]).through, 2);
        assert.equal(inspect(f).calls.filter((c) => c.method === 'deleteOne').length, 1);
        assert.deepEqual(await f.api.releaseAndObserve(f.context), { state: 'denied', runtimeProof: false });
    });
test('known memory release does not alter terminal semantic eligibility', async () => {
    const f = synthetic();
    await f.api.snapshotCas(f.context);
    await f.api.terminalWriteAndReadback(f.context);
    const out = await f.api.releaseAndObserve(f.context);
    assert.equal(out.state, 'observed-memory');
    assert.equal(out.value.owner, 'absent');
    assert.equal(out.runtimeProof, false);
    assert.equal(eligible(inspect(f).event).eligible, true);
});
test('legacy + new contiguity and pending/malformed/duplicate boundaries', () => {
    const one = success(1),
        legacy = success(undefined, { unsequenced: true }),
        two = synthetic().context.terminal;
    assert.equal(prefix([legacy, two, one]).through, 2);
    const pending = synthetic().context.original;
    assert.deepEqual(prefix([one, pending]), { through: 1, blockedAt: 2, reason: 'ineligible' });
    const malformed = clone(two);
    malformed.noWrite.phase = 'domain';
    rehash(malformed);
    assert.equal(prefix([one, malformed]).through, 1);
    assert.deepEqual(prefix([one, two, clone(two)]), { through: 1, blockedAt: 2, reason: 'duplicate' });
    const unpositioned = clone(two);
    delete unpositioned.journalSequence;
    rehash(unpositioned);
    assert.equal(prefix([one, unpositioned, two]).through, 0);
});
test('cross-component harness does not permit duplicate body/new-key retry or native mode', async () => {
    const f = synthetic();
    await f.api.snapshotCas(f.context);
    assert.deepEqual(await f.api.snapshotCas(f.context), { state: 'denied', runtimeProof: false });
    const other = clone(f.context);
    other.original._id = other.terminal._id = 'new-id';
    assert.deepEqual(await f.api.snapshotCas(other), { state: 'denied', runtimeProof: false });
    assert.equal(memory.memoryMetadata(f.fixture.fixture).logicalCasCalls, 1);
    assert.equal(memory.memoryMetadata(f.fixture.fixture).internalWireCount, 'UNMEASURED');
    let reads = 0;
    const bad = new Proxy(
        {},
        {
            get() {
                reads++;
                throw Error('CANARY');
            },
        }
    );
    assert.deepEqual(memory.prepareMemoryPlumbing('native', bad, bad), { state: 'held', runtimeProof: false });
    assert.equal(reads, 0);
});

test('post-command readback tuple mismatch is uncertain, unlike precondition denial', async () => {
    const f = synthetic({ faults: { readback: 'wrong-readback' } });
    await f.api.snapshotCas(f.context);
    const out = await f.api.terminalWriteAndReadback(f.context);
    assert.equal(out.state, 'uncertain');
    assert.equal(out.runtimeProof, false);
    assert.equal(eligible(inspect(f).event).eligible, true);
    assert.equal(inspect(f).calls.length, 3);
    assert.deepEqual(await f.api.releaseAndObserve(f.context), { state: 'denied', runtimeProof: false });
});
test('eligible synthetic DATA does not override uncertain raw ACK', async () => {
    const f = synthetic({ faults: { cas: 'unacknowledged' } });
    const out = await f.api.snapshotCas(f.context);
    assert.equal(out.state, 'uncertain');
    assert.equal(eligible(f.context.terminal).eligible, true);
    if (
        out.state === 'observed-memory' &&
        out.value.acknowledged === true &&
        out.value.matchedCount === 0 &&
        eligible(f.context.terminal).eligible
    )
        await f.api.terminalWriteAndReadback(f.context);
    assert.deepEqual(
        inspect(f).calls.map((c) => c.role),
        ['items']
    );
    assert.equal(memory.memoryMetadata(f.fixture.fixture).logicalCasCalls, 1);
});
