import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const ts = require('../source-tools/compiler.cjs').loadCompiler();
const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, 'eligibility.ts'), 'utf8');
assert.deepEqual(
    [...source.matchAll(/^import .* from '([^']+)';/gmu)].map((x) => x[1]),
    ['./pinned-semantics.mjs']
);
const built = ts
    .transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } })
    .outputText.replace(
        "'./pinned-semantics.mjs'",
        JSON.stringify(pathToFileURL(path.join(here, 'pinned-semantics.mjs')).href)
    );
const { storedTerminalEligibility: elig, contiguousTerminalPrefix: prefix } = await import(
    'data:text/javascript;base64,' + Buffer.from(built).toString('base64')
);
const { version, snapshotSelector } = await import('./pinned-semantics.mjs');
const date = () => new Date('2026-12-01T00:00:00.000Z');
const copy = structuredClone;
const item = (id = 'device') => ({
    _id: id,
    name: 'Fixture',
    description: 'Preserved',
    isContainer: false,
    locked: false,
    tagIds: [],
    properties: {
        serialNumber: '00001234',
        macAddresses: [{ label: 'Ethernet', address: '00:11:22:33:44:55' }],
        custom: { nested: ['unchanged', 17] },
    },
    createdAt: date(),
    modifiedAt: date(),
});
const readback = (i) => ({ item: i, version: version(i), externalIdentities: [] });
const sourceInfo = { system: 'pure-test', reference: 'synthetic-only' };
function success(op = 'lock', n = 1) {
    const id = 'req-' + op,
        before = readback(item());
    const r = { op, requestId: id, source: sourceInfo };
    if (!['create', 'createTag'].includes(op)) Object.assign(r, { itemId: 'device', expectedVersion: before.version });
    if (op === 'create') r.item = { name: 'New', isContainer: false };
    if (op === 'createTag') r.tag = { name: 'Audio' };
    if (op === 'update') r.changes = { description: 'New' };
    if (op === 'move') r.containerId = null;
    if (op === 'bindIdentity') r.externalIdentity = { namespace: 'test', value: 'fixture-id' };
    const e = {
        _id: id,
        request: r,
        fingerprint: version(r),
        status: 'completed',
        createdAt: date(),
        completedAt: date(),
        journalSequence: n,
    };
    if (op === 'createTag') {
        e.itemId = undefined;
        e.before = undefined;
        e.tagId = 'agent-tag-' + version(id);
        const tag = { _id: e.tagId, name: 'Audio', parentTagId: '', path: [], createdAt: date(), modifiedAt: date() };
        e.afterTag = { tag, version: version(tag) };
    } else {
        e.itemId = op === 'create' ? 'agent-' + version(id) : 'device';
        e.before = op === 'create' ? undefined : before;
        e.after = readback(item(e.itemId));
        if (op === 'bindIdentity') e.after.externalIdentities = [r.externalIdentity];
    }
    return e;
}
function rehash(e) {
    const { terminalHash, releaseObservations, ...core } = e;
    e.terminalHash = version(core);
    for (const r of e.releaseObservations) r.terminalHash = e.terminalHash;
    return e;
}
function rejected(op = 'lock', n = 1) {
    const old = success(op, n),
        { after, completedAt, ...rest } = old;
    const e = { ...rest, protocol: 'agent-event-no-write/v1', status: 'no_write_rejected', rejectedAt: date() };
    e.noWrite = {
        schema: 'lock-no-write-proof/v1',
        kind: 'acknowledged-zero-match',
        phase: 'lock-item-snapshot-cas',
        requestId: e._id,
        fingerprint: e.fingerprint,
        itemId: e.itemId,
        operation: op,
        expectedVersion: e.before.version,
        selectorKind: 'inventory-item-snapshot/v1',
        selectorHash: version(snapshotSelector(e.before.item)),
        desiredLocked: op === 'lock',
        attemptOrdinal: 1,
        acknowledged: true,
        matchedCount: 0,
        upsertedCount: 0,
        adapterContract: 'meteor-update-matched/v1',
        observedAt: date(),
    };
    e.releaseObservations = [observation(e, 'planned', { selectorKind: 'writer-and-request-id' })];
    return rehash(e);
}
function observation(e, kind, fact) {
    return {
        id: e._id + ':release:1:' + kind,
        kind,
        phase: 'owned-writer-release',
        requestId: e._id,
        terminalHash: e.terminalHash,
        attemptOrdinal: 1,
        observedAt: date(),
        fact,
    };
}
const valid = (e) => assert.equal(elig(e).eligible, true);
const invalid = (e) => assert.deepEqual(elig(e), { eligible: false, reason: 'invalid_stored_terminal' });
for (const op of ['create', 'update', 'move', 'lock', 'unlock', 'bindIdentity', 'createTag'])
    test('legacy completed ' + op, () => valid(success(op)));
for (const op of ['lock', 'unlock']) test('closed no-write ' + op, () => valid(rejected(op)));
for (const field of [
    'schema',
    'kind',
    'phase',
    'requestId',
    'fingerprint',
    'itemId',
    'operation',
    'expectedVersion',
    'selectorKind',
    'selectorHash',
    'desiredLocked',
    'attemptOrdinal',
    'acknowledged',
    'matchedCount',
    'upsertedCount',
    'adapterContract',
    'observedAt',
]) {
    test('proof required ' + field, () => {
        const e = rejected();
        delete e.noWrite[field];
        invalid(rehash(e));
    });
}
for (const [field, value] of [
    ['schema', 'v2'],
    ['kind', 'completed'],
    ['phase', 'domain'],
    ['requestId', 'other'],
    ['fingerprint', '0'.repeat(64)],
    ['itemId', 'other'],
    ['operation', 'unlock'],
    ['expectedVersion', '0'.repeat(64)],
    ['selectorKind', 'id-only'],
    ['selectorHash', '0'.repeat(64)],
    ['desiredLocked', false],
    ['attemptOrdinal', 2],
    ['acknowledged', false],
    ['matchedCount', '0'],
    ['matchedCount', 1],
    ['upsertedCount', 1],
    ['adapterContract', 'other'],
    ['observedAt', '2026-12-01'],
])
    test('semantic proof rejects recomputed hash ' + field + ':' + String(value), () => {
        const e = rejected();
        e.noWrite[field] = value;
        invalid(rehash(e));
    });
test('terminal hash independently required', () => {
    const e = rejected();
    e.terminalHash = '0'.repeat(64);
    invalid(e);
});
test('top/proof/readback extra fields rejected', () => {
    for (const f of ['top', 'proof', 'before']) {
        const e = rejected();
        (f === 'top' ? e : f === 'proof' ? e.noWrite : e.before).extra = true;
        invalid(rehash(e));
    }
});
test('request parse and fingerprint links', () => {
    const e = rejected();
    e.request.extra = true;
    e.fingerprint = version(e.request);
    e.noWrite.fingerprint = e.fingerprint;
    invalid(rehash(e));
    const b = rejected();
    b.request.itemId = 'other';
    b.fingerprint = version(b.request);
    b.noWrite.fingerprint = b.fingerprint;
    invalid(rehash(b));
});
test('Dates required, no chronological policy', () => {
    for (const f of ['createdAt', 'rejectedAt'])
        for (const x of [date().toISOString(), new Date(NaN), null]) {
            const e = rejected();
            e[f] = x;
            invalid(e);
        }
    const e = rejected();
    e.createdAt = new Date('2030-01-01');
    valid(rehash(e));
});
test('completed dates and wrong-op success fields', () => {
    for (const op of ['create', 'update', 'move', 'lock', 'unlock', 'bindIdentity', 'createTag']) {
        const e = success(op);
        e.completedAt = date().toISOString();
        invalid(e);
        const b = success(op);
        if (op === 'createTag') b.after = readback(item());
        else b.afterTag = success('createTag').afterTag;
        invalid(b);
    }
});
test('before mandatory on five existing-item mutations', () => {
    for (const op of ['update', 'move', 'lock', 'unlock', 'bindIdentity']) {
        const e = success(op);
        delete e.before;
        invalid(e);
        const b = success(op);
        b.before.version = '0'.repeat(64);
        invalid(b);
    }
});
test('create and createTag deterministic identity; before absent/undefined', () => {
    for (const op of ['create', 'createTag']) {
        const e = success(op);
        delete e.before;
        valid(e);
        const b = success(op);
        b.before = readback(item());
        invalid(b);
        const c = success(op);
        if (op === 'create') c.itemId = c.after.item._id = 'other';
        else c.tagId = c.afterTag.tag._id = 'other';
        invalid(c);
    }
    const t = success('createTag');
    delete t.itemId;
    valid(t);
    t.itemId = 'device';
    invalid(t);
});
test('identity/readback version integrity', () => {
    const e = success('bindIdentity');
    e.after.externalIdentities = [];
    invalid(e);
    const a = success();
    a.after.item._id = 'foreign';
    a.after.version = version(a.after.item);
    invalid(a);
    const b = success();
    b.after.externalIdentities = [
        { namespace: 'x', value: 'y' },
        { namespace: 'x', value: 'y' },
    ];
    invalid(b);
});
test('opaque metadata and input never normalized or mutated', () => {
    const e = rejected();
    e.before.item.properties.opaque = { custom: 'untouched', date: date() };
    e.before.version = version(e.before.item);
    e.request.expectedVersion = e.before.version;
    e.fingerprint = version(e.request);
    Object.assign(e.noWrite, {
        expectedVersion: e.before.version,
        fingerprint: e.fingerprint,
        selectorHash: version(snapshotSelector(e.before.item)),
    });
    rehash(e);
    const saved = copy(e);
    valid(e);
    assert.deepEqual(e, saved);
    assert.equal(e.before.item.properties.serialNumber, '00001234');
});
for (const kinds of [
    ['planned'],
    ['planned', 'acknowledged'],
    ['planned', 'owner-observed'],
    ['planned', 'acknowledged', 'owner-observed'],
])
    test('release allowed ' + kinds.join(','), () => {
        for (const owner of ['absent', 'different-request', 'same-request']) {
            const e = rejected();
            e.releaseObservations = kinds.map((k) =>
                observation(
                    e,
                    k,
                    k === 'planned'
                        ? { selectorKind: 'writer-and-request-id' }
                        : k === 'acknowledged'
                          ? { deletedCount: 0 }
                          : { owner }
                )
            );
            valid(e);
        }
    });
test('release duplicate/reorder and correlation invalid', () => {
    for (const mutate of [
        (e) => e.releaseObservations.push(copy(e.releaseObservations[0])),
        (e) => (e.releaseObservations[0].id = 'other'),
        (e) => (e.releaseObservations[0].requestId = 'other'),
        (e) => (e.releaseObservations[0].phase = 'domain'),
        (e) => (e.releaseObservations[0].attemptOrdinal = 2),
        (e) => (e.releaseObservations[0].fact.extra = true),
        (e) => (e.releaseObservations = []),
    ]) {
        const e = rejected();
        mutate(e);
        invalid(e);
    }
    const e = rejected();
    e.releaseObservations = [observation(e, 'owner-observed', { owner: 'absent' }), ...e.releaseObservations];
    invalid(e);
});
test('release facts exact counts/owner no coercion', () => {
    for (const value of [-1, 2, '0', false]) {
        const e = rejected();
        e.releaseObservations.push(observation(e, 'acknowledged', { deletedCount: value }));
        invalid(e);
    }
    const e = rejected();
    e.releaseObservations.push(observation(e, 'owner-observed', { owner: 'unknown' }));
    invalid(e);
});
test('legacy absent and undefined unsequenced versus malformed', () => {
    for (const val of ['absent', undefined]) {
        const e = success();
        if (val === 'absent') delete e.journalSequence;
        else e.journalSequence = undefined;
        assert.deepEqual(elig(e), { eligible: true, kind: 'completed', sequence: null });
        assert.deepEqual(prefix([e]), { through: 0, blockedAt: null, reason: null });
    }
    for (const val of [null, NaN, Infinity, true, '1', 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
        const e = success();
        e.journalSequence = val;
        invalid(e);
        assert.equal(prefix([e]).through, 0);
        assert.equal(prefix([e]).reason, 'malformed_sequence');
    }
});
test('new no-write requires sequence even absent/undefined', () => {
    for (const val of ['absent', undefined]) {
        const e = rejected();
        if (val === 'absent') delete e.journalSequence;
        else e.journalSequence = undefined;
        invalid(rehash(e));
    }
});
test('one predicate contiguous unsorted mix and no mutation', () => {
    const a = [success('update', 3), rejected('unlock', 2), success('create', 1)],
        saved = copy(a);
    assert.deepEqual(prefix(a), { through: 3, blockedAt: null, reason: null });
    assert.deepEqual(a, saved);
});
test('gap duplicate pending unknown malformed block', () => {
    const one = success('create', 1),
        two = rejected('lock', 2),
        three = success('update', 3);
    assert.deepEqual(prefix([three, one]), { through: 1, blockedAt: 2, reason: 'gap' });
    assert.deepEqual(prefix([one, two, copy(two), three]), { through: 1, blockedAt: 2, reason: 'duplicate' });
    for (const status of ['pending', 'future', null]) {
        const bad = copy(two);
        bad.status = status;
        assert.deepEqual(prefix([one, bad, three]), { through: 1, blockedAt: 2, reason: 'ineligible' });
    }
    const bad = copy(two);
    bad.noWrite.phase = 'domain';
    rehash(bad);
    assert.equal(prefix([one, bad, three]).through, 1);
    const malformed = success('createTag', null);
    assert.equal(prefix([one, two, three, malformed]).through, 0);
});
test('empty prefix and invalid inputs', () => {
    assert.deepEqual(prefix([]), { through: 0, blockedAt: null, reason: null });
    for (const x of [null, {}, 'records', [null]]) assert.equal(prefix(x).reason, 'invalid_input');
});
test('closed-tree cycles/getters/bounds fail without leaked payload', () => {
    const e = rejected();
    e.before.item.properties.cycle = e;
    invalid(e);
    let called = false;
    const b = rejected();
    Object.defineProperty(b, 'secret', {
        enumerable: true,
        get() {
            called = true;
            throw Error('SECRET-CANARY');
        },
    });
    invalid(b);
    assert.equal(called, false);
    const c = rejected();
    let v = c.before.item.properties;
    for (let n = 0; n < 70; n++) {
        v.deep = {};
        v = v.deep;
    }
    invalid(c);
});
test('source-only generated module no runtime imports or activation exports', () => {
    const s = fs.readFileSync(path.join(here, 'pinned-semantics.mjs'), 'utf8');
    assert.deepEqual(
        [...s.matchAll(/^import .* from '([^']+)';/gmu)].map((x) => x[1]),
        ['node:crypto']
    );
    assert.equal(/\b(?:fetch|require|MongoClient|createConnection)\s*\(/u.test(s), false);
    assert.deepEqual(Object.keys(elig(rejected())).sort(), ['eligible', 'kind', 'sequence']);
});

test('only valid legacy completed rows may be unsequenced in mixed prefix', () => {
    for (const op of ['create', 'update', 'move', 'lock', 'unlock', 'bindIdentity', 'createTag']) {
        for (const absent of [true, false]) {
            const legacy = success(op);
            if (absent) delete legacy.journalSequence;
            else legacy.journalSequence = undefined;
            assert.deepEqual(prefix([success('create', 1), legacy, success('update', 2)]), {
                through: 2,
                blockedAt: null,
                reason: null,
            });
        }
    }
});
test('unsequenced new no-write is ineligible and globally blocks mixed prefix', () => {
    for (const absent of [true, false]) {
        const bad = rejected('unlock', 99);
        if (absent) delete bad.journalSequence;
        else bad.journalSequence = undefined;
        rehash(bad);
        invalid(bad);
        assert.deepEqual(prefix([success('create', 1), bad, success('update', 2)]), {
            through: 0,
            blockedAt: null,
            reason: 'ineligible',
        });
    }
});
test('unsequenced malformed legacy/pending/unknown globally blocks instead of exemption', () => {
    for (const absent of [true, false]) {
        for (const kind of ['bad-readback', 'pending', 'unknown']) {
            const bad = success();
            if (absent) delete bad.journalSequence;
            else bad.journalSequence = undefined;
            if (kind === 'bad-readback') bad.after.version = '0'.repeat(64);
            else bad.status = kind;
            invalid(bad);
            assert.deepEqual(prefix([success('create', 1), bad, success('update', 2)]), {
                through: 0,
                blockedAt: null,
                reason: 'ineligible',
            });
        }
    }
});

// PR200: an ordinary stored Date has no caller-owned methods, symbols or decorations.
for (const decoration of ['string', 'symbol', 'function', 'getTime-accessor', 'toISOString-accessor', 'subclass'])
    test('stored Date decoration rejected with zero accessor/function evaluation: ' + decoration, () => {
        const e = success();
        let reads = 0;
        const value = e.createdAt;
        if (decoration === 'string') value.note = 'synthetic';
        if (decoration === 'symbol') value[Symbol('synthetic')] = 'value';
        if (decoration === 'function')
            value.extra = () => {
                reads++;
                return 0;
            };
        if (decoration.endsWith('-accessor'))
            Object.defineProperty(value, decoration.slice(0, -9), {
                get() {
                    reads++;
                    return () => 0;
                },
            });
        if (decoration === 'subclass') {
            class SyntheticDate extends Date {}
            e.createdAt = new SyntheticDate(Date.prototype.getTime.call(value));
        }
        assert.equal(elig(e).eligible, false);
        assert.equal(reads, 0);
        assert.equal(prefix([e]).through, 0);
        assert.equal(reads, 0);
    });
test('undecorated valid Date remains eligible and invalid Date is denied', () => {
    const e = success();
    assert.equal(elig(e).eligible, true);
    e.createdAt = new Date(NaN);
    assert.equal(elig(e).eligible, false);
});
