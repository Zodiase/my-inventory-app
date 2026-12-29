/** Actual Mongo negative controls: only disposable compiled variants differ. */
const assert = require('node:assert/strict');
const { MongoClient } = require('/deps/mongodb');
const normal = require('/fixture/preparedMutationPrototype').createPreparedMutationPrototype;
const nonAtomic = require('/fixture/preparedMutationNonAtomic').createPreparedMutationPrototype;
const noEarlyCas = require('/fixture/preparedMutationNoEarlyCas').createPreparedMutationPrototype;
const clients = [];
const source = { system: 'synthetic', reference: 'v2-negative-control' };
const create = (id) => ({
    op: 'create',
    requestId: id,
    source,
    item: { name: 'Negative control', isContainer: false },
});
const deferred = () => {
    let resolve;
    const promise = new Promise((r) => (resolve = r));
    return { promise, resolve };
};
const bounded = async (promise) => {
    let timer;
    try {
        return await Promise.race([
            promise,
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(Error('Control phase timeout')), 12000);
            }),
        ]);
    } finally {
        clearTimeout(timer);
    }
};
const fixture = async (name, factory, hooks) => {
    const client = new MongoClient('mongodb://127.0.0.1:27017/?replicaSet=bd1fp&directConnection=true');
    clients.push(client);
    await client.connect();
    const db = client.db(
        'inventory_prepared_prototype_neg_' +
            require('node:crypto').createHash('sha256').update(name).digest('hex').slice(0, 12)
    );
    const api = factory(client, db, { isolatedParticipants: true, hooks });
    await api.initialize();
    return { client, db, api };
};
const owners = async (db, id) =>
    (await db.collection('prepared_claims').find({ 'owners.requestId': id }).toArray()).reduce(
        (n, g) => n + g.owners.filter((o) => o.requestId === id).length,
        0
    );
(async () => {
    const controls = [];
    for (const [mode, factory] of [
        ['baseline', normal],
        ['release-outside-transaction', nonAtomic],
    ]) {
        const f = await fixture('atomic_' + mode.replaceAll('-', '_'), factory, {
            beforeCommit: async (v) => {
                if (v.phase === 'domain') throw Error('injected abort after release before commit');
            },
        });
        const normalApi = normal(f.client, f.db, { isolatedParticipants: true });
        const seed = await normalApi.execute(create('seed-target'));
        const request = {
            op: 'update',
            requestId: 'atomic-release',
            source,
            itemId: seed.result.item._id,
            expectedVersion: seed.result.version,
            changes: { name: 'Must not commit' },
        };
        await assert.rejects(f.api.execute(request), (e) => e.code === 'indeterminate');
        const count = await owners(f.db, request.requestId);
        assert.equal(await f.db.collection('prepared_requests').countDocuments({ _id: request.requestId }), 0);
        assert.equal(
            (await f.db.collection('prepared_items').findOne({ _id: request.itemId })).name,
            seed.result.item.name
        );
        if (mode === 'baseline') assert(count > 0);
        else assert.equal(count, 0);
        let overlapAdmitted = false;
        try {
            await normalApi.prepare({ ...request, requestId: 'overlap-after-abort' });
            overlapAdmitted = true;
        } catch (error) {
            assert.equal(error.code, 'resource_busy');
        }
        assert.equal(overlapAdmitted, mode !== 'baseline');
        controls.push({
            mode,
            normalInvariant: 'aborted domain retains durable resource owners',
            ownerCount: count,
            normalInvariantPass: count > 0,
            abortedRequestLedgerRows: 0,
            targetNameUnchanged: true,
            overlapAdmitted,
            meaning:
                mode === 'baseline' ? 'GREEN baseline' : 'RED compiled fault leaked claim release despite domain abort',
        });
    }
    for (const [mode, factory] of [
        ['baseline', normal],
        ['skip-early-cas', noEarlyCas],
    ]) {
        const ready = deferred(),
            resume = deferred();
        let body = 0;
        const request = create('late-fence');
        const f = await fixture('cas_' + mode.replaceAll('-', '_'), factory, {
            afterDomainSnapshot: async () => {
                ready.resolve();
                await bounded(resume.promise);
            },
            bodyEntered: async () => {
                body++;
            },
        });
        const result = f.api.execute(request).then(
            (v) => ({ ok: true, v }),
            (e) => ({ ok: false, e })
        );
        await bounded(ready.promise);
        const other = normal(f.client, f.db, { isolatedParticipants: true });
        assert.equal((await other.fence(request)).state, 'fenced');
        resume.resolve();
        assert.equal((await bounded(result)).ok, false);
        const itemRows = await f.db.collection('prepared_items').countDocuments({}),
            ledgerRows = await f.db.collection('prepared_requests').countDocuments({});
        assert.equal(itemRows, 0);
        assert.equal(ledgerRows, 0);
        if (mode === 'baseline') assert.equal(body, 0);
        else assert.equal(body, 1);
        controls.push({
            mode,
            normalInvariant: 'losing old snapshot does not enter body after a positive fence',
            bodyCalls: body,
            normalInvariantPass: body === 0,
            committedDomainRows: itemRows,
            committedLedgerRows: ledgerRows,
            meaning:
                mode === 'baseline'
                    ? 'GREEN baseline'
                    : 'RED body authorization only; final intent CAS/transaction conflict STILL prevented every committed effect. No false both-commits claim.',
        });
    }
    console.log(
        JSON.stringify({
            passed: true,
            controls,
            variantProvenance:
                'Only disposable compiled JS copies changed: release session removed; early modifying CAS removed plus matching revision bookkeeping adjustment. Source TS unchanged.',
            limits: [
                'No real network/replica failover',
                'Early-CAS removal does NOT defeat all atomic safety because final intent CAS and Mongo conflict remain; observed RED is unauthorized body entry, not committed data loss',
            ],
        })
    );
})()
    .catch((e) => {
        console.error(JSON.stringify({ failed: true, message: e.message, stack: e.stack }));
        process.exitCode = 1;
    })
    .finally(async () => {
        for (const c of clients) await c.close();
    });
