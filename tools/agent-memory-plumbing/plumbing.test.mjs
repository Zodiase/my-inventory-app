import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const ts = require('../source-tools/compiler.cjs').loadCompiler();
const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, 'plumbing.ts'), 'utf8');
assert.deepEqual(
    [...source.matchAll(/^import .* from '([^']+)';/gmu)].map((x) => x[1]),
    ['node:util']
);
const code = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText;
const api = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
const MODE = 'FIXED_MEMORY_TEST_ONLY';
const clone = structuredClone;
const dt = () => new Date('2026-12-01T00:00:00.000Z');
function fixture({ faults = {}, casMatched = 0, owner = 'original-request' } = {}) {
    const item = {
        _id: 'item-fixture',
        name: 'Fixture',
        description: 'preserve',
        isContainer: false,
        tagIds: ['tag-fixture'],
        properties: {
            serialNumber: '00001234',
            macAddresses: [{ label: ' Ethernet ', address: '00-11-22-33-44-55' }],
            opaque: { value: 'SECRET-CANARY-FIXTURE' },
        },
        createdAt: dt(),
        modifiedAt: dt(),
    };
    const original = {
        _id: 'original-request',
        fingerprint: 'f'.repeat(64),
        journalSequence: 7,
        status: 'pending',
        request: { op: 'lock', requestId: 'original-request', opaque: 'fixture' },
        before: { item: clone(item), version: 'captured-version', externalIdentities: [] },
        itemId: item._id,
        createdAt: dt(),
    };
    // Intentionally not eligible protocol data: no proof factory/validator here.
    const terminal = {
        ...clone(original),
        status: 'no_write_rejected',
        protocol: 'agent-event-no-write/v1',
        rejectedAt: dt(),
        noWrite: { phase: 'NOT-VALIDATED-HERE' },
        terminalHash: 'synthetic-core-data',
        releaseObservations: [],
    };
    const seed = { item, event: original, owner, casMatched, faults };
    const h = api.createMemoryFixture(MODE, seed);
    assert.ok(h.fixture);
    const p = api.prepareMemoryPlumbing(MODE, h.fixture, h.session);
    assert.equal(p.state, 'memory-only');
    return {
        h,
        p,
        c: {
            original: clone(original),
            terminal,
            beforeItem: clone(item),
            modifiedAt: new Date('2026-12-02T00:00:00.000Z'),
            desiredLocked: true,
        },
        seed,
    };
}
const inspect = (f) => api.inspectMemoryFixture(f.h.fixture);
const denied = { state: 'denied', runtimeProof: false };
const held = { state: 'held', runtimeProof: false };
const concerns = { w: 'majority', journal: true };
function assertUncertain(out) {
    assert.equal(out.state, 'uncertain');
    assert.equal(out.runtimeProof, false);
    assert.equal(JSON.stringify(out).includes('CANARY'), false);
}
for (const mode of [undefined, null, 'native', 'default', false, {}, 'memory'])
    test('held mode before properties ' + String(mode), () => {
        let reads = 0;
        const bad = new Proxy(
            {},
            {
                get() {
                    reads++;
                    throw Error('CANARY');
                },
                getPrototypeOf() {
                    reads++;
                    throw Error('CANARY');
                },
            }
        );
        assert.deepEqual(api.prepareMemoryPlumbing(mode, bad, bad), held);
        assert.deepEqual(api.createMemoryFixture(mode, bad), held);
        assert.equal(reads, 0);
    });
test('forged handles are denied without reading properties', () => {
    let reads = 0;
    const bad = new Proxy(
        {},
        {
            get() {
                reads++;
                throw Error('CANARY');
            },
            getPrototypeOf() {
                reads++;
                throw Error('CANARY');
            },
        }
    );
    assert.deepEqual(api.prepareMemoryPlumbing(MODE, bad, bad), denied);
    assert.equal(reads, 0);
});
test('factory accepts only fixed data, never callbacks/accessors/cycles/proxies', () => {
    const f = fixture();
    for (const change of [
        (x) => (x.nativeClient = {}),
        (x) =>
            (x.faults.cas = () => {
                throw Error('SHOULD-NOT-RUN');
            }),
        (x) => (x.item.cycle = x),
        (x) =>
            Object.defineProperty(x, 'owner', {
                enumerable: true,
                get() {
                    throw Error('CANARY');
                },
            }),
    ]) {
        const s = clone(f.seed);
        change(s);
        assert.deepEqual(api.createMemoryFixture(MODE, s), denied);
    }
    let invoked = 0;
    const proxy = new Proxy(
        {},
        {
            getPrototypeOf() {
                invoked++;
                throw Error('CANARY');
            },
        }
    );
    assert.deepEqual(api.createMemoryFixture(MODE, proxy), denied);
    assert.equal(invoked, 0);
});
test('default no input does not construct a fixture', () => {
    assert.deepEqual(api.createMemoryFixture(undefined), held);
    assert.deepEqual(api.prepareMemoryPlumbing(undefined), held);
});
test('session must belong to exact memory client', () => {
    const a = fixture(),
        b = fixture();
    assert.deepEqual(api.prepareMemoryPlumbing(MODE, a.h.fixture, b.h.session), denied);
    assert.deepEqual(api.prepareMemoryPlumbing(MODE, a.h.fixture, clone(a.h.session)), denied);
    assert.equal(inspect(a).calls.length, 0);
    assert.equal(inspect(b).calls.length, 0);
});
test('CAS full raw result and exact snapshot/options', async () => {
    const f = fixture(),
        out = await f.p.snapshotCas(f.c);
    assert.deepEqual(out, {
        state: 'observed-memory',
        runtimeProof: false,
        stage: 'cas',
        value: { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedCount: 0, upsertedId: null },
    });
    const [call] = inspect(f).calls;
    assert.equal(call.role, 'items');
    assert.equal(call.method, 'updateOne');
    assert.deepEqual(call.options, { session: f.h.session, upsert: false, writeConcern: concerns });
    assert.deepEqual(call.filter, {
        _id: f.c.beforeItem._id,
        name: f.c.beforeItem.name,
        description: f.c.beforeItem.description,
        containerId: { $exists: false },
        isContainer: false,
        locked: { $in: [false, undefined] },
        $expr: { $eq: ['$tagIds', { $literal: ['tag-fixture'] }] },
        properties: f.c.beforeItem.properties,
        createdAt: dt(),
        modifiedAt: dt(),
    });
    assert.deepEqual(call.update, { $set: { locked: true, modifiedAt: f.c.modifiedAt } });
    assert.equal(typeof out.value, 'object');
    assert.equal(Object.getOwnPropertySymbols(out).length, 0);
});
test('matched raw fields and opaque values preserved without normalization', async () => {
    const f = fixture({ casMatched: 1 });
    const out = await f.p.snapshotCas(f.c);
    assert.equal(out.value.matchedCount, 1);
    const state = inspect(f);
    assert.equal(state.item.properties.serialNumber, '00001234');
    assert.equal(state.item.properties.macAddresses[0].label, ' Ethernet ');
    assert.equal(state.item.properties.macAddresses[0].address, '00-11-22-33-44-55');
    assert.equal(state.item.properties.opaque.value, 'SECRET-CANARY-FIXTURE');
    assert.equal(state.item.locked, true);
});
test('primary majority same-session readback', async () => {
    const f = fixture();
    const out = await f.p.readItem(f.c);
    assert.equal(out.state, 'observed-memory');
    const [call] = inspect(f).calls;
    assert.deepEqual(call, {
        role: 'items',
        method: 'findOne',
        filter: { _id: f.c.beforeItem._id },
        options: { session: f.h.session, readPreference: 'primary', readConcern: { level: 'majority' } },
    });
});
test('terminal tuple preservation and mutable-only update with exact readback', async () => {
    const f = fixture();
    const out = await f.p.terminalWriteAndReadback(f.c);
    assert.equal(out.state, 'observed-memory');
    assert.equal(out.runtimeProof, false);
    assert.deepEqual(out.value.readback, f.c.terminal);
    const [write, read] = inspect(f).calls;
    assert.equal(write.role, 'events');
    assert.equal(write.method, 'updateOne');
    assert.deepEqual(write.filter, {
        _id: f.c.original._id,
        status: 'pending',
        fingerprint: f.c.original.fingerprint,
        journalSequence: 7,
        request: f.c.original.request,
        before: f.c.original.before,
        itemId: f.c.original.itemId,
        createdAt: f.c.original.createdAt,
    });
    assert.deepEqual(
        Object.keys(write.update.$set).sort(),
        ['noWrite', 'protocol', 'rejectedAt', 'releaseObservations', 'status', 'terminalHash'].sort()
    );
    assert.deepEqual(write.options, { session: f.h.session, upsert: false, writeConcern: concerns });
    assert.deepEqual(read.filter, { _id: f.c.original._id, fingerprint: f.c.original.fingerprint, journalSequence: 7 });
    assert.deepEqual(read.options, {
        session: f.h.session,
        readPreference: 'primary',
        readConcern: { level: 'majority' },
    });
    assert.equal(out.value.readback.noWrite.phase, 'NOT-VALIDATED-HERE'); // mock plan data is not a valid proof
});
for (const field of ['_id', 'fingerprint', 'journalSequence', 'request', 'before', 'itemId', 'createdAt'])
    test('terminal immutable mismatch rejects before command ' + field, async () => {
        const f = fixture();
        f.c.terminal[field] = field === 'journalSequence' ? 8 : 'changed';
        assert.deepEqual(await f.p.terminalWriteAndReadback(f.c), denied);
        assert.equal(inspect(f).calls.length, 0);
    });
test('self-consistent tuple cannot replace captured fixture original', async () => {
    const f = fixture();
    f.c.original.fingerprint = f.c.terminal.fingerprint = 'other';
    assert.deepEqual(await f.p.snapshotCas(f.c), denied);
    assert.equal(inspect(f).calls.length, 0);
});
test('snapshot cannot diverge from original before; extra terminal field forbidden', async () => {
    const f = fixture();
    f.c.beforeItem.properties = { changed: true };
    assert.deepEqual(await f.p.snapshotCas(f.c), denied);
    const b = fixture();
    b.c.terminal.after = { madeUp: true };
    assert.deepEqual(await b.p.terminalWriteAndReadback(b.c), denied);
    assert.equal(inspect(b).calls.length, 0);
});
for (const stage of ['cas', 'terminal'])
    for (const fault of ['throw', 'concern', 'unacknowledged', 'malformed', 'throw-after-apply'])
        test('write uncertainty ' + stage + ':' + fault, async () => {
            const f = fixture({ faults: { [stage]: fault }, casMatched: 1 });
            const method = stage === 'cas' ? 'snapshotCas' : 'terminalWriteAndReadback';
            const out = await f.p[method](f.c);
            assertUncertain(out);
            assert.deepEqual(await f.p[method](f.c), denied);
            assert.deepEqual(await f.p.releaseAndObserve(f.c), denied);
            assert.equal(inspect(f).calls.length, 1);
        });
for (const fault of ['throw', 'concern', 'malformed', 'wrong-readback', 'unacknowledged'])
    test('terminal readback uncertainty ' + fault, async () => {
        const f = fixture({ faults: { readback: fault } });
        assertUncertain(await f.p.terminalWriteAndReadback(f.c));
        assert.deepEqual(await f.p.releaseAndObserve(f.c), denied);
        assert.equal(inspect(f).calls.length, 2);
    });
test('terminal update zero remains uncertain without read or release', async () => {
    const f = fixture({ faults: { terminal: 'zero-match' } });
    assertUncertain(await f.p.terminalWriteAndReadback(f.c));
    assert.deepEqual(await f.p.releaseAndObserve(f.c), denied);
    assert.equal(inspect(f).calls.length, 1);
});
test('release requires positive exact memory terminal readback', async () => {
    const f = fixture();
    assert.deepEqual(await f.p.releaseAndObserve(f.c), denied);
    await f.p.terminalWriteAndReadback(f.c);
    const changed = clone(f.c);
    changed.terminal.noWrite.extra = 'changed';
    assert.deepEqual(await f.p.releaseAndObserve(changed), denied);
    assert.equal(inspect(f).calls.length, 2);
});
test('exact owned delete and primary-majority follow-up', async () => {
    const f = fixture();
    await f.p.terminalWriteAndReadback(f.c);
    const out = await f.p.releaseAndObserve(f.c);
    assert.deepEqual(out, {
        state: 'observed-memory',
        runtimeProof: false,
        stage: 'delete',
        value: { raw: { acknowledged: true, deletedCount: 1 }, owner: 'absent' },
    });
    const calls = inspect(f).calls;
    assert.deepEqual(calls[2], {
        role: 'locks',
        method: 'deleteOne',
        filter: { _id: 'writer', requestId: f.c.original._id },
        options: { session: f.h.session, writeConcern: concerns },
    });
    assert.deepEqual(calls[3], {
        role: 'locks',
        method: 'findOne',
        filter: { _id: 'writer' },
        options: { session: f.h.session, readPreference: 'primary', readConcern: { level: 'majority' } },
    });
});
test('foreign owner preserved, zero-delete not global-free claim', async () => {
    const f = fixture({ owner: 'another-owner' });
    await f.p.terminalWriteAndReadback(f.c);
    const out = await f.p.releaseAndObserve(f.c);
    assert.equal(out.value.raw.deletedCount, 0);
    assert.equal(out.value.owner, 'different-request');
    assert.equal(inspect(f).owner, 'another-owner');
});
for (const fault of ['throw', 'concern', 'unacknowledged', 'malformed', 'throw-after-apply'])
    test('delete unknown then one bounded observation ' + fault, async () => {
        const f = fixture({ faults: { delete: fault } });
        await f.p.terminalWriteAndReadback(f.c);
        assertUncertain(await f.p.releaseAndObserve(f.c));
        assert.deepEqual(await f.p.releaseAndObserve(f.c), denied);
        assert.equal(inspect(f).calls.length, 4);
        if (fault === 'throw-after-apply') assert.equal(inspect(f).owner, null);
    });
for (const fault of ['throw', 'concern', 'malformed', 'wrong-readback', 'unacknowledged'])
    test('owner observation uncertainty ' + fault, async () => {
        const f = fixture({ faults: { owner: fault } });
        await f.p.terminalWriteAndReadback(f.c);
        assertUncertain(await f.p.releaseAndObserve(f.c));
        assert.equal(inspect(f).calls.length, 4);
    });
test('concurrent duplicate logical invocation is guarded across adapters', async () => {
    const f = fixture();
    const other = api.prepareMemoryPlumbing(MODE, f.h.fixture, f.h.session);
    const outs = await Promise.all([f.p.snapshotCas(f.c), other.snapshotCas(f.c)]);
    assert.equal(outs.filter((x) => x.state === 'observed-memory').length, 1);
    assert.equal(outs.filter((x) => x.state === 'denied').length, 1);
    assert.equal(api.memoryMetadata(f.h.fixture).logicalCasCalls, 1);
    assert.equal(api.memoryMetadata(f.h.fixture).internalWireCount, 'UNMEASURED');
});
test('cloned plan is stable after caller changes synthetic input', async () => {
    const f = fixture();
    const pending = f.p.terminalWriteAndReadback(f.c);
    f.c.terminal.noWrite.phase = 'CHANGED-AFTER-CALL';
    const out = await pending;
    assert.equal(out.state, 'observed-memory');
    assert.equal(out.value.readback.noWrite.phase, 'NOT-VALIDATED-HERE');
});
test('closed metadata and errors omit payload and raw causes', async () => {
    const f = fixture({ faults: { cas: 'throw' } });
    const out = await f.p.snapshotCas(f.c);
    const metadata = api.memoryMetadata(f.h.fixture);
    assert.equal(JSON.stringify([out, metadata]).includes('CANARY'), false);
    assert.deepEqual(Object.keys(out).sort(), ['runtimeProof', 'stage', 'state']);
    assert.equal(JSON.stringify(metadata).includes('original-request'), false);
});
test('no caller callbacks/native exports/imports or eligible proof results', () => {
    assert.equal(/\b(?:console|fetch|MongoClient|rawCollection|rawDatabase)\b/u.test(source), false);
    assert.deepEqual(Object.keys(api).sort(), [
        'createMemoryFixture',
        'inspectMemoryFixture',
        'memoryMetadata',
        'prepareMemoryPlumbing',
    ]);
});

test('unknown or role-incompatible fault enums are rejected before ports', () => {
    const f = fixture();
    for (const faults of [
        { cas: 'native' },
        { cas: 'wrong-readback' },
        { owner: 'throw-after-apply' },
        { unknown: 'none' },
    ]) {
        const seed = clone(f.seed);
        seed.faults = faults;
        assert.deepEqual(api.createMemoryFixture(MODE, seed), denied);
    }
});
test('acknowledged zero-delete with same owner remains unresolved', async () => {
    const f = fixture({ faults: { delete: 'zero-match' } });
    await f.p.terminalWriteAndReadback(f.c);
    assertUncertain(await f.p.releaseAndObserve(f.c));
    assert.equal(inspect(f).owner, 'original-request');
    assert.equal(inspect(f).calls.length, 4);
});

test('matched1 modified0 stays full raw data, never numeric zero', async () => {
    const f = fixture({ faults: { cas: 'matched-no-modification' } });
    const out = await f.p.snapshotCas(f.c);
    assert.deepEqual(out.value, {
        acknowledged: true,
        matchedCount: 1,
        modifiedCount: 0,
        upsertedCount: 0,
        upsertedId: null,
    });
    assert.equal(out.runtimeProof, false);
});

// PR200: validate supported representations before cloning; never silently erase shape.
for (const decoration of ['string', 'symbol', 'function', 'accessor'])
    test('Date decoration denied without supplied method reads: ' + decoration, () => {
        const f = fixture();
        let reads = 0;
        const value = f.seed.item.createdAt;
        if (decoration === 'string') value.note = 'synthetic';
        if (decoration === 'symbol') value[Symbol('synthetic')] = 'value';
        if (decoration === 'function')
            value.extra = () => {
                reads++;
                return 0;
            };
        if (decoration === 'accessor')
            Object.defineProperty(value, 'getTime', {
                get() {
                    reads++;
                    return Date.prototype.getTime;
                },
            });
        assert.deepEqual(api.createMemoryFixture(MODE, f.seed), denied);
        assert.equal(reads, 0);
    });
test('ordinary Date and ordinary array are preserved; Array subclass is denied before clone', () => {
    const f = fixture();
    assert.equal(
        Date.prototype.getTime.call(inspect(f).item.createdAt),
        Date.prototype.getTime.call(f.seed.item.createdAt)
    );
    assert.equal(Object.getPrototypeOf(inspect(f).item.tagIds), Array.prototype);
    class SyntheticArray extends Array {}
    f.seed.item.tagIds = new SyntheticArray('synthetic-tag');
    assert.deepEqual(api.createMemoryFixture(MODE, f.seed), denied);
});
for (const shape of ['dense', 'empty', 'sparse', 'extra', 'undefined'])
    test('unchanged admitted array shape confirms before memory release: ' + shape, async () => {
        const f = fixture();
        const rows =
            shape === 'dense'
                ? ['synthetic']
                : shape === 'undefined'
                  ? [undefined]
                  : shape === 'sparse'
                    ? new Array(1)
                    : [];
        if (shape === 'extra') rows.extra = { nested: 'synthetic' };
        f.c.terminal.releaseObservations = rows;
        assert.equal((await f.p.terminalWriteAndReadback(f.c)).state, 'observed-memory');
        const stored = inspect(f).event.releaseObservations;
        assert.deepEqual(stored, rows);
        assert.deepEqual(Reflect.ownKeys(stored), Reflect.ownKeys(rows));
        assert.equal(Object.getPrototypeOf(stored), Array.prototype);
        assert.equal((await f.p.releaseAndObserve(f.c)).state, 'observed-memory');
        assert.equal(inspect(f).owner, null);
    });
for (const change of [
    'add-extra',
    'change-extra',
    'delete-extra',
    'undefined-to-hole',
    'hole-to-undefined',
    'indexed-value',
    'nested-extra',
])
    test('changed confirmed array shape denies before any release command: ' + change, async () => {
        const f = fixture();
        const rows =
            change === 'undefined-to-hole'
                ? [undefined]
                : change === 'hole-to-undefined'
                  ? new Array(1)
                  : change === 'indexed-value'
                    ? ['before']
                    : [];
        if (['change-extra', 'delete-extra'].includes(change)) rows.extra = 'before';
        if (change === 'nested-extra') rows.extra = { nested: [] };
        f.c.terminal.releaseObservations = rows;
        assert.equal((await f.p.terminalWriteAndReadback(f.c)).state, 'observed-memory');
        const beforeCalls = inspect(f).calls.length;
        if (change === 'add-extra') rows.extra = 'after';
        if (change === 'change-extra') rows.extra = 'after';
        if (change === 'delete-extra') delete rows.extra;
        if (change === 'undefined-to-hole') delete rows[0];
        if (change === 'hole-to-undefined') rows[0] = undefined;
        if (change === 'indexed-value') rows[0] = 'after';
        if (change === 'nested-extra') rows.extra.nested.extra = 'after';
        assert.deepEqual(await f.p.releaseAndObserve(f.c), denied);
        const after = inspect(f);
        assert.equal(after.calls.length, beforeCalls);
        assert.equal(after.owner, 'original-request');
    });
