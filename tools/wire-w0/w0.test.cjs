'use strict';
const test = require('node:test'),
    assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('node:module');
const bson = require('/Volumes/Expansion/workspace/my-inventory-app/meteor-app/node_modules/bson');
const { createW0Preparation } = require('./runner.cjs');
const { createBridge } = require('./bridge.cjs');
const { runBaseline } = require('./scenario.cjs');
const { createAudit } = require('./audit.cjs');
const { PINS, ENDPOINTS, configFor, BOUNDS, namespaceValid, NAMESPACE_PREFIX, preflight } = require('./config.cjs');
const { ROWS } = require('./witness.cjs');
const OWNER = '12345678-1234-4123-8123-123456789abc',
    CANARY = 'SECRET-W0-CANARY';
const id = (n) => n.toString(16).padStart(64, '0');
const int = (n) => {
    const b = Buffer.alloc(4);
    b.writeInt32LE(n);
    return b;
};
const msg = (doc, n, to = 0, flags = 0) => {
    const p = Buffer.concat([int(flags), Buffer.from([0]), bson.serialize(doc)]);
    return Buffer.concat([int(p.length + 16), int(n), int(to), int(2013), p]);
};
class Socket extends EventEmitter {
    constructor() {
        super();
        this.writableLength = 0;
        this.writes = [];
        this.paused = false;
        this.block = false;
        this.destroyed = false;
    }
    write(bytes) {
        this.writes.push(Buffer.from(bytes));
        if (this.block) {
            this.writableLength += bytes.length;
            return false;
        }
        return true;
    }
    pause() {
        this.paused = true;
    }
    resume() {
        this.paused = false;
    }
    destroy() {
        if (!this.destroyed) {
            this.destroyed = true;
            this.emit('close');
        }
    }
    drain() {
        this.block = false;
        this.writableLength = 0;
        this.emit('drain');
    }
}
function fake(options = {}) {
    const calls = [],
        resources = new Map(),
        paths = [],
        clients = [],
        config = configFor(OWNER);
    let seq = 0,
        now = 0,
        accept,
        lastPair,
        body = 0,
        stored,
        firstHash = id(90);
    const validPreflight = {
        namespace: config.namespace,
        freshOwner: true,
        bridge: ENDPOINTS.bridge,
        mongo: ENDPOINTS.mongo,
        publishedPorts: [],
        network: 'none',
        pins: PINS,
        driverVersion: '4.17.2',
        bsonVersion: '4.7.2',
        mongoVersion: '4.4.29',
        memoryAvailable: BOUNDS.minMemory,
        diskAvailable: BOUNDS.minDisk,
        runtimeEnabled: false,
        nativeAdapters: false,
        artifactState: 'mock-only-not-built',
    };
    const record = (name, data) => {
        calls.push({ name, data });
        if (options.fail === name) throw Error(CANARY);
    };
    const connectWire = () => {
        const client = new Socket();
        accept(client);
        const server = lastPair;
        client.emit('data', msg({ hello: 1, compression: [] }, 1));
        server.emit('data', msg({ ok: 1, compression: [] }, 2, 1));
        return { client, server };
    };
    const ports = {
        kind: 'in-memory-only',
        bson,
        clock: {
            now: () => now,
            bound: async (fn, ms) => {
                record('deadline', ms);
                const value = await fn();
                if (options.advanceClock) now += BOUNDS.stageMs + 1;
                return value;
            },
        },
        net: {
            listen: (endpoint, onClient) => {
                record('listen', endpoint);
                assert.deepEqual(endpoint, ENDPOINTS.bridge);
                accept = onClient;
                return {
                    ready: async () => {},
                    binding: () => (options.wrongBinding ? { host: '0.0.0.0', port: 28017 } : ENDPOINTS.bridge),
                    close: () => record('listenerClose'),
                };
            },
            connect: (endpoint) => {
                record('netConnect', endpoint);
                assert.deepEqual(endpoint, ENDPOINTS.mongo);
                lastPair = new Socket();
                return lastPair;
            },
        },
        docker: {
            ownerExists: async () => options.ownerExists ?? false,
            createContainer: async (plan) => {
                record('createContainer', plan);
                const k = id(++seq);
                resources.set(k, {
                    ...plan,
                    id: k,
                    kind: 'container',
                    running: false,
                    mounts: [
                        ...plan.volumes.map((v) => ({
                            kind: 'volume',
                            id: v.id,
                            target: v.target,
                            owner: OWNER,
                            readOnly: false,
                        })),
                        ...(plan.artifactMount
                            ? [{ kind: 'artifact', target: '/fixture', state: 'mock-only-not-built', readOnly: true }]
                            : []),
                    ],
                });
                if (options.ambiguousCreate) throw Error(CANARY);
                return k;
            },
            createVolume: async (plan) => {
                record('createVolume', plan);
                const k = plan.name;
                resources.set(k, { ...plan, id: k, kind: 'volume', mountpointExposed: false });
                return k;
            },
            inspect: async (kind, k) => {
                record('inspect', { kind, id: k });
                const r = resources.get(k);
                if (!r) throw Error(CANARY);
                if (options.foreignOnInspect) return { ...r, owner: 'foreign' };
                if (options.driftCleanup && r.running) return { ...r, owner: 'foreign' };
                if (options.extraPort && r.role === 'mongo') return { ...r, publishedPorts: [3000] };
                return r;
            },
            start: async (k) => {
                record('start', k);
                resources.get(k).running = true;
            },
            stop: async (k) => {
                record('stop', k);
                resources.get(k).running = false;
            },
            removeContainer: async (k) => {
                record('removeContainer', k);
                resources.delete(k);
            },
            removeVolume: async (k) => {
                record('removeVolume', k);
                resources.delete(k);
            },
            existence: async (kind, k) =>
                options.unknownExistence ? 'unknown' : resources.has(k) ? 'present' : 'absent',
        },
        process: {
            preflight: async () => {
                record('preflight');
                return { ...validPreflight, ...options.preflight };
            },
            persistOwnership: async (receipt) => {
                record('persistOwnership', receipt);
                assert(!JSON.stringify(receipt).includes(CANARY));
            },
            initializeOwnedReplica: async (value) => {
                record('initialize', value);
                assert.equal(value.host, '127.0.0.1:27017');
            },
            insideOwnedRunner: async (k, directive, onRecord) => {
                record('insideRunner', k);
                assert.equal(directive.action, 'W0_BASELINE');
                const insideAudit = createAudit();
                const result = await runBaseline(config, ports, insideAudit);
                for (const row of insideAudit.snapshot().records) {
                    const { kind, ...value } = row;
                    onRecord(kind, value);
                }
                return options.childSecret
                    ? { ...result, secret: CANARY }
                    : options.childDigest
                      ? { ...result, witness: { ...result.witness, receiptDigest: CANARY } }
                      : result;
            },
            measureOwnedDisk: async () => (options.diskExceeded ? BOUNDS.maxDisk + 1 : 0),
            routeEvidence: () => (options.bypass ? [...paths, { role: 'F', host: '127.0.0.1', port: 27017 }] : paths),
        },
        workload: {
            bodyCount: () => body,
            executeOnce: async (client, namespace, request) => {
                record('execute', namespace);
                if (!options.noCommitTelemetry) {
                    client.mockWire.client.emit(
                        'data',
                        msg(
                            {
                                commitTransaction: 1,
                                lsid: { id: new bson.Binary(Buffer.alloc(16, 9), 4) },
                                txnNumber: bson.Long.fromString('9007199254740993'),
                                autocommit: false,
                            },
                            4
                        )
                    );
                    client.mockWire.server.emit('data', msg({ ok: 1 }, 5, 4));
                }
                body++;
                const itemId = 'agent-' + id(100),
                    fp = id(101),
                    response = { ok: true, result: { item: { _id: itemId, name: 'W0 synthetic fixture' } } };
                stored = { requestId: request.requestId, fingerprint: fp, itemId, response };
                return stored;
            },
            replay: async () => {
                record('replay');
                return { ...stored, replayed: true };
            },
        },
        mongo: {
            telemetry: {
                snapshot: (session) => ({
                    reads: ROWS.map((collection) => ({
                        collection,
                        sessionHash: firstHash,
                        transactionNumber: '9007199254740993',
                    })),
                    sessionHash: firstHash,
                    transactionNumber: '9007199254740993',
                    firstReadAfterClusterTime: options.badBarrier
                        ? new bson.Timestamp({ t: 1, i: 0 })
                        : session.operationTime,
                    majorityCommit: !options.badCommit,
                    readConcern: options.badReadConcern ? 'local' : 'snapshot',
                    commitWriteConcern: 'majority',
                }),
            },
            connect: async ({ role, endpoint, options: opts }) => {
                record('mongoConnect', { role, endpoint, options: opts });
                paths.push({ role, host: endpoint.host, port: endpoint.port });
                let wire;
                if (role !== 'W') wire = connectWire();
                const client = {
                    mockWire: wire,
                    close: async () => {
                        if (wire && !wire.client.destroyed) {
                            wire.client.emit('end');
                        }
                        record('clientClose');
                    },
                    startSession: () => {
                        const s = {
                            operationTime: new bson.Timestamp({ t: 1, i: 5 }),
                            active: false,
                            startTransaction: (o) => {
                                record('snapshotStart', o);
                                s.active = true;
                            },
                            commitTransaction: async () => {
                                record('snapshotCommit');
                                s.active = false;
                            },
                            inTransaction: () => s.active,
                            abortTransaction: async () => {
                                record('snapshotAbort');
                                s.active = false;
                            },
                            endSession: async () => record('sessionEnd'),
                        };
                        return s;
                    },
                    db: (namespace) => {
                        assert.equal(namespace, config.namespace);
                        return {
                            collection: (name) => ({
                                insertOne: async (row, opts) => {
                                    record('barrier', { name, row, writeConcern: opts.writeConcern });
                                    opts.session.operationTime = new bson.Timestamp({ t: 2, i: 7 });
                                },
                                findOne: async (filter, opts) => {
                                    record('snapshotRead', { name, session: !!opts.session });
                                    const common = { fingerprint: stored.fingerprint, generation: 1 };
                                    if (name === 'prepared_intents')
                                        return {
                                            ...common,
                                            _id: stored.requestId,
                                            state: options.badSnapshot ? 'prepared' : 'completed',
                                            scopeDigest: id(102),
                                            protocolVersion: 2,
                                            receipt: stored.response,
                                        };
                                    if (name === 'prepared_requests')
                                        return {
                                            status: 'completed',
                                            generation: 1,
                                            protocolVersion: 2,
                                            admissionFingerprint: stored.fingerprint,
                                            receipt: stored.response,
                                        };
                                    if (name === 'prepared_items')
                                        return { _id: stored.itemId, name: 'W0 synthetic fixture' };
                                    if (name === 'prepared_outbox')
                                        return { state: 'pending', protocolVersion: 2, itemId: stored.itemId };
                                    return null;
                                },
                                find: (filter, opts) => ({
                                    toArray: async () => {
                                        record('snapshotRead', { name, session: !!opts.session });
                                        if (name === 'prepared_evidence')
                                            return [
                                                ['prepared', 'prepare', 'prepared'],
                                                ['begin_reserved', 'begin', 'begin'],
                                                ['completed', 'domain', 'completed'],
                                            ].map(([kind, phase, correlation]) => ({
                                                kind,
                                                phase,
                                                correlation,
                                                requestId: stored.requestId,
                                                generation: 1,
                                                fingerprint: stored.fingerprint,
                                                scopeDigest: id(102),
                                                evidenceSchema: 1,
                                                protocolVersion: 2,
                                            }));
                                        return [];
                                    },
                                }),
                            }),
                        };
                    },
                };
                clients.push(client);
                return client;
            },
        },
    };
    return {
        ports,
        calls,
        resources,
        options,
        validPreflight,
        paths,
        get lastPair() {
            return lastPair;
        },
    };
}
const run = (f) => createW0Preparation().run({ run: true, mode: 'mock-only', owner: OWNER }, f.ports);

test('no explicit run does no IO and never even reads supplied adapters', async () => {
    const ports = new Proxy(
        {},
        {
            get() {
                throw Error(CANARY);
            },
        }
    );
    const runner = createW0Preparation();
    assert.deepEqual(await runner.run({}, ports), { status: 'not-run', runtimeExecuted: false, ioStarted: false });
    assert.equal((await runner.run()).status, 'not-run');
});
test('runtime mode and unknown options fail before any native adapter fallback', async () => {
    const ports = new Proxy(
        {},
        {
            get() {
                throw Error(CANARY);
            },
        }
    );
    await assert.rejects(
        createW0Preparation().run({ run: true, mode: 'runtime', owner: OWNER }, ports),
        (e) => e.code === 'execution_gate_held'
    );
    await assert.rejects(
        createW0Preparation().run({ run: true, mode: 'mock-only', owner: OWNER, uri: CANARY }, ports),
        (e) => e.code === 'invalid_options'
    );
});
test('default imports contain no native binding/process/filesystem fallback', () => {
    const old = Module._load,
        files = ['runner.cjs', 'scenario.cjs', 'bridge.cjs', 'witness.cjs', 'audit.cjs', 'config.cjs'];
    const denied = new Set([
        'net',
        'node:net',
        'tls',
        'node:tls',
        'child_process',
        'node:child_process',
        'fs',
        'node:fs',
        'http',
        'node:http',
        'dgram',
        'node:dgram',
        'dns',
        'node:dns',
    ]);
    const cache = new Map(
        files.map((name) => {
            const key = require.resolve('./' + name);
            return [key, require.cache[key]];
        })
    );
    try {
        Module._load = function (name, ...args) {
            assert(!denied.has(name));
            return old.call(this, name, ...args);
        };
        for (const name of files) {
            delete require.cache[require.resolve('./' + name)];
            require('./' + name);
        }
    } finally {
        Module._load = old;
        for (const [key, value] of cache) {
            if (value) require.cache[key] = value;
            else delete require.cache[key];
        }
    }
});
test('mock baseline captures ownership before starts/write, uses fixed no-publish plans, coherent snapshot and exact cleanup', async () => {
    const f = fake(),
        result = await run(f);
    assert.equal(result.status, 'mock-preparation-passed');
    assert.equal(result.proof.bodyCount, 1);
    assert.equal(result.proof.witness.collectionCount, 8);
    assert.equal(result.proof.bridge.faultsInjected, 0);
    assert.equal(f.resources.size, 0);
    assert.equal(result.retained.length, 0);
    const creates = f.calls.filter((x) => x.name === 'createContainer');
    assert.equal(creates.length, 3);
    for (const { data: p } of creates) {
        assert.deepEqual(p.publishedPorts, []);
        assert(Object.isFrozen(p));
        assert(p.image.startsWith('sha256:'));
    }
    for (let i = 0; i < f.calls.length; i++)
        if (f.calls[i].name === 'start')
            assert(
                f.calls
                    .slice(0, i)
                    .some(
                        (x) => x.name === 'persistOwnership' && x.data.resources.some((r) => r.id === f.calls[i].data)
                    )
            );
    assert(f.calls.find((x) => x.name === 'barrier').data.writeConcern.w === 'majority');
    assert(f.calls.find((x) => x.name === 'snapshotStart').data.readConcern.level === 'snapshot');
    assert(!JSON.stringify(result).includes(CANARY));
});
for (const [name, preflight, reason] of [
    ['namespace', { namespace: 'household' }, 'ownership_preflight'],
    ['nonloopback', { bridge: { host: '0.0.0.0', port: 28017 } }, 'endpoint_preflight'],
    ['publish', { publishedPorts: [3000] }, 'network_preflight'],
    ['hash', { pins: { ...PINS, codec: '0'.repeat(64) } }, 'hash_drift'],
    ['memory', { memoryAvailable: 0 }, 'resource_preflight'],
    ['disk', { diskAvailable: 0 }, 'resource_preflight'],
    ['native', { nativeAdapters: true }, 'execution_gate_held'],
    ['artifact', { artifactState: 'built' }, 'execution_gate_held'],
    ['version', { driverVersion: '5' }, 'version_preflight'],
])
    test('preflight failclosed: ' + name, async () => {
        const f = fake({ preflight });
        const r = await run(f);
        assert.equal(r.status, 'blocked');
        assert.equal(r.reason, reason);
        assert.equal(f.calls.filter((c) => c.name.startsWith('create')).length, 0);
    });
for (const stage of ['initialize', 'execute', 'snapshotRead', 'persistOwnership', 'insideRunner'])
    test('known mock failure cleanup/redaction: ' + stage, async () => {
        const f = fake({ fail: stage }),
            r = await run(f);
        assert.equal(r.status, 'blocked');
        assert.equal(f.resources.size, 0);
        assert(!JSON.stringify(r).includes(CANARY));
        if (stage === 'persistOwnership') assert.equal(f.calls.filter((c) => c.name === 'start').length, 0);
    });
test('unknown creation identity and foreign ownership retain, never remove by guessed name', async () => {
    for (const mode of ['ambiguousCreate', 'foreignOnInspect']) {
        const f = fake({ [mode]: true }),
            r = await run(f);
        assert.equal(r.status, 'blocked');
        assert(r.retained.length > 0);
        assert(f.resources.size > 0);
        assert.equal(f.calls.filter((c) => c.name.startsWith('remove') || c.name === 'stop').length, 0);
    }
});
test('ownership drift at cleanup retains remaining mounts/dependencies instead of deleting them', async () => {
    const f = fake({ driftCleanup: true }),
        r = await run(f);
    assert.equal(r.reason, 'cleanup_failed');
    assert(r.retained.length > 0);
    assert(f.resources.size > 0);
    assert.equal(f.calls.filter((c) => c.name === 'removeVolume').length, 0);
});
test('deadline, disk budget, bypass, causal barrier and snapshot errors cannot pass W0', async () => {
    for (const mode of [
        'advanceClock',
        'diskExceeded',
        'bypass',
        'badBarrier',
        'badCommit',
        'badSnapshot',
        'extraPort',
        'wrongBinding',
        'badReadConcern',
        'noCommitTelemetry',
        'childSecret',
        'childDigest',
    ]) {
        const f = fake({ [mode]: true }),
            r = await run(f);
        assert.equal(r.status, 'blocked', mode);
        assert(!JSON.stringify(r).includes(CANARY));
    }
});
test('mock pass-through preserves bytes and pauses/resumes on socket pressure without dropping', async () => {
    const audit = createAudit(),
        net = {
            listen(endpoint, handler) {
                this.accept = handler;
                return { ready: async () => {}, binding: () => ENDPOINTS.bridge, close() {} };
            },
            connect() {
                this.server = new Socket();
                return this.server;
            },
        };
    const bridge = createBridge({ net, bson, audit });
    await bridge.start();
    const client = new Socket();
    net.accept(client);
    const server = net.server;
    const hello = msg({ hello: 1, compression: [] }, 1);
    server.block = true;
    client.emit('data', hello);
    assert(client.paused);
    assert.deepEqual(server.writes[0], hello);
    server.drain();
    assert(!client.paused);
    const response = msg({ ok: 1, compression: [] }, 2, 1);
    client.block = true;
    server.emit('data', response);
    assert(server.paused);
    assert.deepEqual(client.writes[0], response);
    client.drain();
    assert(!server.paused);
    assert.equal(bridge.summary().drops, 0);
    bridge.stop();
});
test('unsupported streaming/exhaust is a capability failure, not silent pass-through', async () => {
    const audit = createAudit(),
        net = {
            listen(endpoint, fn) {
                this.accept = fn;
                return { ready: async () => {}, binding: () => ENDPOINTS.bridge, close() {} };
            },
            connect() {
                this.server = new Socket();
                return this.server;
            },
        };
    const bridge = createBridge({ net, bson, audit });
    await bridge.start();
    const client = new Socket();
    net.accept(client);
    client.emit('data', msg({ hello: 1, canary: CANARY }, 1, 0, 65536));
    assert(bridge.summary().failed);
    assert.equal(net.server.writes.length, 0);
    assert(!JSON.stringify(audit.snapshot()).includes(CANARY));
});
test('log schema refuses raw bytes, tokens and unallowlisted text without echo', () => {
    for (const data of [
        { token: CANARY },
        { command: CANARY },
        { bytes: Buffer.from(CANARY) },
        { transactionNumber: CANARY },
    ])
        assert.throws(
            () => createAudit().record('wire', data),
            (e) => !e.message.includes(CANARY)
        );
});

test('fresh owner and owner reuse guards cannot fall through to unrelated fixtures', async () => {
    const f = fake({ ownerExists: true }),
        r = await run(f);
    assert.equal(r.status, 'blocked');
    assert.equal(f.resources.size, 0);
    const runner = createW0Preparation(),
        g = fake();
    assert.equal(
        (await runner.run({ run: true, mode: 'mock-only', owner: OWNER }, g.ports)).status,
        'mock-preparation-passed'
    );
    const count = g.calls.length;
    await assert.rejects(
        runner.run({ run: true, mode: 'mock-only', owner: OWNER }, g.ports),
        (e) => e.code === 'owner_reused'
    );
    assert.equal(g.calls.length, count);
    await assert.rejects(
        createW0Preparation().run({ run: true, mode: 'mock-only', owner: CANARY }, g.ports),
        (e) => e.code === 'invalid_owner' && !e.message.includes(CANARY)
    );
});
test('ambiguous absence after cleanup is retained as unknown, not treated as successful deletion', async () => {
    const f = fake({ unknownExistence: true }),
        r = await run(f);
    assert.equal(r.reason, 'cleanup_failed');
    assert(r.retained.length > 0);
    assert.equal(f.calls.filter((c) => c.name === 'removeVolume').length, 0);
});
test('client cleanup failures block baseline instead of returning a stale successful summary', async () => {
    const f = fake({ fail: 'clientClose' }),
        r = await run(f);
    assert.equal(r.status, 'blocked');
    assert.equal(f.resources.size, 0);
    assert(!JSON.stringify(r).includes(CANARY));
});
test('closing one idle pair does not confuse another pair outstanding correlation', async () => {
    const audit = createAudit(),
        servers = [],
        net = {
            listen(e, fn) {
                this.accept = fn;
                return { ready: async () => {}, binding: () => ENDPOINTS.bridge, close() {} };
            },
            connect() {
                const s = new Socket();
                servers.push(s);
                return s;
            },
        };
    const bridge = createBridge({ net, bson, audit });
    await bridge.start();
    const a = new Socket(),
        b = new Socket();
    net.accept(a);
    net.accept(b);
    for (const [client, server] of [
        [a, servers[0]],
        [b, servers[1]],
    ]) {
        client.emit('data', msg({ hello: 1, compression: [] }, 1));
        server.emit('data', msg({ ok: 1, compression: [] }, 2, 1));
    }
    b.emit('data', msg({ ping: 1 }, 4));
    a.emit('end');
    assert.equal(bridge.summary().failed, false);
    servers[1].emit('data', msg({ ok: 1 }, 5, 4));
    b.emit('end');
    assert.equal(bridge.summary().failed, false);
    bridge.stop();
});
test('empty non-array publishing metadata and inconsistent transaction logs are rejected', async () => {
    const f = fake({ preflight: { publishedPorts: '' } }),
        r = await run(f);
    assert.equal(r.reason, 'network_preflight');
    assert.throws(
        () => createAudit().record('wire', { transactionKey: id(7) + ':1' }),
        (e) => e.code === 'invalid_log'
    );
});

test('unknown owner absence cannot authorize fixture creation', async () => {
    const f = fake();
    f.ports.docker.ownerExists = async () => undefined;
    const r = await run(f);
    assert.equal(r.reason, 'ownership_preflight');
    assert.equal(f.resources.size, 0);
});
test('raw inspection environment/mount extras are not copied into ownership receipts', async () => {
    const f = fake(),
        original = f.ports.docker.inspect;
    f.ports.docker.inspect = async (...args) => {
        const r = await original(...args);
        return { ...r, env: { TOKEN: CANARY }, mounts: r.mounts?.map((m) => ({ ...m, private: CANARY })) };
    };
    const r = await run(f);
    assert.equal(r.status, 'mock-preparation-passed');
    assert(!JSON.stringify(r).includes(CANARY));
    assert(!JSON.stringify(f.calls.filter((c) => c.name === 'persistOwnership')).includes(CANARY));
});

test('database namespace preserves the full owner and required prefix within61 bytes', () => {
    const owners = [OWNER, 'ffffffff-ffff-4fff-bfff-ffffffffffff'];
    const names = owners.map((owner) => {
        const c = configFor(owner);
        assert.equal(c.namespace, NAMESPACE_PREFIX + owner.replaceAll('-', ''));
        assert.equal(Buffer.byteLength(c.namespace, 'utf8'), 61);
        assert(namespaceValid(c.namespace, owner));
        return c.namespace;
    });
    assert.notEqual(names[0], names[1]);
    assert(!namespaceValid(names[0], owners[1]));
});
test('closed owner-bound namespace and UTF8 byte guard reject malformed/over-limit preflight', () => {
    const f = fake(),
        c = configFor(OWNER);
    const invalid = [
        c.namespace + 'xx',
        c.namespace + 'xxx',
        c.namespace + 'xxxx',
        NAMESPACE_PREFIX + '\u754c'.repeat(20),
        NAMESPACE_PREFIX + 'a'.repeat(31),
        c.namespace.toUpperCase(),
        c.namespace.slice(0, -1) + 'z',
    ];
    for (const namespace of invalid) {
        assert(!namespaceValid(namespace, OWNER));
        assert.throws(
            () => preflight({ ...c, namespace }, { ...f.validPreflight, namespace }),
            (e) => e.code === 'ownership_preflight'
        );
    }
    assert.throws(
        () =>
            preflight(c, {
                ...f.validPreflight,
                namespace: configFor('ffffffff-ffff-4fff-bfff-ffffffffffff').namespace,
            }),
        (e) => e.code === 'ownership_preflight'
    );
});
