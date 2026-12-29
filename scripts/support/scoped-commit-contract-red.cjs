/** Deliberately RED characterization of c3c8204, explicit disposable harness only. */
const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { MongoClient } = require('/deps/mongodb');
const { createScopedTransactionPrototype } = require('/fixture/scopedTransactionPrototype');
const uri = 'mongodb://127.0.0.1:27017/?replicaSet=bd1fp&directConnection=true';
const source = { system: 'synthetic', reference: 'unknown-commit-contract-red' };
const make = (id) => ({
    op: 'create',
    requestId: id,
    source,
    item: { name: 'Contract RED synthetic', isContainer: false },
});
const evidence = async (db, id) =>
    (await db.collection('scoped_intents').findOne({ _id: id }, { readConcern: { level: 'majority' } })) ??
    (await db.collection('scoped_requests').findOne({ _id: id }, { readConcern: { level: 'majority' } }));
const clients = [],
    results = [];
const connect = async (name) => {
    const client = new MongoClient(uri);
    clients.push(client);
    await client.connect();
    return { client, db: client.db('inventory_scoped_prototype_contract_' + name) };
};
const characterize = async (name, run) => {
    try {
        await run();
        results.push({ name, outcome: 'unexpected-pass' });
    } catch (e) {
        results.push({
            name,
            outcome: e.code === 'ERR_ASSERTION' ? 'RED' : 'infrastructure-error',
            message: e.message,
        });
    }
};
(async () => {
    await characterize('durable original key and footprint exists before mutation body', async () => {
        const { client, db } = await connect('prepare'),
            observer = await connect('prepare');
        const request = make('red-before-body');
        const adapter = createScopedTransactionPrototype(client, db, {
            isolatedParticipants: true,
            hooks: {
                afterGuards: async () => {
                    const durable = await evidence(observer.db, request.requestId);
                    assert(
                        durable?.scope && (durable.admissionFingerprint || durable.fingerprint),
                        'Missing durable original-key footprint before body; transaction-local ledger is invisible'
                    );
                },
            },
        });
        await adapter.initialize();
        await adapter.execute(request);
    });
    await characterize('fresh process crash and new client retain original durable evidence', async () => {
        const { client, db } = await connect('restart'),
            request = make('red-process-crash');
        await createScopedTransactionPrototype(client, db, { isolatedParticipants: true }).initialize();
        const child = fork('/fixture/contract-child.cjs', [], {
            env: { ...process.env, CONTRACT_DATABASE: db.databaseName, CONTRACT_REQUEST: JSON.stringify(request) },
            stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        });
        let timer;
        try {
            await new Promise((resolve, reject) => {
                timer = setTimeout(() => reject(Error('Child did not reach before-commit boundary')), 12000);
                child.once('message', resolve);
                child.once('error', reject);
                child.once('exit', (code) => {
                    if (code !== null) reject(Error('Child exited before crash boundary'));
                });
            });
            const exited = new Promise((resolve) => child.once('exit', resolve));
            child.kill('SIGKILL');
            await exited;
        } finally {
            clearTimeout(timer);
            if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        }
        const observer = await connect('restart'),
            durable = await evidence(observer.db, request.requestId);
        assert(
            durable?.scope && (durable.admissionFingerprint || durable.fingerprint),
            'Original key and claims disappeared after process kill before commit; Mongo transaction-local data is not durable quarantine'
        );
    });
    await characterize(
        'injected commit and majority-resolution failures retain durable original footprint',
        async () => {
            const { client, db } = await connect('oracle'),
                request = make('red-commit-read-fault');
            // This injects a commit exception BEFORE any network commit, plus a read failure.
            // It is NOT evidence of a real Mongo unknown commit, late commit or network fault.
            const wrappedClient = new Proxy(client, {
                get(target, key) {
                    if (key === 'startSession')
                        return () => {
                            const session = target.startSession();
                            return new Proxy(session, {
                                get(s, k) {
                                    if (k === 'commitTransaction')
                                        return async () => {
                                            throw {
                                                hasErrorLabel: (name) => name === 'UnknownTransactionCommitResult',
                                            };
                                        };
                                    const value = Reflect.get(s, k);
                                    return typeof value === 'function' ? value.bind(s) : value;
                                },
                            });
                        };
                    const value = Reflect.get(target, key);
                    return typeof value === 'function' ? value.bind(target) : value;
                },
            });
            const wrappedDb = new Proxy(db, {
                get(target, key) {
                    if (key === 'collection')
                        return (name) => {
                            const collection = target.collection(name);
                            return new Proxy(collection, {
                                get(c, k) {
                                    if (k === 'findOne')
                                        return async (filter, options) => {
                                            if (
                                                name === 'scoped_requests' &&
                                                options?.readConcern?.level === 'majority'
                                            )
                                                throw Error('injected majority resolution unavailable');
                                            return c.findOne(filter, options);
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
            const adapter = createScopedTransactionPrototype(wrappedClient, wrappedDb, { isolatedParticipants: true });
            await adapter.initialize();
            await assert.rejects(
                adapter.execute(request),
                (e) => e.code === 'indeterminate' && e.evidence?.requestId === request.requestId
            );
            const observer = await connect('oracle'),
                durable = await evidence(observer.db, request.requestId);
            assert(
                durable?.scope && (durable.admissionFingerprint || durable.fingerprint),
                'Only caller-memory error evidence survives injected commit/read uncertainty; durable footprint missing after new client'
            );
        }
    );
    const allExpectedRed = results.length === 3 && results.every((x) => x.outcome === 'RED');
    console.log(
        JSON.stringify({
            baseline: 'c3c82042822ffa03eb2634d5a7437842c2108d6e',
            protocolImplemented: false,
            allExpectedRed,
            results,
            faultLimits: [
                'Actual Mongo transaction visibility and actual separate Node process SIGKILL tested',
                'Commit/read failures are explicit injected BEFORE-network-commit/read exceptions, not real unknown Mongo commit, late commit or failover',
                'No v2 PREPARE/fencing/recovery implementation exists; proposed race matrix remains unexecuted acceptance contract',
            ],
        })
    );
    process.exitCode = allExpectedRed ? 1 : 2;
})()
    .catch((e) => {
        console.error(JSON.stringify({ infrastructureError: true, message: e.message }));
        process.exitCode = 2;
    })
    .finally(async () => {
        for (const c of clients) await c.close();
    });
