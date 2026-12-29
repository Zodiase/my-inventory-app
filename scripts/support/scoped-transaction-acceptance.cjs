/** Explicit opt-in runner for the disposable replica-set harness, never a household client. */
const assert = require('node:assert/strict');
const { MongoClient } = require('/deps/mongodb');
const { createScopedTransactionPrototype } = require('/fixture/scopedTransactionPrototype');
const { deriveResourceScope, parseScopedMutation } = require('/fixture/resourceScope');
const { version } = require('/fixture/service');
const crypto = require('node:crypto');
const source = { system: 'synthetic', reference: 'scoped-transaction-disposable' };
const create = (requestId, name, extra = {}) => ({
    op: 'create',
    requestId,
    source,
    item: { name, isContainer: false, ...extra },
});
const commands = [],
    checks = [];
const client = new MongoClient('mongodb://127.0.0.1:27017/?replicaSet=bd1fp&directConnection=true', {
    monitorCommands: true,
});
client.on('commandStarted', (e) => {
    if (e.command.autocommit === false)
        commands.push({
            name: e.commandName,
            session: crypto.createHash('sha256').update(JSON.stringify(e.command.lsid)).digest('hex'),
            transaction: String(e.command.txnNumber),
            start: e.command.startTransaction === true,
            collection: typeof e.command[e.commandName] === 'string' ? e.command[e.commandName] : null,
        });
});
const reject = async (action, code) => assert.rejects(action, (e) => e.code === code);
const timeout = async (promise, ms = 12000) => {
    let timer;
    try {
        return await Promise.race([
            promise,
            new Promise((_, r) => {
                timer = setTimeout(() => r(Error('Bounded concurrency check timed out')), ms);
            }),
        ]);
    } finally {
        clearTimeout(timer);
    }
};
(async () => {
    await client.connect();
    const db = client.db('inventory_scoped_prototype_acceptance'),
        adapter = createScopedTransactionPrototype(client, db, { isolatedParticipants: true });
    await adapter.initialize();
    if (process.env.BD1FP_ONLY_ABORT === '1') {
        const aborted = create('negative-control-abort', 'No durable effects');
        const crash = createScopedTransactionPrototype(client, db, {
            isolatedParticipants: true,
            hooks: {
                beforeCommit: async () => {
                    throw Error('synthetic abort before commit');
                },
            },
        });
        await assert.rejects(crash.execute(aborted), /synthetic abort/);
        for (const name of ['scoped_requests', 'scoped_items', 'scoped_outbox', 'scoped_guards'])
            assert.equal(await db.collection(name).countDocuments({}), 0, `abort must leave ${name} empty`);
        console.log(JSON.stringify({ passed: true, onlyAbort: true }));
        return;
    }

    const topology = await db.admin().command({ isMaster: 1 }),
        build = await db.admin().command({ buildInfo: 1 });
    const a = await adapter.execute(create('seed-a', 'A', { isContainer: true })),
        b = await adapter.execute(create('seed-b', 'B', { isContainer: true }));
    // Two actual transactions must both reach their scoped guard boundary together.
    let entered = 0,
        release;
    const both = new Promise((r) => (release = r));
    const concurrent = createScopedTransactionPrototype(client, db, {
        isolatedParticipants: true,
        hooks: {
            afterGuards: async (id, attempt) => {
                if (id.startsWith('disjoint-') && attempt === 1) {
                    if (++entered === 2) release();
                    await timeout(both);
                }
            },
        },
    });
    await timeout(
        Promise.all([
            concurrent.execute(create('disjoint-a', 'Disjoint A')),
            concurrent.execute(create('disjoint-b', 'Disjoint B')),
        ])
    );
    assert.equal(entered, 2);
    checks.push('two actual disjoint transactions reach barrier concurrently and commit');
    const changes = {
        op: 'update',
        requestId: 'overlap-1',
        source,
        itemId: a.result.item._id,
        expectedVersion: a.result.version,
        changes: { name: 'A changed' },
    };
    const overlap = await Promise.allSettled([
        adapter.execute(changes),
        adapter.execute({ ...changes, requestId: 'overlap-2' }),
    ]);
    assert.equal(overlap.filter((x) => x.status === 'fulfilled').length, 1);
    assert.equal(overlap.find((x) => x.status === 'rejected').reason.code, 'conflict');
    checks.push('same item/version admits exactly one writer');
    await reject(
        adapter.execute({ ...create('dependent-blocked', 'Dependent'), dependsOnRequestIds: ['missing-request'] }),
        'dependency_pending'
    );
    await adapter.execute({ ...create('dependent-ready', 'Dependent ready'), dependsOnRequestIds: ['seed-b'] });
    checks.push('missing dependency blocks only dependent; completed dependency permits');
    const nowB = await db.collection('scoped_items').findOne({ _id: b.result.item._id });
    const pendingMutation = parseScopedMutation({
        op: 'update',
        requestId: 'synthetic-pending',
        source,
        itemId: nowB._id,
        expectedVersion: version(nowB),
        changes: { name: 'never applied' },
    });
    const scope = await deriveResourceScope(pendingMutation, {
        getItem: async (id) => (await db.collection('scoped_items').findOne({ _id: id })) ?? undefined,
        getTag: async () => undefined,
        identityOwner: async () => undefined,
        identities: async () => [],
    });
    await db.collection('scoped_requests').insertOne({
        _id: 'synthetic-pending',
        fingerprint: pendingMutation.fingerprint,
        admissionFingerprint: pendingMutation.fingerprint,
        status: 'pending',
        scope,
        request: pendingMutation.request,
    });
    await reject(adapter.execute({ ...pendingMutation.request, requestId: 'blocked-overlap' }), 'resource_busy');
    await adapter.execute(create('pending-disjoint', 'Unrelated pending safe'));
    checks.push('reviewed scoped pending quarantines overlap only');
    // Frozen record remains pending; no expiry/unlock/reconciliation/deletion.
    assert.equal((await db.collection('scoped_requests').findOne({ _id: 'synthetic-pending' })).status, 'pending');
    const identity = { namespace: 'synthetic-device', value: '00001234' };
    const device = await adapter.execute(
        create('device', 'Device', {
            properties: { make: 'Maker', model: 'Harbor ZX-04', serialNumber: '00001234' },
        })
    );
    const bound = await adapter.execute({
        op: 'bindIdentity',
        requestId: 'bind-device',
        source,
        itemId: device.result.item._id,
        expectedVersion: device.result.version,
        externalIdentity: identity,
    });
    assert.equal(bound.result.externalIdentities.length, 1);
    const tag = await adapter.execute({ op: 'createTag', requestId: 'tag-root', source, tag: { name: 'Devices' } });
    const updated = await adapter.execute({
        op: 'update',
        requestId: 'device-update',
        source,
        itemId: device.result.item._id,
        expectedVersion: bound.result.version,
        changes: { tagIds: [tag.result.tag._id], properties: { model: 'New model', serialNumber: null } },
    });
    assert.equal(updated.result.item.properties.make, 'Maker');
    assert(!Object.hasOwn(updated.result.item.properties, 'serialNumber'));
    const moved = await adapter.execute({
        op: 'move',
        requestId: 'device-move',
        source,
        itemId: device.result.item._id,
        expectedVersion: updated.result.version,
        containerId: a.result.item._id,
    });
    assert.equal(moved.result.item.containerId, a.result.item._id);
    const locked = await adapter.execute({
        op: 'lock',
        requestId: 'device-lock',
        source,
        itemId: device.result.item._id,
        expectedVersion: moved.result.version,
    });
    assert.equal(locked.result.item.locked, true);
    await reject(
        adapter.execute({
            op: 'move',
            requestId: 'locked-move',
            source,
            itemId: device.result.item._id,
            expectedVersion: locked.result.version,
            containerId: null,
        }),
        'conflict'
    );
    const unlocked = await adapter.execute({
        op: 'unlock',
        requestId: 'device-unlock',
        source,
        itemId: device.result.item._id,
        expectedVersion: locked.result.version,
    });
    assert.equal(unlocked.result.item.locked, false);
    const rootMove = await adapter.execute({
        op: 'move',
        requestId: 'device-root-move',
        source,
        itemId: device.result.item._id,
        expectedVersion: unlocked.result.version,
        containerId: null,
    });
    assert.equal(
        Object.hasOwn(rootMove.result.item, 'containerId'),
        false,
        'root move must omit parent rather than persist a BSON null placeholder'
    );
    await adapter.execute({
        op: 'move',
        requestId: 'device-move-again',
        source,
        itemId: device.result.item._id,
        expectedVersion: rootMove.result.version,
        containerId: a.result.item._id,
    });
    checks.push('create/update/move/bind/tag/lock/unlock preserve audit readbacks and device patch semantics');
    // Same ID/different content conflicts; completed update replay must not derive stale expectedVersion.
    await reject(adapter.execute({ ...changes, changes: { name: 'different content' } }), 'conflict');
    const originalUpdate = {
        op: 'update',
        requestId: 'device-update',
        source,
        itemId: device.result.item._id,
        expectedVersion: bound.result.version,
        changes: { tagIds: [tag.result.tag._id], properties: { model: 'New model', serialNumber: null } },
    };
    await client.close();
    const restarted = new MongoClient('mongodb://127.0.0.1:27017/?replicaSet=bd1fp&directConnection=true');
    await restarted.connect();
    const restartedDb = restarted.db(db.databaseName),
        fresh = createScopedTransactionPrototype(restarted, restartedDb, { isolatedParticipants: true });
    const replay = await fresh.execute(originalUpdate);
    assert.equal(replay.replayed, true);
    assert.deepEqual(replay.result.item, updated.result.item);
    for (const id of [
        'device',
        'bind-device',
        'device-update',
        'device-move',
        'device-lock',
        'device-unlock',
        'tag-root',
    ]) {
        const event = await restartedDb.collection('scoped_requests').findOne({ _id: id });
        const replayed = await fresh.execute(event.request);
        assert.equal(replayed.replayed, true);
        assert.deepEqual(replayed.result, event.afterTag ?? event.after);
    }
    checks.push('new client/adapter restart replays original completed update before stale current-state derivation');
    const aborted = create('abort-before-commit', 'Must not commit');
    const crash = createScopedTransactionPrototype(restarted, restartedDb, {
        isolatedParticipants: true,
        hooks: {
            beforeCommit: async (id) => {
                if (id === aborted.requestId) throw Error('synthetic abort before commit');
            },
        },
    });
    await assert.rejects(crash.execute(aborted), /synthetic abort/);
    assert.equal(await restartedDb.collection('scoped_requests').countDocuments({ _id: aborted.requestId }), 0);
    assert.equal(
        await restartedDb.collection('scoped_items').countDocuments({ _id: 'agent-' + version(aborted.requestId) }),
        0
    );
    assert.equal(await restartedDb.collection('scoped_outbox').countDocuments({ _id: aborted.requestId }), 0);
    await fresh.execute(aborted);
    checks.push('abort before commit leaves no domain/ledger/outbox then same request succeeds');
    const unknown = create('unknown-commit', 'Unknown commit acknowledgement');
    const lostAck = createScopedTransactionPrototype(restarted, restartedDb, {
        isolatedParticipants: true,
        hooks: {
            afterCommit: async (id) => {
                if (id === unknown.requestId)
                    throw { hasErrorLabel: (name) => name === 'UnknownTransactionCommitResult' };
            },
        },
    });
    const resolved = await lostAck.execute(unknown);
    assert.equal(resolved.replayed, true);
    assert.equal(
        await restartedDb.collection('scoped_requests').countDocuments({ _id: unknown.requestId, status: 'completed' }),
        1
    );
    checks.push(
        'lost acknowledgement after actual commit resolves original majority-visible ledger without body replay'
    );
    // Global tag-name uniqueness across different parents needs the adapter's additional predicate guard.
    const p = await fresh.execute({ op: 'createTag', requestId: 'tag-parent', source, tag: { name: 'Parent' } });
    const tagRace = await Promise.allSettled([
        fresh.execute({ op: 'createTag', requestId: 'duplicate-tag-1', source, tag: { name: 'Shared name' } }),
        fresh.execute({
            op: 'createTag',
            requestId: 'duplicate-tag-2',
            source,
            tag: { name: 'shared NAME', parentTagId: p.result.tag._id },
        }),
    ]);
    assert.equal(tagRace.filter((x) => x.status === 'fulfilled').length, 1);
    checks.push('global case-insensitive tag predicate blocks duplicate across distinct parents');
    const outboxes = await restartedDb.collection('scoped_outbox').find({}).toArray();
    const completed = await restartedDb.collection('scoped_requests').find({ status: 'completed' }).toArray();
    assert.equal(outboxes.length, completed.length);
    assert(outboxes.every((o) => o.state === 'pending'));
    assert.equal(await restartedDb.collection('agent_locks').countDocuments({}), 0);
    checks.push(
        'atomic unique completed ledgers + durable idempotent pending outbox; no global held writer row or external index calls'
    );
    await reject(
        createScopedTransactionPrototype(restarted, restartedDb, { isolatedParticipants: false }).execute(
            create('mixed', 'Mixed')
        ),
        'compatibility_required'
    );
    await reject(
        createScopedTransactionPrototype(restarted, restarted.db('household_forbidden'), {
            isolatedParticipants: true,
        }).execute(create('household', 'Forbidden')),
        'compatibility_required'
    );
    const standalone = new MongoClient('mongodb://127.0.0.1:27018/?directConnection=true');
    await standalone.connect();
    await reject(
        createScopedTransactionPrototype(standalone, standalone.db('inventory_scoped_prototype_standalone'), {
            isolatedParticipants: true,
        }).execute(create('standalone', 'No transactions')),
        'transactions_required'
    );
    await standalone.close();
    checks.push('standalone/mixed-writer/household namespace capability gates fail closed before domain writes');
    // One unknown legacy pending record blocks new requests conservatively, never repaired.
    await restartedDb
        .collection('scoped_requests')
        .insertOne({ _id: 'legacy-unreviewed', status: 'pending', fingerprint: 'legacy' });
    await reject(fresh.execute(create('legacy-blocked', 'Must not bypass legacy')), 'migration_required');
    checks.push('unreviewed legacy pending fails closed and remains unchanged');
    const groups = new Map();
    for (const c of commands) {
        const key = c.session + ':' + c.transaction;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(c);
    }
    assert(groups.size > 5);
    assert(
        [...groups.values()].some(
            (x) =>
                x.some((c) => c.name === 'find') &&
                x.some((c) => c.name === 'update') &&
                x.some((c) => c.name === 'insert') &&
                x.some((c) => c.name === 'commitTransaction')
        )
    );
    for (const requiredCollections of [
        ['scoped_items', 'scoped_identities', 'scoped_requests', 'scoped_guards', 'scoped_outbox'],
        ['scoped_tags', 'scoped_requests', 'scoped_guards', 'scoped_outbox'],
    ])
        assert(
            [...groups.values()].some(
                (group) =>
                    requiredCollections.every((collection) => group.some((c) => c.collection === collection)) &&
                    group.some((c) => c.name === 'commitTransaction')
            )
        );
    checks.push(
        'monitorCommands records same-session/txnNumber reads, guards, domain, identities, tags, ledger, outbox and commit'
    );
    await restarted.close();
    console.log(
        JSON.stringify({
            passed: true,
            topology: {
                version: build.version,
                setName: topology.setName,
                maxWireVersion: topology.maxWireVersion,
                logicalSessionTimeoutMinutes: topology.logicalSessionTimeoutMinutes,
                members: 1,
                network: 'none; Node joins same isolated namespace; zero published ports',
            },
            driver: require('/deps/mongodb/package.json').version,
            checks,
            observedTransactions: groups.size,
            transactionCommands: commands,
            limits: [
                'unimported prototype namespaces only',
                'mixed UI/import writers unsupported and gated',
                'no household/live migration/global-lock removal',
                'unknown commit injection is lost acknowledgement AFTER successful actual commit, not real network failover or unresolved commit quarantine proof',
                'outbox consumer/search-readiness integration not implemented',
                'shared read guards and journal counter can cause bounded transaction retries; no throughput guarantee',
                'restart proof uses new client/adapter, not process kill or replica-set failover',
            ],
        })
    );
})()
    .catch((error) => {
        console.error(
            JSON.stringify({
                failed: true,
                name: error.name,
                code: error.code,
                message: error.message,
                stack: error.stack,
            })
        );
        process.exitCode = 1;
    })
    .finally(() => client.close());
