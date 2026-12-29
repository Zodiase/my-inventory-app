/** Synthetic-only immutable audit-history delta against real Mongo transactions. */
const assert = require('node:assert/strict');
const { MongoClient } = require('/deps/mongodb');
const { createPreparedMutationPrototype } = require('/fixture/preparedMutationPrototype');
const { fork } = require('node:child_process');
const uri = 'mongodb://127.0.0.1:27017/?replicaSet=bd1fp&directConnection=true';
const source = { system: 'synthetic', reference: 'immutable-history' };
const request = (id) => ({
    op: 'create',
    requestId: id,
    source,
    item: { name: 'History fixture', isContainer: false },
});
exports.run = async () => {
    const client = new MongoClient(uri);
    await client.connect();
    const checks = [];
    let n = 0;
    const fresh = async (hooks) => {
        const db = client.db('inventory_prepared_prototype_audit_' + ++n);
        const api = createPreparedMutationPrototype(client, db, { isolatedParticipants: true, hooks });
        await api.initialize();
        return { db, api };
    };
    const rows = (db, id) => db.collection('prepared_evidence').find({ requestId: id }).sort({ _id: 1 }).toArray();
    const retain = async (db, prior) => {
        for (const row of prior)
            assert.deepEqual(await db.collection('prepared_evidence').findOne({ _id: row._id }), row);
    };
    try {
        const a = await fresh();
        const r = request('history-normal');
        await a.api.execute(r);
        const before = await rows(a.db, r.requestId);
        for (const kind of ['prepared', 'begin_reserved', 'completed', 'phase_reserved'])
            assert(before.some((e) => e.kind === kind));
        const intent = await a.db.collection('prepared_intents').findOne({ _id: r.requestId });
        for (const e of before) {
            assert.equal(e.evidenceSchema, 1);
            assert.equal(e.fingerprint, intent.fingerprint);
            assert.equal(e.scopeDigest, intent.scopeDigest);
            assert(!JSON.stringify(e).includes(intent.activeAttempt));
        }
        const restarted = createPreparedMutationPrototype(client, a.db, { isolatedParticipants: true });
        await restarted.initialize();
        assert.equal((await restarted.execute(r)).replayed, true);
        await retain(a.db, before);
        const after = await rows(a.db, r.requestId);
        await restarted.execute(r);
        await retain(a.db, after);
        checks.push(
            'normal completion and repeated restart replay retain byte-identical immutable reservations and terminal rows; authorization token absent'
        );
        let ack = true;
        const b = await fresh({
            afterCommit: async (v) => {
                if (v.phase === 'domain' && ack) {
                    ack = false;
                    throw Error('synthetic post-success ACK loss');
                }
            },
        });
        const rb = request('history-ack');
        await b.api.execute(rb);
        const ackRows = await rows(b.db, rb.requestId),
            unknown = ackRows.find((e) => e.kind === 'outcome_unknown');
        assert(unknown);
        assert(ackRows.some((e) => e.kind === 'resolution_observed' && e.correlation === unknown.correlation));
        await b.api.execute(rb);
        await retain(b.db, ackRows);
        checks.push(
            'observed domain ACK uncertainty survives immediate majority resolution and later replay, correlated by immutable phase identity'
        );
        let unavailable = true;
        const c = await fresh({
            afterCommit: async (v) => {
                if (v.phase === 'begin' && unavailable) throw Error('post-success ACK');
            },
            beforeEvidenceAppend: async (kind) => {
                if (kind === 'outcome_unknown' && unavailable) throw Error('audit storage unavailable');
            },
        });
        const rc = request('history-persistence-gap');
        await assert.rejects(
            c.api.execute(rc),
            (e) => e.code === 'indeterminate' && e.evidence.auditPersistence === 'failed'
        );
        const prior = await rows(c.db, rc.requestId);
        assert(prior.some((e) => e.kind === 'begin_reserved'));
        assert(prior.some((e) => e.kind === 'phase_reserved'));
        assert(!prior.some((e) => e.kind === 'outcome_unknown'));
        assert.equal(await c.db.collection('prepared_requests').countDocuments({}), 0);
        unavailable = false;
        await assert.rejects(c.api.execute(rc), (e) => e.code === 'indeterminate');
        await c.api.fence(rc);
        await retain(c.db, prior);
        assert((await rows(c.db, rc.requestId)).some((e) => e.kind === 'fenced'));
        assert.equal(await c.db.collection('prepared_items').countDocuments({}), 0);
        checks.push(
            'audit append outage reports explicit persistence failure, preserves pre-ambiguity reservation/ownership, no body retry; later positive fence retains prior immutable evidence'
        );
        let blockTerminal = true;
        const d = await fresh({
            beforeEvidenceAppend: async (kind) => {
                if (kind === 'completed' && blockTerminal) throw Error('terminal audit append rejected');
            },
        });
        const rd = request('history-atomic');
        await assert.rejects(d.api.execute(rd));
        assert.equal(await d.db.collection('prepared_items').countDocuments({}), 0);
        assert.equal(await d.db.collection('prepared_requests').countDocuments({}), 0);
        assert.equal(await d.db.collection('prepared_outbox').countDocuments({}), 0);
        assert(await d.db.collection('prepared_claims').countDocuments({ 'owners.requestId': rd.requestId }));
        blockTerminal = false;
        await assert.rejects(d.api.execute(rd), (e) => e.code === 'indeterminate');
        await d.api.fence(rd);
        checks.push(
            'terminal history append failure aborts domain/ledger/outbox/release atomically; durable authorization prevents repeated body'
        );
        const e = await fresh();
        const re = request('history-conflicting-identity');
        await e.api.prepare(re);
        const key = JSON.stringify([re.requestId, 1, 'resolution_observed', 'ownership-confirmed']);
        await e.db
            .collection('prepared_evidence')
            .updateOne({ _id: key }, { $set: { observation: 'deliberate synthetic corruption' } });
        const corrupted = await e.db.collection('prepared_evidence').findOne({ _id: key });
        await assert.rejects(
            e.api.prepare(re),
            (x) => x.code === 'indeterminate' && x.evidence.auditPersistence === 'failed'
        );
        assert.deepEqual(await e.db.collection('prepared_evidence').findOne({ _id: key }), corrupted);
        checks.push(
            'same event ID with changed content fails closed without overwrite; duplicate exact event remains idempotent'
        );
        const old = client.db('inventory_prepared_prototype_audit_legacy');
        await old
            .collection('prepared_capability')
            .insertOne({ _id: 'protocol', protocolVersion: 2, isolatedParticipants: true });
        await assert.rejects(
            createPreparedMutationPrototype(client, old, { isolatedParticipants: true }).initialize(),
            (e) => e.code === 'compatibility_required'
        );
        assert.equal(await old.collection('prepared_evidence').countDocuments({}), 0);
        checks.push(
            'f058 capability lacking evidence schema is rejected without legacy backfill or fabricated history'
        );
        for (const crashBoundary of ['before-body', 'after-body']) {
            const z = await fresh();
            const rz = request('history-real-crash-' + crashBoundary);
            if (crashBoundary === 'after-body')
                await z.db.admin().command({ setParameter: 1, transactionLifetimeLimitSeconds: 3 });
            let child;
            await new Promise((resolve, reject) => {
                child = fork('/fixture/prepared-crash-child.cjs', [], {
                    env: {
                        ...process.env,
                        CRASH_BOUNDARY: crashBoundary,
                        CRASH_DATABASE: z.db.databaseName,
                        CRASH_REQUEST: JSON.stringify(rz),
                    },
                    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
                });
                const timer = setTimeout(() => {
                    child.kill('SIGKILL');
                    reject(Error('crash child boundary timeout'));
                }, 10000);
                child.on('message', (m) => {
                    if (m.boundary) {
                        clearTimeout(timer);
                        child.once('exit', resolve);
                        child.kill('SIGKILL');
                    }
                });
                child.on('error', reject);
            });
            const crashRows = await rows(z.db, rz.requestId);
            assert(crashRows.some((e) => e.kind === 'begin_reserved'));
            assert(!crashRows.some((e) => e.kind === 'outcome_unknown'));
            const zr = createPreparedMutationPrototype(client, z.db, { isolatedParticipants: true });
            await assert.rejects(zr.execute(rz), (e) => e.code === 'indeterminate');
            const deadline = Date.now() + 20000;
            while (true) {
                try {
                    await zr.fence(rz);
                    break;
                } catch (error) {
                    if (error.code !== 'resource_busy' || Date.now() >= deadline) throw error;
                    await retain(z.db, crashRows);
                    assert(
                        await z.db.collection('prepared_claims').countDocuments({ 'owners.requestId': rz.requestId })
                    );
                    await new Promise((resolve) => setTimeout(resolve, 250));
                }
            }
            if (crashBoundary === 'after-body')
                await z.db.admin().command({ setParameter: 1, transactionLifetimeLimitSeconds: 60 });
            await retain(z.db, crashRows);
            assert((await rows(z.db, rz.requestId)).some((e) => e.kind === 'fenced'));
            assert.equal(await z.db.collection('prepared_items').countDocuments({}), 0);
            checks.push(
                'real SIGKILL ' +
                    crashBoundary +
                    ' (after-body uses owned fixture transaction expiry=3s) preserves prior durable attempt history; restart cannot invent observed ACK loss or resume; later fence appends terminal proof'
            );
        }
        let beginAck = true;
        const ba = await fresh({
            afterCommit: async (v) => {
                if (v.phase === 'begin' && beginAck) {
                    beginAck = false;
                    throw Error('post-success BEGIN ACK');
                }
            },
        });
        const bar = request('history-begin-ack');
        await ba.api.execute(bar);
        const baRows = await rows(ba.db, bar.requestId),
            bau = baRows.find((e) => e.kind === 'outcome_unknown' && e.phase === 'begin');
        assert(bau);
        assert(
            baRows.some(
                (e) => e.kind === 'resolution_observed' && e.phase === 'begin' && e.correlation === bau.correlation
            )
        );
        checks.push('immediately resolved BEGIN ACK uncertainty retained independently from mutable completed attempt');
        let fenceAck = true;
        const fa = await fresh({
            afterCommit: async (v) => {
                if (v.phase === 'fence' && fenceAck) {
                    fenceAck = false;
                    throw Error('post-success fence ACK');
                }
            },
        });
        const far = request('history-fence-ack');
        await fa.api.prepare(far);
        await assert.rejects(fa.api.fence(far), (e) => e.code === 'indeterminate');
        const faprior = await rows(fa.db, far.requestId);
        assert(faprior.some((e) => e.kind === 'outcome_unknown' && e.phase === 'fence'));
        await fa.api.fence(far);
        await fa.api.fence(far);
        await retain(fa.db, faprior);
        checks.push(
            'fence ACK uncertainty and terminal proof survive repeated positive fence resolution without overwrites'
        );
        let blockReservation = false;
        const nr = await fresh({
            beforeEvidenceAppend: async (kind) => {
                if (kind === 'phase_reserved' && blockReservation) throw Error('reservation persistence failure');
            },
        });
        const nrr = request('history-reserve-gap');
        await nr.api.prepare(nrr);
        blockReservation = true;
        await assert.rejects(
            nr.api.execute(nrr),
            (e) => e.code === 'indeterminate' && e.evidence.auditPersistence === 'failed'
        );
        assert.equal(await nr.db.collection('prepared_items').countDocuments({}), 0);
        assert.equal(await nr.db.collection('prepared_attempts').countDocuments({}), 0);
        checks.push(
            'pre-BEGIN evidence reservation outage reports persistence failure and cannot enter or reserve a body'
        );
        let blockedOracle = false,
            bodyCalls = 0;
        const uf = await fresh();
        const blockedDb = new Proxy(uf.db, {
            get(db, key) {
                if (key === 'collection')
                    return (name) => {
                        const col = db.collection(name);
                        return new Proxy(col, {
                            get(c, k) {
                                if (k === 'findOne')
                                    return async (filter, opts) => {
                                        if (name === 'prepared_intents' && blockedOracle && opts?.session === undefined)
                                            throw Error('scoped read unavailable');
                                        return c.findOne(filter, opts);
                                    };
                                const value = Reflect.get(c, k);
                                return typeof value === 'function' ? value.bind(c) : value;
                            },
                        });
                    };
                const value = Reflect.get(db, key);
                return typeof value === 'function' ? value.bind(db) : value;
            },
        });
        const uapi = createPreparedMutationPrototype(client, blockedDb, {
            isolatedParticipants: true,
            hooks: {
                afterCommit: async (v) => {
                    if (v.phase === 'begin') {
                        blockedOracle = true;
                        throw Error('post-success ACK');
                    }
                },
                bodyEntered: async () => {
                    bodyCalls++;
                },
            },
        });
        const ur = request('history-unknown-later-fence');
        await assert.rejects(
            uapi.execute(ur),
            (e) => e.code === 'indeterminate' && e.evidence.auditPersistence === 'confirmed'
        );
        const uprior = await rows(uf.db, ur.requestId);
        assert(uprior.some((e) => e.kind === 'outcome_unknown'));
        assert(await uf.db.collection('prepared_claims').countDocuments({ 'owners.requestId': ur.requestId }));
        blockedOracle = false;
        await uf.api.fence(ur);
        await retain(uf.db, uprior);
        assert((await rows(uf.db, ur.requestId)).some((e) => e.kind === 'fenced'));
        assert.equal(bodyCalls, 0);
        checks.push(
            'durably observed unresolved BEGIN uncertainty survives later explicit fence; held claims release only with atomic terminal proof and body stays unentered'
        );
        const bad = await fresh();
        const badReq = request('history-missing-proof');
        await bad.api.execute(badReq);
        await bad.db
            .collection('prepared_evidence')
            .deleteOne({ _id: JSON.stringify([badReq.requestId, 1, 'completed', 'completed']) });
        await assert.rejects(bad.api.execute(badReq), (e) => e.code === 'migration_required');
        checks.push('missing atomic terminal evidence fails closed rather than reconstructing or rewriting history');
        return checks;
    } finally {
        await client.close();
    }
};
