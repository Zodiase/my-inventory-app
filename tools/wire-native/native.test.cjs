'use strict';
const test = require('node:test'),
    assert = require('node:assert/strict'),
    { EventEmitter } = require('node:events'),
    Module = require('node:module');
const { authority, NativeHeld } = require('./gate.cjs'),
    { createSystemIO } = require('./io.cjs'),
    { createDocker, sterileEnv } = require('./docker.cjs'),
    { createJournal } = require('./journal.cjs'),
    { createNetwork } = require('./network.cjs'),
    { boundedExecutor } = require('./process.cjs'),
    { buildBundle } = require('./build-bundle.cjs'),
    { verifyBundle } = require('./verify-bundle.cjs'),
    { runEntry, cli } = require('./entry.cjs');
const { PINS } = require('../wire-w0/config.cjs');
const OWNER = '11111111-2222-4333-8444-555555555555',
    HASH = '1'.repeat(64),
    ID = '2'.repeat(64),
    CANARY = 'NATIVE-SECRET-CANARY';
const gate = () => authority({ run: true, mode: 'mock-io', owner: OWNER, bundleHash: HASH }, { kind: 'guarded-mock' });
const denied = (e) => e instanceof NativeHeld && !e.message.includes(CANARY);
function fixture() {
    const calls = [],
        records = new Map(),
        captured = new Set();
    let seq = 1;
    const io = {
        kind: 'guarded-mock',
        execFixed: async (exe, args, opts) => {
            calls.push({ exe, args, opts });
            assert.equal(opts.shell, false);
            assert(!JSON.stringify(opts.env).includes(CANARY));
            const a = args.slice(4);
            if (a[0] === 'create') {
                const id = String(seq++).padStart(64, '0'),
                    name = a[a.indexOf('--name') + 1],
                    role = a[a.indexOf('--label', a.indexOf('--label') + 1) + 1].split('=')[1],
                    image = role === 'mongo' ? PINS.mongoImage : PINS.runnerImage,
                    network = a[a.indexOf('--network') + 1];
                const mounts =
                    role === 'mongo'
                        ? ['data', 'config'].map((suffix, n) => ({
                              kind: 'volume',
                              name: `inventory-wire-w0-${OWNER}-${suffix}`,
                              target: n ? '/data/configdb' : '/data/db',
                              rw: true,
                          }))
                        : [
                              {
                                  kind: 'bind',
                                  source: `/private/tmp/inventory-wire-w0-bundle-${OWNER}`,
                                  target: '/fixture',
                                  rw: false,
                              },
                          ];
                records.set(id, {
                    id,
                    name: '/' + name,
                    owner: OWNER,
                    role,
                    image,
                    network,
                    ports: {},
                    readOnly: role !== 'mongo',
                    running: false,
                    mounts,
                });
                return { status: 0, stdout: id, stderr: '' };
            }
            if (a[0] === 'volume' && a[1] === 'create') {
                const name = a.at(-1);
                records.set(name, { id: name, name, owner: OWNER, driver: 'local' });
                return { status: 0, stdout: name, stderr: '' };
            }
            if ((a[0] === 'container' || a[0] === 'volume') && a[1] === 'inspect') {
                const value = records.get(a.at(-1));
                return value
                    ? {
                          status: 0,
                          stdout:
                              a.includes('--format') && a[a.indexOf('--format') + 1].startsWith('{')
                                  ? JSON.stringify(value)
                                  : a.at(-1),
                          stderr: '',
                      }
                    : { status: 1, stdout: '', stderr: CANARY };
            }
            if (a[0] === 'exec') return { status: 0, stdout: '{"ok":true}', stderr: '' };
            if (a[0] === 'rm' || (a[0] === 'volume' && a[1] === 'rm')) records.delete(a.at(-1));
            return { status: 0, stdout: '', stderr: '' };
        },
    };
    const journal = { captured: (id) => captured.has(id) };
    const docker = createDocker({
        gate: gate(),
        io,
        bundleRoot: `/private/tmp/inventory-wire-w0-bundle-${OWNER}`,
        owner: OWNER,
        journal,
    });
    return { calls, records, captured, io, docker };
}
const anchorPlan = () => ({
    owner: OWNER,
    role: 'anchor',
    name: `inventory-wire-w0-${OWNER}-anchor`,
    image: PINS.runnerImage,
    network: 'none',
    publishedPorts: [],
});

test('default import/default entry/build/verify paths perform no IO', async () => {
    const blocked = new Proxy(
        {},
        {
            get() {
                throw Error(CANARY);
            },
        }
    );
    assert.equal((await runEntry({}, blocked)).status, 'not-run');
    assert.equal(buildBundle().status, 'not-built');
    assert.equal(verifyBundle().status, 'not-verified');
    assert.equal(cli().status, 'not-run');
    const savedCache = new Map(Object.entries(require.cache));
    const old = Module._load,
        files = [
            'gate',
            'docker',
            'io',
            'journal',
            'network',
            'mongo',
            'process',
            'entry',
            'entry-io',
            'build-bundle',
            'verify-bundle',
        ];
    const deniedModules = new Set([
        'node:net',
        'node:fs',
        'node:fs/promises',
        'node:child_process',
        'node:async_hooks',
        'mongodb',
    ]);
    try {
        Module._load = function (name, ...args) {
            assert(!deniedModules.has(name));
            return old.call(this, name, ...args);
        };
        for (const file of files) {
            delete require.cache[require.resolve('./' + file + '.cjs')];
            require('./' + file + '.cjs');
        }
    } finally {
        Module._load = old;
        for (const [key, value] of savedCache) require.cache[key] = value;
    }
});
test('forged native flags/contract/hash cannot activate any IO', () => {
    assert.throws(
        () =>
            authority(
                { run: true, mode: 'native', owner: OWNER, bundleHash: HASH, contractId: 'fake' },
                { kind: 'guarded-mock' }
            ),
        denied
    );
    const held = authority(),
        io = createSystemIO(held);
    assert.throws(() => io.net(), denied);
    assert.throws(() => io.storage(), denied);
    assert.equal(cli(['baseline', OWNER, HASH, 'fake']).status, 'held');
});
test('mock authority cannot fall through to real system bindings', async () => {
    const io = createSystemIO(gate());
    assert.throws(() => io.net(), denied);
    await assert.rejects(io.execFixed('/usr/local/bin/docker', [], { shell: false }), denied);
});
test('Docker argv fixed/sterile, owner metadata capture mandatory before start', async () => {
    const f = fixture(),
        id = await f.docker.createContainer(anchorPlan());
    await assert.rejects(f.docker.start(id), denied);
    const info = await f.docker.inspect('container', id);
    assert.equal(info.owner, OWNER);
    f.captured.add(id);
    await f.docker.start(id);
    for (const c of f.calls) {
        assert.equal(c.exe, '/usr/local/bin/docker');
        assert.deepEqual(c.args.slice(0, 2), ['--host', 'unix:///Users/xh/.docker/run/docker.sock']);
        assert.equal(c.opts.shell, false);
        for (const name of [
            'MONGO_URL',
            'INVENTORY_AGENT_TOKEN',
            'AWS_SECRET_ACCESS_KEY',
            'NODE_OPTIONS',
            'SSH_AUTH_SOCK',
        ])
            assert(!Object.hasOwn(c.opts.env, name));
    }
    assert(!f.calls.find((c) => c.args.includes('create')).args.includes('-p'));
});
test('unknown/foreign identity cannot be stopped or deleted even if syntactically valid', async () => {
    const f = fixture();
    await assert.rejects(f.docker.stop(ID), denied);
    assert(!f.calls.some((c) => c.args.includes('stop')));
    const id = await f.docker.createContainer(anchorPlan());
    f.records.get(id).owner = CANARY;
    await assert.rejects(f.docker.removeContainer(id), denied);
    assert(f.records.has(id));
});
test('named volume identity/mount ownership and image/network drift reject', async () => {
    const f = fixture();
    await assert.rejects(f.docker.createVolume({ owner: OWNER, name: CANARY }), denied);
    const id = await f.docker.createContainer(anchorPlan());
    f.records.get(id).network = 'host';
    await assert.rejects(f.docker.inspect('container', id), denied);
});
test('unknown existence is not treated as absence', async () => {
    const f = fixture();
    assert.equal(await f.docker.existence('container', ID), 'unknown');
});
test('no arbitrary action, executable, URI or shell plan can be selected', async () => {
    const f = fixture();
    await assert.rejects(f.docker.createContainer({ ...anchorPlan(), image: 'latest' }), denied);
    await assert.rejects(f.docker.createContainer({ ...anchorPlan(), publishedPorts: [3000] }), denied);
    await assert.rejects(f.docker.runEntry(ID, CANARY), denied);
    assert(!f.calls.some((c) => c.args.includes(CANARY)));
});
test('journal writes immutable owned metadata only and commits capture after durable sink', async () => {
    const writes = [],
        io = {
            mkdirExclusive: async (p, m) => writes.push({ p, m }),
            durableExclusive: async (p, b) => writes.push({ p, text: b.toString() }),
        };
    const j = createJournal({ gate: gate(), io, owner: OWNER, bundleHash: HASH });
    await j.initialize();
    const meta = {
        kind: 'container',
        id: ID,
        owner: OWNER,
        name: `inventory-wire-w0-${OWNER}-anchor`,
        role: 'anchor',
        mounts: [],
        env: { TOKEN: CANARY },
    };
    await j.capture(meta);
    assert(j.captured(ID));
    assert(!JSON.stringify(writes).includes(CANARY));
    assert(writes.at(-1).p.endsWith('ownership-000001.json'));
    await assert.rejects(j.capture({ ...meta, name: CANARY }), denied);
});
test('journal failure never marks a resource captured', async () => {
    const j = createJournal({
        gate: gate(),
        io: {
            mkdirExclusive: async () => {},
            durableExclusive: async () => {
                throw Error(CANARY);
            },
        },
        owner: OWNER,
        bundleHash: HASH,
    });
    await j.initialize();
    await assert.rejects(
        j.capture({
            kind: 'container',
            id: ID,
            owner: OWNER,
            name: `inventory-wire-w0-${OWNER}-anchor`,
            role: 'anchor',
            mounts: [],
        })
    );
    assert(!j.captured(ID));
});
test('mock socket adapter records roles and blocks direct fault-client bypass before connect', async () => {
    let store,
        connects = 0;
    class FakeSocket extends EventEmitter {
        connect() {
            connects++;
            return this;
        }
    }
    const fakeNet = {
        Socket: FakeSocket,
        connect(options) {
            return new FakeSocket().connect(options);
        },
        createServer() {
            return {
                once() {},
                listen(port, host, cb) {
                    this.value = { address: host, port };
                    cb();
                },
                address() {
                    return this.value;
                },
                close(cb) {
                    cb();
                },
            };
        },
    };
    const io = {
        net: () => fakeNet,
        storage: () => ({
            getStore: () => store,
            run: (role, fn) => {
                const old = store;
                store = role;
                try {
                    return fn();
                } finally {
                    store = old;
                }
            },
        }),
    };
    const network = createNetwork({ gate: gate(), io });
    const listener = network.listen({ host: '127.0.0.1', port: 28017 }, () => {});
    await listener.ready();
    assert.equal(listener.binding().port, 28017);
    network.run('F', () => fakeNet.connect({ host: '127.0.0.1', port: 28017 }));
    assert.throws(() => network.run('F', () => fakeNet.connect({ host: '127.0.0.1', port: 27017 })), denied);
    assert.equal(connects, 1);
    assert.equal(network.routeEvidence().length, 1);
    listener.close();
    await network.flushClose();
    network.restore();
});
test('bounded process logic is mock-only and escalates timeout only on its owned child', async () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kills = [];
    child.kill = (signal) => child.kills.push(signal);
    let serial = 0;
    const tasks = new Map();
    const timers = {
        set(fn) {
            const k = ++serial;
            tasks.set(k, fn);
            return k;
        },
        clear(k) {
            tasks.delete(k);
        },
    };
    const exec = boundedExecutor({ spawn: () => child, timers });
    const pending = exec('/usr/local/bin/docker', [], {
        shell: false,
        env: sterileEnv(),
        timeoutMs: 20,
        maxBytes: 100,
    });
    tasks.get(1)();
    tasks.get(2)();
    await assert.rejects(pending, denied);
    assert.deepEqual(child.kills, ['SIGTERM', 'SIGKILL']);
});
test('process stdout is bounded and not emitted as logs', async () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    const tasks = [];
    const exec = boundedExecutor({
        spawn: () => child,
        timers: { set: (fn) => (tasks.push(fn), tasks.length), clear() {} },
    });
    const pending = exec('/usr/local/bin/docker', [], { shell: false, env: sterileEnv(), timeoutMs: 20, maxBytes: 4 });
    child.stdout.emit('data', Buffer.from(CANARY));
    tasks[1]();
    await assert.rejects(pending, (e) => !e.message.includes(CANARY));
});

test('Mongo wrapper fixes endpoint/options, propagates roles and unwraps same session', async () => {
    const { createMongo } = require('./mongo.cjs');
    const roles = [],
        clients = [];
    class ClientSession {
        constructor() {
            this.id = { id: { _bsontype: 'Binary', sub_type: 4, length: () => 16, value: () => Buffer.alloc(16, 3) } };
        }
    }
    class Collection {
        findOne(filter, options) {
            assert(options.session instanceof ClientSession);
            return Promise.resolve({ _id: 'synthetic' });
        }
    }
    class Db {
        collection() {
            return new Collection();
        }
    }
    class MongoClient extends EventEmitter {
        constructor(uri, options) {
            super();
            this.uri = uri;
            this.options = options;
            clients.push(this);
        }
        connect() {
            return Promise.resolve(this);
        }
        db() {
            return new Db();
        }
        startSession() {
            return new ClientSession();
        }
        close() {}
    }
    const mongo = createMongo({
        gate: gate(),
        network: {
            run(role, fn) {
                roles.push(role);
                return fn();
            },
        },
        load(name) {
            assert.equal(name, 'mongodb');
            return { MongoClient };
        },
    });
    await assert.rejects(
        mongo.connect({
            role: 'F',
            endpoint: { host: 'other', port: 28017 },
            options: { directConnection: true, compressors: [] },
        }),
        denied
    );
    assert.equal(clients.length, 0);
    const client = await mongo.connect({
            role: 'F',
            endpoint: { host: '127.0.0.1', port: 28017 },
            options: { directConnection: true, compressors: [] },
        }),
        session = client.startSession();
    assert.equal((await client.db('synthetic').collection('items').findOne({}, { session }))._id, 'synthetic');
    assert(roles.every((r) => r === 'F'));
    assert.equal(clients[0].uri, 'mongodb://127.0.0.1:28017/');
    assert.equal(clients[0].options.replicaSet, 'wirew0');
    assert.deepEqual(clients[0].options.compressors, []);
    const sid = session.id,
        txn = { _bsontype: 'Long', isNegative: () => false, toString: () => '9007199254740993' };
    clients[0].emit('commandStarted', {
        requestId: 1,
        commandName: 'find',
        command: {
            autocommit: false,
            lsid: sid,
            txnNumber: txn,
            find: 'prepared_items',
            readConcern: { level: 'snapshot', afterClusterTime: 'synthetic-barrier' },
        },
    });
    clients[0].emit('commandStarted', {
        requestId: 2,
        commandName: 'commitTransaction',
        command: { autocommit: false, lsid: sid, txnNumber: txn, writeConcern: { w: 'majority' } },
    });
    clients[0].emit('commandSucceeded', { requestId: 2, commandName: 'commitTransaction', reply: { ok: 1 } });
    const proof = mongo.telemetry.snapshot(session);
    assert.equal(proof.transactionNumber, '9007199254740993');
    assert.equal(proof.majorityCommit, true);
    assert.equal(proof.firstReadAfterClusterTime, 'synthetic-barrier');
    assert(!JSON.stringify(proof).includes(CANARY));
});
test('workload validates isolated namespace before lazy factory and counts body entries', async () => {
    const { createWorkload } = require('./mongo.cjs'),
        { configFor } = require('../wire-w0/config.cjs');
    let created = 0,
        executions = 0;
    const client = { db: () => ({}) };
    const compiled = {
        scope: { parseScopedMutation: (r) => ({ fingerprint: r.fingerprint }) },
        prototype: {
            createPreparedMutationPrototype(c, db, options) {
                created++;
                return {
                    initialize: async () => {},
                    execute: async () => {
                        executions++;
                        if (executions === 1) await options.hooks.bodyEntered();
                        return { replayed: executions > 1, result: { item: { _id: 'synthetic-item' } } };
                    },
                };
            },
        },
    };
    const workload = createWorkload({ gate: gate(), compiled, owner: OWNER });
    await assert.rejects(workload.executeOnce(client, 'household', {}), denied);
    assert.equal(created, 0);
    const request = { requestId: 'synthetic-request', fingerprint: HASH },
        namespace = configFor(OWNER).namespace;
    assert.equal((await workload.executeOnce(client, namespace, request)).itemId, 'synthetic-item');
    assert.equal((await workload.replay(client, namespace, request)).replayed, true);
    assert.equal(workload.bodyCount(), 1);
    assert.equal(created, 1);
});

test('Mongo mount target/suffix/rw and duplicate targets reject before start', async () => {
    const f = fixture(),
        anchorId = await f.docker.createContainer(anchorPlan());
    for (const suffix of ['data', 'config'])
        await f.docker.createVolume({ owner: OWNER, name: `inventory-wire-w0-${OWNER}-${suffix}` });
    const plan = {
        ...anchorPlan(),
        role: 'mongo',
        name: `inventory-wire-w0-${OWNER}-mongo`,
        image: PINS.mongoImage,
        network: 'container:' + anchorId,
        anchorId,
    };
    const id = await f.docker.createContainer(plan),
        saved = structuredClone(f.records.get(id).mounts);
    for (const mutate of [
        (m) => {
            m[0].target = '/unowned';
        },
        (m) => {
            m[0].name = `inventory-wire-w0-${OWNER}-config`;
        },
        (m) => {
            m[0].rw = false;
        },
        (m) => {
            m[1] = m[0];
        },
    ]) {
        f.records.get(id).mounts = structuredClone(saved);
        mutate(f.records.get(id).mounts);
        await assert.rejects(f.docker.start(id), denied);
    }
    f.records.get(id).mounts = saved;
    await f.docker.inspect('container', id);
    f.captured.add(id);
    await f.docker.start(id);
    assert(f.calls.filter((c) => c.args[4] === 'create').every((c) => c.args.includes('--pull=never')));
});
