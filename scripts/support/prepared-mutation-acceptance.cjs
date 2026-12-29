/** Explicit disposable Mongo acceptance for the unimported v2 prototype. */
const assert = require('node:assert/strict');
const { MongoClient } = require('/deps/mongodb');
const { createPreparedMutationPrototype } = require('/fixture/preparedMutationPrototype');
const { version, identityKey } = require('/fixture/service');
const { fork } = require('node:child_process');
const crypto = require('node:crypto');
const source = { system: 'synthetic', reference: 'prepared-v2-acceptance' };
const create = (id, name = 'Synthetic item', extra = {}) => ({
    op: 'create',
    requestId: id,
    source,
    item: { name, isContainer: false, ...extra },
});
const clients = [],
    checks = [],
    commands = [];
let databaseCounter = 0;
const uri = 'mongodb://127.0.0.1:27017/?replicaSet=bd1fp&directConnection=true';
const deferred = () => {
    let resolve;
    const promise = new Promise((r) => (resolve = r));
    return { promise, resolve };
};
const bounded = async (promise, ms = 12000) => {
    let timer;
    try {
        return await Promise.race([
            promise,
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(Error('Bounded test phase timed out')), ms);
            }),
        ]);
    } finally {
        clearTimeout(timer);
    }
};
const connect = async (database) => {
    const client = new MongoClient(uri, { monitorCommands: true });
    clients.push(client);
    client.on('commandStarted', (e) => {
        if (e.command.autocommit === false)
            commands.push({
                name: e.commandName,
                collection: typeof e.command[e.commandName] === 'string' ? e.command[e.commandName] : null,
                session: crypto.createHash('sha256').update(JSON.stringify(e.command.lsid)).digest('hex'),
                transaction: String(e.command.txnNumber),
            });
    });
    await client.connect();
    return { client, db: client.db(database) };
};
const fixture = async (name, hooks) => {
    const f = await connect('inventory_prepared_prototype_' + name + '_' + ++databaseCounter);
    f.api = createPreparedMutationPrototype(f.client, f.db, { isolatedParticipants: true, hooks });
    await f.api.initialize();
    return f;
};
const rejects = async (promise, codes) => assert.rejects(promise, (e) => codes.includes(e.code));
const unknown = () => ({ hasErrorLabel: (name) => name === 'UnknownTransactionCommitResult' });
const oracleDb = (db, blockedId, isBlocked) =>
    new Proxy(db, {
        get(target, key) {
            if (key === 'collection')
                return (name) => {
                    const col = target.collection(name);
                    return new Proxy(col, {
                        get(c, k) {
                            if (k === 'findOne')
                                return async (filter, opts) => {
                                    if (name === 'prepared_intents' && filter?._id === blockedId && isBlocked())
                                        throw Error('injected scoped outcome read unavailable');
                                    return c.findOne(filter, opts);
                                };
                            const value = Reflect.get(c, k);
                            return typeof value === 'function' ? value.bind(c) : value;
                        },
                    });
                };
            const value = Reflect.get(target, key);
            return typeof value === 'function' ? value.bind(target) : value;
        },
    });
const ownerCount = async (db, id) =>
    (await db.collection('prepared_claims').find({ 'owners.requestId': id }).toArray()).reduce(
        (sum, row) => sum + row.owners.filter((x) => x.requestId === id).length,
        0
    );
(async () => {
    const f = await fixture('basic');
    const itemRequest = create('basic-device', 'Device', {
        properties: { make: 'Maker', model: 'Harbor ZX-04', serialNumber: '00001234' },
        description: undefined,
        containerId: undefined,
    });
    const item = await f.api.execute(itemRequest);
    assert.equal(item.result.item.properties.serialNumber, '00001234');
    assert(!Object.hasOwn(item.result.item, 'containerId'));
    assert(!Object.hasOwn(item.result.item, 'description'));
    assert.equal(item.journalId, undefined);
    const room = await f.api.execute(create('room', 'Room', { isContainer: true }));
    const tagRequest = { op: 'createTag', requestId: 'tag', source, tag: { name: 'Devices' } },
        tag = await f.api.execute(tagRequest);
    const bindRequest = {
            op: 'bindIdentity',
            requestId: 'bind',
            source,
            itemId: item.result.item._id,
            expectedVersion: item.result.version,
            externalIdentity: { namespace: 'synthetic', value: '0000' },
        },
        bound = await f.api.execute(bindRequest);
    assert.equal(bound.result.externalIdentities.length, 1);
    const updateRequest = {
            op: 'update',
            requestId: 'update',
            source,
            itemId: item.result.item._id,
            expectedVersion: bound.result.version,
            changes: { tagIds: [tag.result.tag._id], properties: { model: 'ZX-05', serialNumber: null } },
        },
        updated = await f.api.execute(updateRequest);
    assert.equal(updated.result.item.properties.make, 'Maker');
    assert(!Object.hasOwn(updated.result.item.properties, 'serialNumber'));
    const moveRequest = {
            op: 'move',
            requestId: 'move',
            source,
            itemId: item.result.item._id,
            expectedVersion: updated.result.version,
            containerId: room.result.item._id,
        },
        moved = await f.api.execute(moveRequest);
    const lockRequest = {
            op: 'lock',
            requestId: 'lock',
            source,
            itemId: item.result.item._id,
            expectedVersion: moved.result.version,
        },
        locked = await f.api.execute(lockRequest);
    assert.equal(locked.result.item.locked, true);
    const unlockRequest = {
            op: 'unlock',
            requestId: 'unlock',
            source,
            itemId: item.result.item._id,
            expectedVersion: locked.result.version,
        },
        unlocked = await f.api.execute(unlockRequest);
    const rooted = await f.api.execute({
        op: 'move',
        requestId: 'root',
        source,
        itemId: item.result.item._id,
        expectedVersion: unlocked.result.version,
        containerId: null,
    });
    assert(!Object.hasOwn(rooted.result.item, 'containerId'));
    const restarted = await connect(f.db.databaseName),
        newApi = createPreparedMutationPrototype(restarted.client, restarted.db, { isolatedParticipants: true });
    for (const request of [
        itemRequest,
        tagRequest,
        bindRequest,
        updateRequest,
        moveRequest,
        lockRequest,
        unlockRequest,
    ]) {
        const replay = await newApi.execute(request);
        assert.equal(replay.replayed, true);
    }
    const completed = await f.db.collection('prepared_requests').countDocuments({ status: 'completed' });
    assert.equal(await f.db.collection('prepared_outbox').countDocuments({ state: 'pending' }), completed);
    assert.equal(await f.db.collection('prepared_claims').countDocuments({ 'owners.0': { $exists: true } }), 0);
    assert.equal(await f.db.collection('agent_locks').countDocuments({}), 0);
    checks.push(
        'seven mutations/current device patch/root unset/exact restart replay/atomic per-request outbox; no numeric journal counter'
    );
    const seeded = await fixture('prepare');
    const request = create('same-prepare');
    const prepared = await Promise.all([seeded.api.prepare(request), seeded.api.prepare(request)]);
    assert(prepared.every((x) => x.state === 'prepared'));
    assert.equal(await seeded.db.collection('prepared_intents').countDocuments({ _id: request.requestId }), 1);
    assert((await ownerCount(seeded.db, request.requestId)) > 0);
    await rejects(seeded.api.prepare({ ...request, item: { name: 'Different', isContainer: false } }), ['conflict']);
    checks.push('same-key PREPARE idempotent durable ownership; different content conflicts');
    const beginReady = deferred(),
        releaseBegin = deferred();
    let bodies = 0;
    const raced = await fixture('begin_race', {
        afterBegin: async () => {
            beginReady.resolve();
            await bounded(releaseBegin.promise);
        },
        bodyEntered: async () => {
            bodies++;
        },
    });
    const r = create('same-begin');
    const first = raced.api.execute(r),
        second = raced.api.execute(r);
    const observed = [
        first.then(
            (v) => ({ ok: true, v }),
            (e) => ({ ok: false, e })
        ),
        second.then(
            (v) => ({ ok: true, v }),
            (e) => ({ ok: false, e })
        ),
    ];
    await bounded(beginReady.promise);
    const loser = await bounded(Promise.race(observed));
    assert.equal(loser.ok, false);
    assert.equal(loser.e.code, 'indeterminate');
    releaseBegin.resolve();
    const all = await Promise.all(observed);
    assert.equal(all.filter((x) => x.ok).length, 1);
    assert.equal(bodies, 1);
    assert.equal(await raced.db.collection('prepared_attempts').countDocuments({ requestId: r.requestId }), 1);
    checks.push('concurrent same-key BEGIN reserves one attempt and enters body once');
    const durable = await fixture('durable');
    const parent = await durable.api.execute(create('durable-room', 'Room', { isContainer: true }));
    const op = {
        op: 'update',
        requestId: 'durable-update',
        source,
        itemId: parent.result.item._id,
        expectedVersion: parent.result.version,
        changes: { name: 'Changed' },
    };
    let lost = false;
    const losePrepare = createPreparedMutationPrototype(durable.client, durable.db, {
        isolatedParticipants: true,
        hooks: {
            afterCommit: async (view) => {
                if (view.phase === 'prepare' && view.requestId === op.requestId && !lost) {
                    lost = true;
                    throw unknown();
                }
            },
        },
    });
    await rejects(losePrepare.execute(op), ['indeterminate']);
    const inspect = await durable.api.inspect(op);
    assert.equal(inspect.state, 'prepared');
    assert.equal(inspect.hasActiveAttempt, false);
    assert((await ownerCount(durable.db, op.requestId)) > 0);
    await rejects(durable.api.prepare({ ...op, requestId: 'overlap' }), ['resource_busy']);
    await durable.api.execute(create('disjoint-progress'));
    await durable.api.execute(op);
    checks.push(
        'unknown PREPARE acknowledgement after actual commit keeps durable scope; overlap blocked/disjoint proceeds; first body needs positive ownership'
    );
    const unknownBegin = await fixture('unknown_begin');
    let beginFault = false,
        beginBodies = 0;
    const beginAckApi = createPreparedMutationPrototype(unknownBegin.client, unknownBegin.db, {
        isolatedParticipants: true,
        hooks: {
            afterCommit: async (view) => {
                if (view.phase === 'begin' && !beginFault) {
                    beginFault = true;
                    throw unknown();
                }
            },
            bodyEntered: async () => {
                beginBodies++;
            },
        },
    });
    await beginAckApi.execute(create('begin-ack'));
    assert.equal(beginBodies, 1);
    assert.equal(await unknownBegin.db.collection('prepared_attempts').countDocuments({}), 1);
    checks.push('unknown BEGIN ack with positive same-local-token confirmation enters once, no new reservation');
    const denied = await fixture('begin_oracle');
    const deniedRequest = create('begin-read-fault');
    let blocked = false,
        deniedBodies = 0;
    const deniedApi = createPreparedMutationPrototype(
        denied.client,
        oracleDb(denied.db, deniedRequest.requestId, () => blocked),
        {
            isolatedParticipants: true,
            hooks: {
                afterCommit: async (view) => {
                    if (view.phase === 'begin') {
                        blocked = true;
                        throw unknown();
                    }
                },
                bodyEntered: async () => {
                    deniedBodies++;
                },
            },
        }
    );
    await rejects(deniedApi.execute(deniedRequest), ['indeterminate']);
    assert.equal(deniedBodies, 0);
    const freshDenied = await connect(denied.db.databaseName),
        freshDeniedApi = createPreparedMutationPrototype(freshDenied.client, freshDenied.db, {
            isolatedParticipants: true,
        });
    assert.equal((await freshDeniedApi.inspect(deniedRequest)).hasActiveAttempt, true);
    await rejects(freshDeniedApi.execute(deniedRequest), ['indeterminate']);
    assert.equal(await denied.db.collection('prepared_attempts').countDocuments({}), 1);
    assert((await ownerCount(denied.db, deniedRequest.requestId)) > 0);
    const fenced = await freshDeniedApi.fence(deniedRequest);
    assert.equal(fenced.state, 'fenced');
    await rejects(freshDeniedApi.execute(deniedRequest), ['fenced']);
    checks.push(
        'unknown BEGIN + unavailable confirmation retains active attempt/claims; new client never resumes, explicit fence terminal'
    );
    const ack = await fixture('domain_ack');
    let ackBodies = 0;
    const ackApi = createPreparedMutationPrototype(ack.client, ack.db, {
        isolatedParticipants: true,
        hooks: {
            bodyEntered: async () => {
                ackBodies++;
            },
            afterCommit: async (view) => {
                if (view.phase === 'domain') throw unknown();
            },
        },
    });
    const ackResult = await ackApi.execute(create('domain-ack'));
    assert.equal(ackResult.replayed, true);
    assert.equal(ackBodies, 1);
    assert.equal((await ackApi.execute(create('domain-ack'))).replayed, true);
    assert.equal(ackBodies, 1);
    checks.push('ack loss AFTER actual domain commit resolves original completed majority receipt without body rerun');
    // Abort before commit is known in this injection; retained quarantine is conservative, not a real unknown network commit.
    const aborted = await fixture('domain_abort');
    const abortedRequest = create('aborted-body');
    let abortBodies = 0;
    const abortApi = createPreparedMutationPrototype(aborted.client, aborted.db, {
        isolatedParticipants: true,
        hooks: {
            bodyEntered: async () => {
                abortBodies++;
            },
            beforeCommit: async (view) => {
                if (view.phase === 'domain') throw Error('injected before-network-commit abort');
            },
        },
    });
    await rejects(abortApi.execute(abortedRequest), ['indeterminate']);
    assert.equal(abortBodies, 1);
    assert.equal(await aborted.db.collection('prepared_requests').countDocuments({}), 0);
    assert.equal(await aborted.db.collection('prepared_outbox').countDocuments({}), 0);
    assert((await ownerCount(aborted.db, abortedRequest.requestId)) > 0);
    await rejects(aborted.api.execute(abortedRequest), ['indeterminate']);
    assert.equal(abortBodies, 1);
    await aborted.api.fence(abortedRequest);
    assert.equal(await ownerCount(aborted.db, abortedRequest.requestId), 0);
    checks.push(
        'known before-commit abort leaves no domain/ledger/outbox effects but retains durable quarantine until positive fence; no body retry'
    );
    const snapshotReady = deferred(),
        releaseSnapshot = deferred();
    let lateBodies = 0;
    const late = await fixture('late_domain', {
        afterDomainSnapshot: async () => {
            snapshotReady.resolve();
            await bounded(releaseSnapshot.promise);
        },
        bodyEntered: async () => {
            lateBodies++;
        },
    });
    const lateRequest = create('late-domain');
    const lateResult = late.api.execute(lateRequest).then(
        (v) => ({ ok: true, v }),
        (e) => ({ ok: false, e })
    );
    await bounded(snapshotReady.promise);
    const lateObserver = await connect(late.db.databaseName),
        lateFence = createPreparedMutationPrototype(lateObserver.client, lateObserver.db, {
            isolatedParticipants: true,
        });
    assert.equal((await lateFence.fence(lateRequest)).state, 'fenced');
    releaseSnapshot.resolve();
    const rejected = await bounded(lateResult);
    assert.equal(rejected.ok, false);
    assert.equal(rejected.e.code, 'fenced');
    assert.equal(lateBodies, 0);
    assert.equal(await late.db.collection('prepared_items').countDocuments({}), 0);
    assert.equal(await late.db.collection('prepared_requests').countDocuments({}), 0);
    assert.equal(await late.db.collection('prepared_outbox').countDocuments({}), 0);
    checks.push('actual late old snapshot loses to generation fence before body; all losing effects absent');
    const commitReady = deferred(),
        releaseCommit = deferred();
    const winner = await fixture('domain_wins', {
        beforeCommit: async (view) => {
            if (view.phase === 'domain') {
                commitReady.resolve();
                await bounded(releaseCommit.promise);
            }
        },
    });
    const winnerRequest = create('domain-winner');
    const winning = winner.api.execute(winnerRequest);
    await bounded(commitReady.promise);
    const other = await connect(winner.db.databaseName),
        otherApi = createPreparedMutationPrototype(other.client, other.db, { isolatedParticipants: true });
    await rejects(otherApi.fence(winnerRequest), ['resource_busy']);
    releaseCommit.resolve();
    await bounded(winning);
    assert.equal((await otherApi.fence(winnerRequest)).state, 'completed');
    assert.equal(await winner.db.collection('prepared_intents').countDocuments({ state: 'fenced' }), 0);
    checks.push(
        'actual domain transaction wins intent write conflict; contending fence aborts, later fence returns completed replay'
    );
    const beforeBegin = deferred(),
        resumeBegin = deferred();
    let noBeginBodies = 0;
    const bf = await fixture('fence_before_begin', {
        afterPrepare: async () => {
            beforeBegin.resolve();
            await bounded(resumeBegin.promise);
        },
        bodyEntered: async () => {
            noBeginBodies++;
        },
    });
    const bfRequest = create('fenced-before-begin');
    const bfRun = bf.api.execute(bfRequest).then(
        (v) => ({ ok: true, v }),
        (e) => ({ ok: false, e })
    );
    await bounded(beforeBegin.promise);
    await bf.api.fence(bfRequest);
    resumeBegin.resolve();
    const bfEnd = await bounded(bfRun);
    assert.equal(bfEnd.ok, false);
    assert.equal(bfEnd.e.code, 'fenced');
    assert.equal(noBeginBodies, 0);
    assert.equal(await bf.db.collection('prepared_attempts').countDocuments({}), 0);
    checks.push('fence winner invalidates a late BEGIN; no reservation/body/effects');
    const fenceAck = await fixture('fence_ack');
    const fenceRequest = create('fence-unknown');
    await fenceAck.api.prepare(fenceRequest);
    const uncertainFence = createPreparedMutationPrototype(fenceAck.client, fenceAck.db, {
        isolatedParticipants: true,
        hooks: {
            afterCommit: async (view) => {
                if (view.phase === 'fence') throw unknown();
            },
        },
    });
    await rejects(uncertainFence.fence(fenceRequest), ['indeterminate']);
    const restartedFence = await connect(fenceAck.db.databaseName);
    assert.equal(
        (
            await createPreparedMutationPrototype(restartedFence.client, restartedFence.db, {
                isolatedParticipants: true,
            }).inspect(fenceRequest)
        ).state,
        'fenced'
    );
    assert.equal(await ownerCount(fenceAck.db, fenceRequest.requestId), 0);
    await rejects(fenceAck.api.execute(fenceRequest), ['fenced']);
    checks.push(
        'fence ack loss AFTER actual commit rediscovered terminal by new client; no local absence/TTL release or body retry'
    );

    // An actual separate process dies after a confirmed durable BEGIN, either
    // before body or while its domain transaction is uncommitted.
    for (const boundary of ['before-body', 'after-body']) {
        const crash = await fixture('crash_' + boundary.replace('-', '_')),
            request = create('process-' + boundary);
        let bodyMessages = 0;
        const child = fork('/fixture/prepared-crash-child.cjs', [], {
            env: {
                ...process.env,
                CRASH_BOUNDARY: boundary,
                CRASH_DATABASE: crash.db.databaseName,
                CRASH_REQUEST: JSON.stringify(request),
            },
            stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        });
        try {
            await bounded(
                new Promise((resolve, reject) => {
                    child.on('message', (message) => {
                        if (message.body) bodyMessages++;
                        if (message.boundary) resolve();
                    });
                    child.once('error', reject);
                    child.once('exit', (code) => {
                        if (code !== null) reject(Error('Crash child exited before boundary'));
                    });
                })
            );
            const exited = new Promise((resolve) => child.once('exit', resolve));
            child.kill('SIGKILL');
            await bounded(exited);
        } finally {
            if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        }
        assert.equal(bodyMessages, boundary === 'before-body' ? 0 : 1);
        const fresh = await connect(crash.db.databaseName),
            api = createPreparedMutationPrototype(fresh.client, fresh.db, { isolatedParticipants: true });
        const state = await api.inspect(request);
        assert.equal(state.state, 'prepared');
        assert.equal(state.hasActiveAttempt, true);
        assert(!Object.hasOwn(state, 'activeAttempt'));
        assert((await ownerCount(crash.db, request.requestId)) > 0);
        assert.equal(
            await crash.db.collection('prepared_attempts').countDocuments({ requestId: request.requestId }),
            1
        );
        await rejects(api.execute(request), ['indeterminate']);
        await bounded(api.execute(create('unrelated-after-' + boundary)));
        assert.equal(await crash.db.collection('prepared_requests').countDocuments({ _id: request.requestId }), 0);
        checks.push(
            'actual SIGKILL ' +
                boundary +
                ' + new-client durable quarantine/no body resume; unrelated transaction commits without numeric counter'
        );
    }
    const latePrepareReady = deferred(),
        releaseLatePrepare = deferred();
    let latePrepareLost = false;
    const latePrepare = await fixture('late_prepare', {
        beforeCommit: async (view) => {
            if (view.phase === 'prepare' && view.requestId === 'late-prepare') {
                latePrepareReady.resolve();
                await bounded(releaseLatePrepare.promise);
            }
        },
        afterCommit: async (view) => {
            if (view.phase === 'prepare' && view.requestId === 'late-prepare' && !latePrepareLost) {
                latePrepareLost = true;
                throw unknown();
            }
        },
    });
    const latePrepareRequest = create('late-prepare'),
        latePreparing = latePrepare.api.prepare(latePrepareRequest).then(
            (v) => ({ ok: true, v }),
            (e) => ({ ok: false, e })
        );
    await bounded(latePrepareReady.promise);
    const lpFresh = await connect(latePrepare.db.databaseName),
        lpApi = createPreparedMutationPrototype(lpFresh.client, lpFresh.db, { isolatedParticipants: true });
    assert.equal((await lpApi.inspect(latePrepareRequest)).state, 'absent');
    await rejects(lpApi.fence(latePrepareRequest), ['indeterminate']);
    await lpApi.execute(create('disjoint-while-prepare-open'));
    releaseLatePrepare.resolve();
    assert.equal((await latePreparing).ok, false);
    assert.equal((await lpApi.inspect(latePrepareRequest)).state, 'prepared');
    assert((await ownerCount(latePrepare.db, latePrepareRequest.requestId)) > 0);
    checks.push(
        'actual late PREPARE commit + injected ack loss; absence authorizes neither fence nor abort, disjoint work proceeds'
    );
    // Final rederivation rejects snapshot drift. These raw writes are deliberate
    // isolated fault controls, not supported mixed-writer integration.
    for (const drift of ['parent', 'tag', 'identity']) {
        const x = await fixture('drift_' + drift),
            room = await x.api.execute(create('drift-room', 'Room', { isContainer: true })),
            target = await x.api.execute(create('drift-target'));
        const tag = await x.api.execute({ op: 'createTag', requestId: 'drift-tag', source, tag: { name: 'Tag' } });
        const request =
            drift === 'parent'
                ? create('drift-op', 'Child', { containerId: room.result.item._id })
                : drift === 'tag'
                  ? {
                        op: 'update',
                        requestId: 'drift-op',
                        source,
                        itemId: target.result.item._id,
                        expectedVersion: target.result.version,
                        changes: { tagIds: [tag.result.tag._id] },
                    }
                  : {
                        op: 'bindIdentity',
                        requestId: 'drift-op',
                        source,
                        itemId: target.result.item._id,
                        expectedVersion: target.result.version,
                        externalIdentity: { namespace: 'synthetic', value: 'requested' },
                    };
        let body = 0;
        const api = createPreparedMutationPrototype(x.client, x.db, {
            isolatedParticipants: true,
            hooks: {
                afterPrepare: async () => {
                    if (drift === 'parent')
                        await x.db
                            .collection('prepared_items')
                            .updateOne({ _id: room.result.item._id }, { $set: { name: 'Parent changed' } });
                    if (drift === 'tag')
                        await x.db
                            .collection('prepared_tags')
                            .updateOne({ _id: tag.result.tag._id }, { $set: { name: 'Tag changed' } });
                    if (drift === 'identity') {
                        const identity = { namespace: 'synthetic', value: 'other' };
                        await x.db
                            .collection('prepared_identities')
                            .insertOne({ _id: identityKey(identity), identity, itemId: target.result.item._id });
                    }
                },
                bodyEntered: async () => {
                    body++;
                },
            },
        });
        await rejects(api.execute(request), ['scope_changed']);
        assert.equal(body, 0);
        assert((await ownerCount(x.db, request.requestId)) > 0);
        assert.equal(await x.db.collection('prepared_requests').countDocuments({ _id: request.requestId }), 0);
        checks.push(
            drift + ' footprint drift rejected before body/effects, original claims retained (raw synthetic fault only)'
        );
    }
    for (const corrupt of ['generation', 'token']) {
        const x = await fixture('stale_' + corrupt),
            request = create('stale-op');
        let body = 0;
        const api = createPreparedMutationPrototype(x.client, x.db, {
            isolatedParticipants: true,
            hooks: {
                afterBegin: async () => {
                    await x.db.collection('prepared_intents').updateOne(
                        { _id: request.requestId },
                        {
                            $set:
                                corrupt === 'generation'
                                    ? { generation: 2 }
                                    : { activeAttempt: 'not-the-reserved-token' },
                        }
                    );
                },
                bodyEntered: async () => {
                    body++;
                },
            },
        });
        await rejects(api.execute(request), ['migration_required', 'fenced']);
        assert.equal(body, 0);
        assert((await ownerCount(x.db, request.requestId)) > 0);
        checks.push('stale ' + corrupt + ' ownership fails closed with no body or owner eviction');
    }
    const begunReady = deferred(),
        releaseBegun = deferred(),
        begunCommitted = deferred(),
        releaseBegunBody = deferred();
    let begunBodies = 0;
    const bw = await fixture('begin_wins', {
        beforeCommit: async (view) => {
            if (view.phase === 'begin') {
                begunReady.resolve();
                await bounded(releaseBegun.promise);
            }
        },
        afterBegin: async () => {
            begunCommitted.resolve();
            await bounded(releaseBegunBody.promise);
        },
        bodyEntered: async () => {
            begunBodies++;
        },
    });
    const bwRequest = create('begin-winner'),
        bwRun = bw.api.execute(bwRequest).then(
            (v) => ({ ok: true, v }),
            (e) => ({ ok: false, e })
        );
    await bounded(begunReady.promise);
    const bwOther = await connect(bw.db.databaseName),
        bwApi = createPreparedMutationPrototype(bwOther.client, bwOther.db, { isolatedParticipants: true });
    await rejects(bwApi.fence(bwRequest), ['resource_busy']);
    releaseBegun.resolve();
    await bounded(begunCommitted.promise);
    assert.equal((await bwApi.inspect(bwRequest)).hasActiveAttempt, true);
    await bwApi.fence(bwRequest);
    releaseBegunBody.resolve();
    assert.equal((await bwRun).ok, false);
    assert.equal(begunBodies, 0);
    assert.equal(await bw.db.collection('prepared_items').countDocuments({}), 0);
    checks.push(
        'BEGIN wins actual write conflict; later explicit fence invalidates its confirmed authorization before body'
    );
    const abortedFence = await fixture('fence_abort'),
        afRequest = create('fence-before-network');
    await abortedFence.api.prepare(afRequest);
    const afApi = createPreparedMutationPrototype(abortedFence.client, abortedFence.db, {
        isolatedParticipants: true,
        hooks: {
            beforeCommit: async (view) => {
                if (view.phase === 'fence') throw Error('injected fence abort before network commit');
            },
        },
    });
    await assert.rejects(afApi.fence(afRequest), /injected fence abort/);
    assert.equal((await abortedFence.api.inspect(afRequest)).state, 'prepared');
    assert((await ownerCount(abortedFence.db, afRequest.requestId)) > 0);
    checks.push(
        'fence transaction abort rolls back generation/terminal state AND claim release; no local absence/timeout release'
    );
    const scoped = await fixture('scoped_oracle'),
        scopedRoom = await scoped.api.execute(create('oracle-room', 'Room', { isContainer: true }));
    const unresolved = {
        op: 'update',
        requestId: 'oracle-unresolved',
        source,
        itemId: scopedRoom.result.item._id,
        expectedVersion: scopedRoom.result.version,
        changes: { name: 'Never commits' },
    };
    const stopApi = createPreparedMutationPrototype(scoped.client, scoped.db, {
        isolatedParticipants: true,
        hooks: {
            beforeCommit: async (view) => {
                if (view.phase === 'domain') throw Error('injected known abort retaining quarantine');
            },
        },
    });
    await rejects(stopApi.execute(unresolved), ['indeterminate']);
    const brokenOracle = createPreparedMutationPrototype(
        scoped.client,
        oracleDb(scoped.db, unresolved.requestId, () => true),
        { isolatedParticipants: true }
    );
    await assert.rejects(
        brokenOracle.prepare({ ...unresolved, requestId: 'oracle-overlap' }),
        /injected scoped outcome read unavailable/
    );
    await brokenOracle.execute(create('oracle-disjoint'));
    assert((await ownerCount(scoped.db, unresolved.requestId)) > 0);
    checks.push(
        'unavailable per-intent outcome read fails overlapping preparation closed while disjoint transaction commits'
    );
    const capacity = await fixture('capacity'),
        capacityRoom = await capacity.api.execute(create('capacity-room', 'Room', { isContainer: true }));
    for (let i = 0; i < 64; i++)
        await capacity.api.prepare(create('reader-' + i, 'Child', { containerId: capacityRoom.result.item._id }));
    await rejects(
        capacity.api.prepare(create('reader-overflow', 'Child', { containerId: capacityRoom.result.item._id })),
        ['resource_busy']
    );
    assert.equal(await capacity.db.collection('prepared_intents').countDocuments({ _id: 'reader-overflow' }), 0);
    const parentClaim = await capacity.db
        .collection('prepared_claims')
        .findOne({ _id: JSON.stringify(['item', capacityRoom.result.item._id]) });
    assert.equal(parentClaim.owners.length, 64);
    checks.push('compatible read owners persist; capacity rejects atomically with no partial intent or eviction');
    const orphan = await fixture('orphan'),
        orphanRequest = create('orphan-key');
    await orphan.api.prepare(orphanRequest);
    const guard = await orphan.db
        .collection('prepared_claims')
        .findOne({ 'owners.requestId': orphanRequest.requestId });
    await orphan.db
        .collection('prepared_claims')
        .updateOne({ _id: guard._id }, { $set: { 'owners.0.requestId': 'missing-owner' } });
    await rejects(orphan.api.prepare(orphanRequest), ['migration_required']);
    assert.equal(
        (await orphan.db.collection('prepared_claims').findOne({ _id: guard._id })).owners[0].requestId,
        'missing-owner'
    );
    checks.push('orphan claim ownership fails closed and remains untouched');
    const legacy = await connect('inventory_prepared_prototype_legacy_gate');
    await legacy.db.collection('agent_requests').insertOne({ _id: 'legacy-pending', status: 'pending' });
    await rejects(
        createPreparedMutationPrototype(legacy.client, legacy.db, { isolatedParticipants: true }).initialize(),
        ['migration_required']
    );
    await rejects(
        createPreparedMutationPrototype(f.client, f.db, { isolatedParticipants: false }).execute(
            create('no-mixed-mode')
        ),
        ['compatibility_required']
    );
    await rejects(
        createPreparedMutationPrototype(f.client, f.client.db('household_forbidden'), {
            isolatedParticipants: true,
        }).initialize(),
        ['compatibility_required']
    );
    const standalone = new MongoClient('mongodb://127.0.0.1:27018/?directConnection=true');
    clients.push(standalone);
    await standalone.connect();
    await rejects(
        createPreparedMutationPrototype(standalone, standalone.db('inventory_prepared_prototype_standalone'), {
            isolatedParticipants: true,
        }).initialize(),
        ['transactions_required']
    );
    checks.push(
        'legacy/nonparticipant/household namespace/standalone capability gates fail closed; no migration or repair'
    );
    const groups = new Map();
    for (const command of commands) {
        const key = command.session + ':' + command.transaction;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(command);
    }
    for (const collections of [
        [
            'prepared_items',
            'prepared_identities',
            'prepared_requests',
            'prepared_intents',
            'prepared_claims',
            'prepared_outbox',
            'prepared_attempts',
            'prepared_evidence',
        ],
        [
            'prepared_tags',
            'prepared_requests',
            'prepared_intents',
            'prepared_claims',
            'prepared_outbox',
            'prepared_evidence',
        ],
    ])
        assert(
            [...groups.values()].some(
                (group) =>
                    collections.every((name) => group.some((c) => c.collection === name)) &&
                    group.some((c) => c.name === 'commitTransaction')
            )
        );
    checks.push(
        'actual collection-specific hashed lsid/txnNumber demonstrates domain/identity/tag/ledger/outbox/terminal release share one transaction'
    );

    const dep = await fixture('dependencies');
    const pendingDependency = create('dependency-prepared');
    await dep.api.prepare(pendingDependency);
    await rejects(
        dep.api.prepare({ ...create('dependency-blocked'), dependsOnRequestIds: [pendingDependency.requestId] }),
        ['dependency_pending']
    );
    assert.equal(await dep.db.collection('prepared_intents').countDocuments({ _id: 'dependency-blocked' }), 0);
    await dep.api.execute(create('dependency-done'));
    await dep.api.execute({ ...create('dependency-ready'), dependsOnRequestIds: ['dependency-done'] });
    await dep.api.execute(create('dependency-unrelated'));
    checks.push(
        'incomplete declared dependency blocks only dependent without reservation; completed atomic dependency permits'
    );
    const schema = await fixture('unknown_schema');
    await schema.db
        .collection('prepared_capability')
        .updateOne({ _id: 'protocol' }, { $set: { unreviewedWriter: true } });
    await rejects(schema.api.prepare(create('unknown-schema-op')), ['compatibility_required']);
    assert.equal(await schema.db.collection('prepared_intents').countDocuments({}), 0);
    checks.push('unreviewed capability fields fail closed before reservation; no schema normalization or repair');
    checks.push(...(await require('/fixture/prepared-history-checks.cjs').run()));
    const topology = await f.db.admin().command({ isMaster: 1 }),
        build = await f.db.admin().command({ buildInfo: 1 });
    console.log(
        JSON.stringify({
            passed: true,
            checks,
            topology: {
                version: build.version,
                setName: topology.setName,
                maxWireVersion: topology.maxWireVersion,
                members: 1,
                network: 'none; shared isolated namespace; zero published ports',
            },
            driver: require('/deps/mongodb/package.json').version,
            transactionCommands: commands,
            faultLimits: [
                'ack losses injected AFTER actual successful commit',
                'before-network commit abort injection is not real network unknown/failover',
                'late domain/fence schedules use actual concurrent Mongo transactions',
                'actual separate Node process SIGKILL and raw synthetic drift/capacity controls are tested; real replica failover remains untested',
            ],
        })
    );
})()
    .catch((e) => {
        console.error(JSON.stringify({ failed: true, name: e.name, code: e.code, message: e.message, stack: e.stack }));
        process.exitCode = 1;
    })
    .finally(async () => {
        for (const c of clients) await c.close();
    });
