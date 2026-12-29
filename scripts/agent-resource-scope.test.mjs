import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import ts from '../meteor-app/node_modules/typescript/lib/typescript.js';

const output = mkdtempSync(join(tmpdir(), 'inventory-resource-contract-'));
for (const [name, path] of [
    ['service', 'server/agent/service'],
    ['resourceScope', 'server/agent/resourceScope'],
    ['deviceDetails', 'imports/utility/deviceDetails'],
]) {
    writeFileSync(
        join(output, `${name}.js`),
        ts.transpileModule(
            readFileSync(new URL(`../meteor-app/${path}.ts`, import.meta.url), 'utf8').replace(
                '/imports/utility/deviceDetails',
                './deviceDetails'
            ),
            { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
        ).outputText
    );
}
const require = createRequire(import.meta.url);
const {
    parseScopedMutation: parse,
    deriveResourceScope: derive,
    assessAdmission: assess,
    scopesOverlap: overlap,
    resourceKey: key,
} = require(join(output, 'resourceScope.js'));
const { version, createAgentService } = require(join(output, 'service.js'));
process.on('exit', () => rmSync(output, { recursive: true, force: true }));
const source = { system: 'synthetic-contract', reference: 'bd-1fp.1' };
const item = (id, parent, isContainer = false) => ({
    _id: id,
    name: id,
    isContainer,
    tagIds: [],
    ...(parent ? { containerId: parent } : {}),
    createdAt: new Date(0),
    modifiedAt: new Date(0),
});
const fixture = () => {
    const items = new Map([
        ['a', item('a', 'room-a')],
        ['b', item('b', 'room-b')],
        ['room-a', item('room-a', 'root', true)],
        ['room-b', item('room-b', 'root', true)],
        ['root', item('root', undefined, true)],
    ]);
    const tags = new Map([
        [
            'tag-a',
            { _id: 'tag-a', name: 'A', parentTagId: '', path: [], createdAt: new Date(0), modifiedAt: new Date(0) },
        ],
    ]);
    const owners = new Map();
    const snapshot = {
        getItem: async (id) => structuredClone(items.get(id)),
        getTag: async (id) => structuredClone(tags.get(id)),
        identityOwner: async (i) => owners.get(JSON.stringify(i)),
        identities: async () => [],
    };
    return { items, tags, owners, snapshot };
};
const update = (f, id, requestId = `update-${id}`, extra = {}) => ({
    op: 'update',
    requestId,
    source,
    itemId: id,
    expectedVersion: version(f.items.get(id)),
    changes: { name: `Changed ${id}` },
    ...extra,
});
const create = (id, extra = {}) => ({
    op: 'create',
    requestId: id,
    source,
    item: { name: id, isContainer: false },
    ...extra,
});
const record = (mutation, scope, status = 'pending') => ({
    requestId: mutation.request.requestId,
    fingerprint: mutation.fingerprint,
    status,
    scope,
});
const rejects = async (fn, code) => await assert.rejects(fn, (e) => e.code === code);
const admission = async (mutation, scope, records) => {
    if (process.env.RESOURCE_SCOPE_BASELINE === '1') {
        // Actual legacy service with its durable global writer already held by
        // a different unresolved request. No domain backend is needed: it stops
        // before validation/reservation/mutation, exactly the regression trigger.
        const service = createAgentService({ event: async () => undefined, lock: async () => false });
        await service(mutation.request);
    }
    return assess(mutation, scope, records);
};

test('strict dependency envelope rejects caller scopes and keeps legacy fingerprints', () => {
    const plain = create('one');
    assert.equal(parse(plain).fingerprint, version(parse(plain).request));
    assert.deepEqual(parse({ ...plain, dependsOnRequestIds: ['z', 'a', 'z'] }).dependsOnRequestIds, ['a', 'z']);
    assert.equal(
        parse({ ...plain, dependsOnRequestIds: ['a', 'z'] }).fingerprint,
        parse({ ...plain, dependsOnRequestIds: ['z', 'a'] }).fingerprint
    );
    for (const extra of [
        { resources: ['a'] },
        { scope: [] },
        { dependsOnRequestIds: ['one'] },
        { dependsOnRequestIds: [null] },
        { dependsOnRequestIds: 'a' },
        { dependsOnRequestIds: Array(101).fill('a') },
    ]) {
        assert.throws(
            () => parse({ ...plain, ...extra }),
            (e) => e.code === 'invalid_input'
        );
    }
    assert.throws(
        () => parse({ op: 'get', itemId: 'a' }),
        (e) => e.code === 'invalid_input'
    );
});

test('unrelated item corrections are admitted while only the overlapping item is quarantined', async () => {
    const f = fixture(),
        a = parse(update(f, 'a')),
        b = parse(update(f, 'b'));
    const [sa, sb] = await Promise.all([derive(a, f.snapshot), derive(b, f.snapshot)]);
    assert.equal(overlap(sa, sb), false);
    assert.equal(await admission(b, sb, [record(a, sa, 'indeterminate')]), 'admit');
    assert.throws(
        () => assess(parse(update(f, 'a', 'other-a')), sa, [record(a, sa)]),
        (e) => e.code === 'resource_busy'
    );
});

test('incomplete dependencies block only the dependent request and do not reserve unrelated work', async () => {
    const f = fixture(),
        a = parse(update(f, 'a')),
        sa = await derive(a, f.snapshot);
    const b = parse(update(f, 'b', 'dependent', { dependsOnRequestIds: [a.request.requestId] })),
        sb = await derive(b, f.snapshot);
    const records = [record(a, sa)];
    assert.throws(
        () => assess(b, sb, records),
        (e) => e.code === 'dependency_pending'
    );
    const independent = parse(update(f, 'b', 'independent'));
    assert.equal(await admission(independent, sb, records), 'admit');
    assert.equal(assess(b, sb, [record(a, sa, 'completed')]), 'admit');
    assert.throws(
        () => assess(b, sb, []),
        (e) => e.code === 'dependency_pending'
    );
    assert.equal(records.length, 1);
});

test('server derives deterministic create IDs, tag predicates and identity ownership', async () => {
    const f = fixture(),
        r = parse(
            create('create-a', {
                item: { name: 'New', isContainer: false, containerId: 'room-a', tagIds: ['tag-a'] },
                externalIdentity: { namespace: 'sticker', value: 'new' },
            })
        );
    const scope = await derive(r, f.snapshot);
    assert(
        scope.claims.some(
            (c) =>
                c.key === key('item', `agent-${version('create-a')}`) &&
                c.expectedVersion === null &&
                c.mode === 'write'
        )
    );
    for (const id of ['room-a', 'root'])
        assert(
            scope.claims.some(
                (c) => c.key === key('item', id) && c.mode === 'read' && c.expectedVersion === version(f.items.get(id))
            )
        );
    assert(scope.claims.some((c) => c.key === key('tag', 'tag-a')));
    assert(scope.claims.some((c) => c.key.startsWith('["identity",') && c.mode === 'write'));
    f.owners.set(JSON.stringify(r.request.externalIdentity), 'somebody-else');
    await rejects(() => derive(r, f.snapshot), 'conflict');
    const t1 = parse({ op: 'createTag', requestId: 'tag-one', source, tag: { name: 'One', parentTagId: 'tag-a' } }),
        t2 = parse({ op: 'createTag', requestId: 'tag-two', source, tag: { name: 'Two', parentTagId: 'tag-a' } });
    assert.equal(overlap(await derive(t1, f.snapshot), await derive(t2, f.snapshot)), true);
});

test('hierarchy guards block ancestor moves and reciprocal moves, while sibling branches share read ancestors', async () => {
    const f = fixture();
    const move = (id, parent, requestId = id) =>
        parse({
            op: 'move',
            requestId,
            source,
            itemId: id,
            expectedVersion: version(f.items.get(id)),
            containerId: parent,
        });
    const createA = parse(create('child-a', { item: { name: 'Child', isContainer: false, containerId: 'room-a' } }));
    const createB = parse(create('child-b', { item: { name: 'Child', isContainer: false, containerId: 'room-b' } }));
    const [sa, sb] = await Promise.all([derive(createA, f.snapshot), derive(createB, f.snapshot)]);
    assert.equal(overlap(sa, sb), false);
    assert.equal(await admission(createB, sb, [record(createA, sa)]), 'admit');
    assert.equal(overlap(sa, await derive(move('room-a', 'room-b'), f.snapshot)), true);
    assert.equal(
        overlap(await derive(move('room-a', 'room-b'), f.snapshot), await derive(move('room-b', 'room-a'), f.snapshot)),
        true
    );
    await rejects(() => derive(move('room-a', 'room-a'), f.snapshot), 'invalid_input');
    f.items.get('root').containerId = 'room-a';
    await rejects(() => derive(createA, f.snapshot), 'invalid_input');
});

test('identity scopes conflict across target items and aggregate readbacks guard concurrent binding', async () => {
    const f = fixture(),
        identity = { namespace: 'sticker', value: 'shared' };
    const bind = (id) =>
        parse({
            op: 'bindIdentity',
            requestId: `bind-${id}`,
            source,
            itemId: id,
            expectedVersion: version(f.items.get(id)),
            externalIdentity: identity,
        });
    const a = await derive(bind('a'), f.snapshot),
        b = await derive(bind('b'), f.snapshot);
    assert.equal(overlap(a, b), true);
    assert.equal(overlap(a, await derive(parse(update(f, 'a')), f.snapshot)), true);
});

test('preconditions detect stale versions, missing tags, reused create IDs and locked moves', async () => {
    const f = fixture();
    await rejects(() => derive(parse(update(f, 'a', 'stale', { expectedVersion: 'stale' })), f.snapshot), 'conflict');
    await rejects(
        () =>
            derive(
                parse(create('missing-tag', { item: { name: 'X', isContainer: false, tagIds: ['missing'] } })),
                f.snapshot
            ),
        'invalid_input'
    );
    f.items.set(`agent-${version('collision')}`, item(`agent-${version('collision')}`));
    await rejects(() => derive(parse(create('collision')), f.snapshot), 'conflict');
    f.items.get('a').locked = true;
    await rejects(
        () =>
            derive(
                parse({
                    op: 'move',
                    requestId: 'locked',
                    source,
                    itemId: 'a',
                    expectedVersion: version(f.items.get('a')),
                    containerId: 'room-b',
                }),
                f.snapshot
            ),
        'conflict'
    );
});

test('durable restart decisions preserve replay/conflicts and never silently resume pending outcomes', async () => {
    const f = fixture();
    const commands = [
        create('create'),
        update(f, 'a'),
        {
            op: 'move',
            requestId: 'move',
            source,
            itemId: 'a',
            expectedVersion: version(f.items.get('a')),
            containerId: 'room-b',
        },
        ...['lock', 'unlock', 'bindIdentity'].map((op) => ({
            op,
            requestId: op,
            source,
            itemId: 'a',
            expectedVersion: version(f.items.get('a')),
            ...(op === 'bindIdentity' ? { externalIdentity: { namespace: 'id', value: 'x' } } : {}),
        })),
        { op: 'createTag', requestId: 'tag', source, tag: { name: 'New' } },
    ];
    for (const command of commands) {
        const m = parse(command),
            scope = await derive(m, f.snapshot);
        const restart = JSON.parse(JSON.stringify([record(m, scope, 'completed')]));
        assert.equal(assess(m, scope, restart), 'replay');
        const changed = { ...m, fingerprint: 'different' };
        assert.throws(
            () => assess(changed, scope, restart),
            (e) => e.code === 'conflict'
        );
        restart[0].status = 'pending';
        assert.throws(
            () => assess(m, scope, restart),
            (e) => e.code === 'indeterminate'
        );
    }
    const a = parse(update(f, 'a')),
        sa = await derive(a, f.snapshot),
        b = parse(update(f, 'b')),
        sb = await derive(b, f.snapshot);
    const restart = JSON.parse(JSON.stringify([record(a, sa, 'indeterminate')]));
    assert.equal(assess(b, sb, restart), 'admit');
    const legacy = { ...record(a, sa), scope: undefined };
    assert.throws(
        () => assess(b, sb, [legacy]),
        (e) => e.code === 'migration_required'
    );
    assert.equal(assess(a, sa, [{ ...legacy, status: 'completed' }]), 'replay');
    for (const scope of [
        { schemaVersion: 2, claims: [] },
        { schemaVersion: 1, claims: [] },
        { schemaVersion: 1, claims: [null] },
        { schemaVersion: 1, claims: [{ key: 'x', mode: 'write', expectedVersion: 'invalid' }] },
    ]) {
        assert.throws(
            () => assess(b, sb, [{ ...legacy, scope }]),
            (e) => e.code === 'migration_required'
        );
    }
});

test('pure admission deliberately does not reserve; an atomic adapter remains mandatory', async () => {
    const f = fixture();
    const first = parse(update(f, 'a', 'first'));
    const second = parse(update(f, 'a', 'second'));
    const scope = await derive(first, f.snapshot);
    // Two isolated decisions over an empty snapshot both admit. Never wire this
    // pure function as a read-then-write locking implementation.
    assert.equal(assess(first, scope, []), 'admit');
    assert.equal(assess(second, scope, []), 'admit');
    assert.throws(
        () => assess(second, scope, [record(first, scope)]),
        (e) => e.code === 'resource_busy'
    );
});

test('unknown or malformed persisted resource coverage fails closed before overlap decisions', async () => {
    const f = fixture();
    const a = parse(update(f, 'a'));
    const b = parse(update(f, 'b'));
    const scope = await derive(b, f.snapshot);
    const validHash = version('snapshot');
    const invalidClaims = [
        { key: '["future-resource","a"]', mode: 'write', expectedVersion: validHash },
        { key: 'not-a-resource-key', mode: 'write', expectedVersion: null },
        { key: '["tag-siblings",broken', mode: 'write' },
        { key: '["item","a","extra"]', mode: 'write', expectedVersion: validHash },
        { key: '[ "item", "a" ]', mode: 'write', expectedVersion: validHash },
        { key: '["item",""]', mode: 'write', expectedVersion: validHash },
        { key: '["identity","not-a-hash"]', mode: 'write', expectedVersion: null },
        { key: key('item', 'a'), mode: 'read', expectedVersion: null },
        { key: key('item', 'a'), mode: 'write', expectedVersion: null },
        { key: key('tag', 'a'), mode: 'write', expectedVersion: null },
        { key: key('tag', 'a'), mode: 'read', expectedVersion: null },
        { key: key('tag', 'a'), mode: 'write', expectedVersion: validHash },
        { key: key('item-identities', 'a'), mode: 'write', expectedVersion: null },
        { key: key('identity', validHash), mode: 'read', expectedVersion: validHash },
        { key: key('tag-siblings', ''), mode: 'write', expectedVersion: null },
        { key: key('tag-siblings', ''), mode: 'read' },
        { key: key('item', 'a'), mode: 'write', expectedVersion: validHash, extra: true },
    ];
    for (const claim of invalidClaims) {
        const pending = record(a, { schemaVersion: 1, claims: [claim] });
        assert.throws(
            () => assess(b, scope, [pending]),
            (e) => e.code === 'migration_required',
            JSON.stringify(claim)
        );
    }
    const good = await derive(a, f.snapshot);
    for (const malformed of [
        { schemaVersion: 1, claims: [...good.claims, ...good.claims] },
        { schemaVersion: 1, claims: good.claims, extra: true },
    ])
        assert.throws(
            () => assess(b, scope, [record(a, malformed)]),
            (e) => e.code === 'migration_required'
        );
    assert.equal(assess(b, scope, [record(a, JSON.parse(JSON.stringify(good)))]), 'admit');
    for (const command of [
        create('valid-new-item'),
        { op: 'createTag', requestId: 'valid-new-tag', source, tag: { name: 'New tag' } },
        {
            op: 'bindIdentity',
            requestId: 'valid-binding',
            source,
            itemId: 'a',
            expectedVersion: version(f.items.get('a')),
            externalIdentity: { namespace: 'id', value: 'new' },
        },
    ]) {
        const pendingMutation = parse(command);
        const pendingScope = await derive(pendingMutation, f.snapshot);
        assert.equal(assess(b, scope, [record(pendingMutation, JSON.parse(JSON.stringify(pendingScope)))]), 'admit');
    }
});
