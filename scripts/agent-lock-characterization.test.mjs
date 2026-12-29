import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
// Normal project installation first; existing host compiler is an author-worktree fallback.
// Resolution is local only: no dependency installation, driver or server startup.
const ts = require(
    require.resolve('typescript', {
        paths: [root + '/meteor-app', '/Volumes/Expansion/workspace/my-inventory-app/meteor-app'],
    })
);
const copy = structuredClone;
const plain = (v) => JSON.parse(JSON.stringify(v));
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const date = new Date('2026-01-01T00:00:00.000Z');
const observations = [];
const properties = {
    make: 'Synthetic Manufacturer',
    model: 'Harbor ZX-04',
    serialNumber: '00001234',
    macAddresses: [
        { label: 'Wi-Fi', address: 'AA:BB:CC:DD:EE:01' },
        { label: 'Ethernet', address: 'AA:BB:CC:DD:EE:02' },
    ],
    purchaseFrom: 'Synthetic source',
    customPreserve: 'unchanged',
};
const seed = (id, fields = {}) => ({
    _id: id,
    name: 'Synthetic ' + id,
    isContainer: false,
    locked: false,
    tagIds: [],
    properties: copy(properties),
    createdAt: date,
    modifiedAt: date,
    ...fields,
});
const files = [
    'server/agent/service.ts',
    'server/agent/backend.ts',
    'server/agent/preparedMutationBackend.ts',
    'imports/api/items.ts',
    'imports/utility/deviceDetails.ts',
    'imports/utility/circularReference.ts',
    'imports/utility/deviceSearch.ts',
    'imports/utility/searchText.ts',
    'imports/utility/tagHierarchy.ts',
    'imports/model/ItemConstants.ts',
    'imports/model/RecordNotFoundException.ts',
];
const compiled = new Map(
    files.map((f) => [
        f,
        ts.transpileModule(readFileSync(root + '/meteor-app/' + f, 'utf8'), {
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
        }).outputText,
    ])
);
// Source pins fail closed before loading compiled application code.
const pins = JSON.parse(
    readFileSync(root + '/docs/verification/bd-1fp-resource-contract/lock-characterization/SOURCE_PINS.json')
);
for (const row of pins.files)
    assert.equal(
        crypto
            .createHash('sha256')
            .update(readFileSync(root + '/' + row.file))
            .digest('hex'),
        row.sha256
    );

function matches(row, input) {
    const selector = typeof input === 'string' ? { _id: input } : input;
    return Object.entries(selector).every(([key, expected]) => {
        if (key === '$expr') return eq(row.tagIds, expected.$eq[1].$literal);
        const value = row[key];
        if (expected && typeof expected === 'object' && !(expected instanceof Date)) {
            if ('$exists' in expected) return (value !== undefined) === expected.$exists;
            if ('$in' in expected) return expected.$in.some((x) => eq(value, x));
        }
        return eq(value, expected);
    });
}
function fixture() {
    const writes = [],
        reads = [],
        imports = [],
        forbidden = [],
        indexes = [],
        collectionNames = [];
    const collections = new Map();
    let sequence = 0,
        hook = null;
    function collection(name) {
        if (collections.has(name)) return collections.get(name);
        const rows = new Map();
        const api = {
            rows,
            async findOneAsync(selector) {
                reads.push({ name, selector: copy(selector) });
                return copy([...rows.values()].find((r) => matches(r, selector)));
            },
            find(selector) {
                return {
                    fetchAsync: async () => copy([...rows.values()].filter((r) => matches(r, selector))),
                    countAsync: async () => [...rows.values()].filter((r) => matches(r, selector)).length,
                };
            },
            async insertAsync(row) {
                if (rows.has(row._id)) {
                    const e = new Error('Synthetic duplicate');
                    e.code = 11000;
                    throw e;
                }
                rows.set(row._id, copy(row));
                writes.push({ name, operation: 'insert', row: copy(row) });
                return row._id;
            },
            async updateAsync(selector, modifier) {
                if (name === 'items' && hook) {
                    const invoke = hook;
                    hook = null;
                    await invoke(selector, modifier);
                }
                const row = [...rows.values()].find((r) => matches(r, selector));
                writes.push({
                    name,
                    operation: 'update',
                    selector: copy(selector),
                    modifier: copy(modifier),
                    matched: !!row,
                });
                if (!row) return 0;
                for (const [k, value] of Object.entries(modifier.$set ?? {})) row[k] = copy(value);
                for (const k of Object.keys(modifier.$unset ?? {})) delete row[k];
                return 1;
            },
            async removeAsync(selector) {
                const row = [...rows.values()].find((r) => matches(r, selector));
                writes.push({ name, operation: 'remove', selector: copy(selector), matched: !!row });
                if (!row) return 0;
                rows.delete(row._id);
                return 1;
            },
        };
        collections.set(name, api);
        return api;
    }
    const cache = new Map(),
        importGuards = new Map();
    const unexpected = (name) => {
        forbidden.push(name);
        throw new Error('Application native import/call denied');
    };
    const stubs = {
        'meteor/meteor': {
            Meteor: {
                isServer: false,
                Error,
                publish: () => unexpected('Meteor.publish'),
                startup: () => unexpected('Meteor.startup'),
                methods: () => unexpected('Meteor.methods'),
            },
        },
        'meteor/random': { Random: { id: () => unexpected('Random.id') } },
        'meteor/mongo': {
            Mongo: {
                Collection: class {
                    constructor(name) {
                        collectionNames.push(name);
                        return collection(name);
                    }
                },
            },
        },
        '/imports/api/tags': { TagsCollection: collection('tags') },
        '/imports/api/identities': { InventoryIdentitiesCollection: collection('identities') },
        '/imports/utility/NamedCollection': {
            NamedCollection: class {
                constructor(name) {
                    assert.equal(name, 'items');
                    return collection(name);
                }
            },
        },
        '/imports/utility/Logger': { default: () => ({ log() {}, warn() {} }) },
        '/imports/utility/MeteorMethods': {
            default: (items, methods) => {
                assert.equal(items, collection('items'));
                return methods;
            },
        },
        '/imports/search/InventorySearchProvider': {
            InventorySearchUnavailableError: class extends Error {},
            searchInventoryIndex: () => unexpected('searchInventoryIndex'),
        },
        '/imports/search/InventorySearchSync': {
            syncInventorySearchUpsert: async (id) => {
                indexes.push({ op: 'upsert', id });
            },
            syncInventorySearchDelete: async (id) => {
                indexes.push({ op: 'delete', id });
            },
        },
        '/imports/utility/searchQuery': { buildSearchQuery: () => unexpected('buildSearchQuery') },
        '@search': {
            scheduleAgentJournalIndex: (e) => indexes.push({ op: 'journal', id: e._id }),
            waitForAgentJournalSequence: () => unexpected('waitForAgentJournalSequence'),
        },
        '@journal': { agentRequestEvents: collection('events'), nextAgentJournalSequence: async () => ++sequence },
    };
    function load(file) {
        if (cache.has(file)) return cache.get(file).exports;
        assert(compiled.has(file), 'Only explicit source allowlist may compile/load');
        const m = { exports: {} };
        cache.set(file, m);
        const resolve = (request) => {
            imports.push(request);
            if (request === 'node:crypto') return crypto;
            if (Object.hasOwn(stubs, request)) return stubs[request];
            if (file === 'server/agent/backend.ts' && request === '../search') return stubs['@search'];
            if (file === 'server/agent/backend.ts' && request === './journal') return stubs['@journal'];
            if (request.startsWith('/imports/')) return load(request.slice(1) + '.ts');
            if (request.startsWith('.'))
                return load(path.posix.normalize(path.posix.join(path.posix.dirname(file), request)) + '.ts');
            return unexpected(request);
        };
        importGuards.set(file, resolve);
        vm.runInNewContext(
            compiled.get(file),
            { require: resolve, module: m, exports: m.exports, Date, Error, Buffer },
            { timeout: 1000, filename: file }
        );
        return m.exports;
    }
    const service = load('server/agent/service.ts');
    const items = load('imports/api/items.ts');
    const backend = load('server/agent/backend.ts').agentBackend;
    const invoke = service.createAgentService(backend);
    const f = {
        collection,
        probeImport: (request) => importGuards.get('server/agent/backend.ts')(request),
        items,
        backend,
        invoke,
        service,
        load,
        writes,
        reads,
        imports,
        forbidden,
        indexes,
        collectionNames,
        setHook: (fn) => {
            hook = fn;
        },
    };
    collection('items').rows.set('target', seed('target'));
    collection('items').rows.set('parent', seed('parent', { isContainer: true, locked: true }));
    return f;
}
const itemWrites = (f) => f.writes.filter((w) => w.name === 'items');
const current = (f, id = 'target') => copy(f.collection('items').rows.get(id));
const request = (f, op, fields = {}) => ({
    op,
    requestId: 'synthetic-' + op,
    source: { system: 'pure-lock-characterization', reference: 'synthetic-only' },
    itemId: 'target',
    expectedVersion: f.service.version(current(f)),
    ...fields,
});
const assertProperties = (item) => assert.deepEqual(plain(item.properties), properties);

test('actual modules instantiate fake collections only; Meteor startup, native/driver/fs/process imports cannot fall through', () => {
    const f = fixture();
    assert.deepEqual(f.collectionNames, ['agent_locks']);
    assert.deepEqual(f.forbidden, []);
    for (const name of ['node:fs', 'node:net', 'node:child_process', 'mongodb', 'server/main.ts']) {
        assert.throws(() => f.load(name));
    }
    assert.deepEqual(f.forbidden, []); // Unknown modules were rejected at explicit allowlist, not loaded.
});
test('VM application require map rejects native modules and Meteor startup calls before real loads', () => {
    const f = fixture();
    for (const name of [
        'node:fs',
        'node:fs/promises',
        'node:net',
        'node:child_process',
        'node:async_hooks',
        'mongodb',
        'dockerode',
    ]) {
        assert.throws(() => f.probeImport(name), /native import/);
    }
    assert.equal(f.forbidden.length, 7);
    const meteor = f.probeImport('meteor/meteor').Meteor;
    assert.throws(
        () =>
            meteor.startup(() => {
                throw Error('must not execute');
            }),
        /native import/
    );
    assert.throws(() => meteor.publish('unused'), /native import/);
});
for (const op of ['lock', 'unlock']) {
    test(op + ': unchanged snapshot passes actual service/backend/helper with _id-only write', async () => {
        const f = fixture();
        f.collection('items').rows.get('target').locked = op === 'unlock';
        const r = await f.invoke(request(f, op));
        assert.equal(r.ok, true);
        assert.equal(r.result.item.locked, op === 'lock');
        assert.deepEqual(plain(itemWrites(f)[0].selector), { _id: 'target' });
        assertProperties(r.result.item);
    });
    test(op + ': stale before service precheck rejects without reserve or item write', async () => {
        const f = fixture();
        const req = request(f, op);
        f.collection('items').rows.get('target').description = 'Synthetic earlier edit';
        await assert.rejects(f.invoke(req), (e) => e.code === 'conflict');
        assert.equal(itemWrites(f).length, 0);
        assert.equal(f.collection('events').rows.size, 0);
    });
    test(
        op +
            ': actual nonparticipant helper edit after precheck is accepted by _id-only lock write; unrelated metadata survives',
        async () => {
            const f = fixture();
            f.collection('items').rows.get('target').locked = op === 'unlock';
            const req = request(f, op),
                before = current(f);
            f.setHook(async () => {
                await f.items.updateInventoryItem('target', { description: 'Synthetic intervening edit' });
            });
            const r = await f.invoke(req);
            assert.equal(r.ok, true);
            assert.equal(r.result.item.locked, op === 'lock');
            assert.equal(r.result.item.description, 'Synthetic intervening edit');
            assertProperties(r.result.item);
            assert.notEqual(r.result.version, req.expectedVersion);
            const w = itemWrites(f);
            assert.equal(w.length, 2);
            assert.deepEqual(plain(w[1].selector), { _id: 'target' });
            const event = f.collection('events').rows.get(req.requestId);
            assert.equal(event.before.version, req.expectedVersion);
            assert.equal(event.before.item.description, before.description);
            assert.equal(event.after.item.description, 'Synthetic intervening edit');
            assert.equal(event.status, 'completed');
            observations.push({
                case: op + '-precheck-write-gap',
                observedCurrentBehavior: 'accepted_after_intervening_edit',
                expectedBusinessCAS: 'reject_stale_expected_version_at_write',
                request: plain(req),
                before: plain(event.before),
                after: plain(event.after),
                actualWrites: plain(w),
                noUnrelatedMetadataLoss: true,
            });
        }
    );
}
test('paired actual metadata patch uses snapshot selector and rejects intervening edit after reserve as indeterminate', async () => {
    const f = fixture();
    const req = request(f, 'update', { changes: { name: 'Correction' } });
    f.setHook(async () => {
        await f.items.updateInventoryItem('target', { description: 'Synthetic intervening edit' });
    });
    await assert.rejects(f.invoke(req), (e) => e.code === 'indeterminate');
    const w = itemWrites(f);
    assert.equal(w.length, 2);
    assert(Object.keys(w[1].selector).length > 1);
    assert.equal(w[1].matched, false);
    assert.equal(current(f).name, 'Synthetic target');
    assert.equal(current(f).description, 'Synthetic intervening edit');
    assertProperties(current(f));
    assert.equal(f.collection('events').rows.get(req.requestId).status, 'pending');
});
test('locked own metadata remains editable through actual agent update + conditional helper', async () => {
    const f = fixture();
    f.collection('items').rows.get('target').locked = true;
    const r = await f.invoke(request(f, 'update', { changes: { name: 'Edited locked metadata' } }));
    assert.equal(r.result.item.name, 'Edited locked metadata');
    assert.equal(r.result.item.locked, true);
    assertProperties(r.result.item);
});
test('own locked move is rejected by service validation and by direct actual helper', async () => {
    const f = fixture();
    f.collection('items').rows.get('target').locked = true;
    await assert.rejects(f.invoke(request(f, 'move', { containerId: 'parent' })), (e) => e.code === 'conflict');
    await assert.rejects(f.items.moveItem('target', 'parent'), /Cannot move locked/);
    assert.equal(itemWrites(f).length, 0);
});
test('own locked delete forbidden; unlocked leaf delete positive control', async () => {
    const f = fixture();
    f.collection('items').rows.get('target').locked = true;
    await assert.rejects(f.items.deleteInventoryItem('target'), /Cannot delete locked/);
    assert.equal(itemWrites(f).length, 0);
    f.collection('items').rows.get('target').locked = false;
    assert.equal(await f.items.deleteInventoryItem('target'), 1);
    assert.equal(current(f), undefined);
});
test('actual service + helper allow adding a child to locked container without modifying parent', async () => {
    const f = fixture();
    const parent = current(f, 'parent');
    const r = await f.invoke({
        op: 'create',
        requestId: 'synthetic-child-create',
        source: { system: 'pure-lock-characterization', reference: 'synthetic-only' },
        item: { name: 'New child', isContainer: false, containerId: 'parent', properties: copy(properties) },
    });
    assert.equal(r.result.item.containerId, 'parent');
    assert.deepEqual(plain(current(f, 'parent')), plain(parent));
    assertProperties(r.result.item);
});
test('actual service + helper allow moving unlocked child into and out of locked container', async () => {
    const f = fixture();
    const parent = current(f, 'parent');
    const r = await f.invoke(request(f, 'move', { containerId: 'parent' }));
    assert.equal(r.result.item.containerId, 'parent');
    const out = await f.invoke(request(f, 'move', { requestId: 'synthetic-move-out', containerId: null }));
    assert.equal(out.result.item.containerId, undefined);
    assert.deepEqual(plain(current(f, 'parent')), plain(parent));
    assertProperties(out.result.item);
});
test('locked noncontainer still cannot accept a child (type rule remains independent)', async () => {
    const f = fixture();
    f.collection('items').rows.get('parent').isContainer = false;
    await assert.rejects(f.invoke(request(f, 'move', { containerId: 'parent' })), (e) => e.code === 'invalid_input');
    assert.equal(itemWrites(f).length, 0);
});
test('same request lock/unlock replay performs no second write; fresh same-state requests preserve structural meaning', async () => {
    for (const op of ['lock', 'unlock']) {
        const f = fixture(),
            req = request(f, op);
        await f.invoke(req);
        const count = itemWrites(f).length;
        const replay = await f.invoke(req);
        assert.equal(replay.replayed, true);
        assert.equal(itemWrites(f).length, count);
        const next = await f.invoke(request(f, op, { requestId: 'synthetic-fresh-' + op }));
        assert.equal(next.result.item.locked, op === 'lock');
        assertProperties(next.result.item);
    }
});
test('actual exported UI aliases permit repeated lock/unlock without metadata/property changes', async () => {
    const f = fixture();
    for (const name of ['lockItem', 'lockItem', 'unlockItem', 'unlockItem'])
        assert.equal(await f.items.default[name]('target'), 1);
    assert.equal(current(f).locked, false);
    assertProperties(current(f));
    assert.equal(itemWrites(f).length, 4);
});
test('actual f462 prepared backend snapshot guard: unchanged succeeds/session propagated; stale-before-guard rejects', async () => {
    const f = fixture(),
        session = Object.freeze({ syntheticSessionOnly: true }),
        row = seed('prepared'),
        calls = [];
    const fakeRows = new Map([['prepared', copy(row)]]);
    const db = {
        collection(name) {
            return {
                async findOne(selector, options) {
                    assert.equal(options.session, session);
                    calls.push({ op: 'findOne', name, selector: copy(selector) });
                    return copy(fakeRows.get(selector._id)) ?? null;
                },
                async replaceOne(selector, next, options) {
                    assert.equal(options.session, session);
                    calls.push({ op: 'replaceOne', name, selector: copy(selector), next: copy(next) });
                    if (!fakeRows.has(selector._id)) return { matchedCount: 0 };
                    fakeRows.set(selector._id, copy(next));
                    return { matchedCount: 1 };
                },
            };
        },
    };
    const backend = f.load('server/agent/preparedMutationBackend.ts').createPreparedBackend(db, session, {});
    assert.equal(await backend.setLocked(copy(row), true), true);
    assert.deepEqual(plain(calls.find((c) => c.op === 'replaceOne').selector), { _id: 'prepared' });
    const before = copy(fakeRows.get('prepared'));
    fakeRows.get('prepared').description = 'Synthetic earlier edit';
    const replaces = calls.filter((c) => c.op === 'replaceOne').length;
    assert.equal(await backend.setLocked(before, false), false);
    assert.equal(calls.filter((c) => c.op === 'replaceOne').length, replaces);
    assertProperties(fakeRows.get('prepared'));
    // No transaction/session engine is modeled: after-guard interleavings and
    // write-conflict/restart guarantees are expressly UNEXECUTED in this slice.
    observations.push({
        case: 'prepared-backend-snapshot-guard',
        unchangedAccepted: true,
        staleBeforeGuardRejected: true,
        actualCalls: plain(calls),
        sameSessionPassed: true,
        mongoTransactionConflictExecuted: false,
    });
});

for (const op of ['lock', 'unlock']) {
    test(
        'FUTURE BUSINESS RED: ' + op + ' rejects edit after expectedVersion precheck',
        { skip: process.env.LOCK_CHARACTERIZATION_BUSINESS_RED !== '1' },
        async () => {
            const f = fixture();
            f.collection('items').rows.get('target').locked = op === 'unlock';
            const req = request(f, op);
            f.setHook(async () => {
                await f.items.updateInventoryItem('target', { description: 'Synthetic intervening edit' });
            });
            // Desired future CAS assertion intentionally FAILS on unchanged current code.
            // It is not a newly shipped policy or a Mongo/concurrency execution claim.
            await assert.rejects(f.invoke(req), (e) => e.code === 'conflict' || e.code === 'indeterminate');
        }
    );
}
after(() => {
    if (process.env.LOCK_CHARACTERIZATION_EVIDENCE === '1') {
        writeFileSync(
            root + '/docs/verification/bd-1fp-resource-contract/lock-characterization/OBSERVATIONS.json',
            JSON.stringify(
                {
                    scope: 'PURE_VM_FAKE_COLLECTIONS_ONLY',
                    businessBehaviorChanged: false,
                    nativeMongoExecuted: false,
                    meteorStarted: false,
                    householdAccessed: false,
                    observations,
                },
                null,
                2
            ) + '\n'
        );
    }
});
