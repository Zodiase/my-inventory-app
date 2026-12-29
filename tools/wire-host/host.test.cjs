'use strict';
const test = require('node:test'),
    assert = require('node:assert/strict'),
    Module = require('node:module');
const { createHostController, SOURCE_BASE } = require('./controller.cjs');
const { NativeHeld, ACTIVE_W0_CONTRACT } = require('../wire-native/gate.cjs');
const { PINS, BOUNDS, configFor } = require('../wire-w0/config.cjs');
const { SOCKET } = require('../wire-native/docker.cjs');
const OWNER = '11111111-2222-4333-8444-555555555555',
    HASH = '1'.repeat(64),
    CANARY = 'HOST-SECRET-CANARY';
const options = () => ({ run: true, mode: 'mock-io', owner: OWNER, bundleHash: HASH });
function child() {
    return {
        status: 'baseline',
        runtimeExecuted: false,
        audit: { bytes: 0, records: [] },
        proof: {
            ok: true,
            bodyCount: 1,
            replay: true,
            faultsInjected: 0,
            runtimeExecuted: false,
            witness: {
                ok: true,
                collectionCount: 8,
                sessionHash: HASH,
                transactionNumber: '9007199254740993',
                barrierConfirmed: true,
                terminalClaimsReleased: true,
                receiptDigest: HASH,
            },
            bridge: {
                connections: 2,
                handshakes: 2,
                clientFrames: 10,
                serverFrames: 10,
                bytes: 2000,
                faultsInjected: 0,
                drops: 0,
                protocolRejects: 0,
                failed: false,
                activePairs: 0,
                transactions: [
                    { sessionHash: HASH, transactionNumber: '9007199254740993', requests: 1, replies: 1, ok: 1 },
                ],
            },
        },
    };
}
function fixture(tweak = {}) {
    const calls = [],
        writes = [],
        records = new Map(),
        directories = new Set();
    let time = 100,
        seq = 0,
        bodyCount = 0;
    const state = {
        calls,
        writes,
        records,
        directories,
        get time() {
            return time;
        },
        set time(v) {
            time = v;
        },
        get bodyCount() {
            return bodyCount;
        },
        child: child(),
        unknownExistence: false,
        lateRole: null,
        expireRole: null,
        foreignRole: null,
    };
    const pre = {
        kind: 'MOCK_RESOURCE_CAPABILITY',
        owner: OWNER,
        namespace: configFor(OWNER).namespace,
        sourceBase: SOURCE_BASE,
        freshOwner: true,
        socket: SOCKET,
        socketVerified: true,
        network: 'none',
        publishedPorts: [],
        driverVersion: '4.17.2',
        bsonVersion: '4.7.2',
        mongoVersion: '4.4.29',
        memoryAvailable: BOUNDS.minMemory,
        diskAvailable: BOUNDS.minDisk,
        pins: { ...PINS },
        images: [
            { digest: PINS.mongoImage, present: true },
            { digest: PINS.runnerImage, present: true },
        ],
    };
    const ports = {
        kind: 'guarded-mock',
        contract: {
            owner: OWNER,
            bundleHash: HASH,
            sourceBase: SOURCE_BASE,
            startsAt: 0,
            endsAt: 1000,
            cleanupEndsAt: 2000,
        },
        clock: {
            kind: 'guarded-mock',
            now: () => time,
            bound: async (fn) => fn(),
            sleep: async (n) => {
                time += n;
            },
        },
        bundle: {
            kind: 'guarded-mock',
            verify: async (input) => {
                calls.push({ op: 'bundle', input });
                return {
                    status: 'verified-local-only',
                    root: `/private/tmp/inventory-wire-w0-bundle-${OWNER}`,
                    manifestHash: HASH,
                    fileCount: 229,
                    bytes: 3000000,
                    runtimeExecuted: false,
                };
            },
        },
        preflight: {
            kind: 'guarded-mock',
            inspect: async (input) => {
                calls.push({ op: 'preflight', input });
                return pre;
            },
        },
        io: {
            kind: 'guarded-mock',
            mkdirExclusive: async (path, mode) => {
                calls.push({ op: 'mkdir', path, mode });
                if (directories.has(path)) throw Error(CANARY);
                directories.add(path);
            },
            durableExclusive: async (path, bytes) => {
                calls.push({ op: 'journal', path });
                if (writes.some((w) => w.path === path)) throw Error(CANARY);
                writes.push({ path, value: JSON.parse(bytes.toString()) });
            },
            execFixed: async (exe, args, opts) => {
                const a = args.slice(4);
                calls.push({ op: 'docker', exe, args, opts });
                assert.equal(exe, '/usr/local/bin/docker');
                assert.deepEqual(args.slice(0, 2), ['--host', SOCKET]);
                assert.equal(opts.shell, false);
                assert.equal(opts.timeoutMs, 20000);
                assert(!JSON.stringify(opts.env).includes(CANARY));
                if (a[0] === 'volume' && a[1] === 'create') {
                    const name = a.at(-1);
                    records.set(name, { id: name, name, owner: OWNER, driver: 'local' });
                    return { status: 0, stdout: name, stderr: '' };
                }
                if (a[0] === 'create') {
                    const name = a[a.indexOf('--name') + 1],
                        role = name.split('-').at(-1),
                        id = String(++seq).padStart(64, '0'),
                        mounts =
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
                        image: role === 'mongo' ? PINS.mongoImage : PINS.runnerImage,
                        network: a[a.indexOf('--network') + 1],
                        ports: {},
                        readOnly: role !== 'mongo',
                        running: false,
                        mounts,
                    });
                    if (role === state.lateRole) throw Error(CANARY);
                    return { status: 0, stdout: id, stderr: '' };
                }
                if ((a[0] === 'container' || a[0] === 'volume') && a[1] === 'inspect') {
                    const id = a.at(-1),
                        value = records.get(id),
                        format = a[a.indexOf('--format') + 1];
                    if (state.unknownExistence && value?.role === 'runner' && format === '{{.Id}}')
                        return { status: 1, stdout: '', stderr: CANARY };
                    if (!value)
                        return {
                            status: 1,
                            stdout: '',
                            stderr: `Error response from daemon: No such container: ${id}`,
                        };
                    if (value.role === state.foreignRole) value.owner = CANARY;
                    return { status: 0, stdout: format.startsWith('{"') ? JSON.stringify(value) : id, stderr: '' };
                }
                if (['start', 'stop', 'rm', 'exec', 'wait', 'logs'].includes(a[0])) {
                    const id = a[0] === 'logs' ? a.at(-1) : a[0] === 'stop' ? a.at(-1) : a[1],
                        r = records.get(id);
                    assert(r);
                    assert(
                        writes.some((w) => w.value.id === id),
                        'capture must precede start/write/cleanup'
                    );
                    if (a[0] === 'start') {
                        r.running = true;
                        if (r.role === 'runner') {
                            bodyCount++;
                            if (state.expireRole === 'runner') time = 1100;
                        }
                    }
                    if (a[0] === 'stop') r.running = false;
                    if (a[0] === 'rm') records.delete(id);
                    if (a[0] === 'exec')
                        return {
                            status: 0,
                            stdout: a.at(-1).includes('replSetInitiate') ? '{"ok":true}' : '{"primary":true}',
                            stderr: '',
                        };
                    if (a[0] === 'logs') return { status: 0, stdout: JSON.stringify(state.child) + '\n', stderr: '' };
                    return { status: 0, stdout: a[0] === 'wait' ? '0\n' : '', stderr: '' };
                }
                if (a[0] === 'volume' && a[1] === 'rm') {
                    const id = a.at(-1);
                    assert(writes.some((w) => w.value.id === id));
                    records.delete(id);
                    return { status: 0, stdout: id, stderr: '' };
                }
                throw Error(CANARY);
            },
        },
    };
    Object.assign(state, tweak);
    return { state, ports, pre };
}
const run = (f) => createHostController().run(options(), f.ports);
const dockerCalls = (f) => f.state.calls.filter((c) => c.op === 'docker');
const noCanary = (result) => assert(!JSON.stringify(result).includes(CANARY));
test('defaults/imports/native flag perform no I/O and native gate stays null', async () => {
    const blocked = new Proxy(
        {},
        {
            get() {
                throw Error(CANARY);
            },
        }
    );
    assert.equal((await createHostController().run({}, blocked)).ioStarted, false);
    assert.equal(ACTIVE_W0_CONTRACT, null);
    await assert.rejects(
        createHostController().run({ ...options(), mode: 'native' }, blocked),
        (e) => e instanceof NativeHeld && !e.message.includes(CANARY)
    );
    const old = Module._load,
        saved = new Map(Object.entries(require.cache));
    try {
        Module._load = function (name, ...args) {
            assert(!['node:fs', 'node:net', 'node:child_process', 'node:async_hooks', 'mongodb'].includes(name));
            return old.call(this, name, ...args);
        };
        for (const name of ['controller', 'receipt']) {
            delete require.cache[require.resolve('./' + name + '.cjs')];
            require('./' + name + '.cjs');
        }
    } finally {
        Module._load = old;
        for (const [k, v] of saved) require.cache[k] = v;
    }
});
test('successful composition captures all five identities before work and exactly cleans them', async () => {
    const f = fixture(),
        result = await run(f);
    assert.equal(result.status, 'source-mock-completed');
    assert.equal(result.reason, null);
    assert.equal(result.runtimeExecuted, false);
    assert.equal(result.removed.length, 5);
    assert.equal(result.retained.length, 0);
    assert.equal(f.state.records.size, 0);
    assert.equal(f.state.bodyCount, 1);
    assert.equal(f.state.writes.length, 5);
    assert.equal(result.proof.proof.witness.transactionNumber, '9007199254740993');
    const creates = dockerCalls(f).filter((c) => c.args[4] === 'create');
    assert.equal(creates.length, 3);
    assert(creates.every((c) => c.args.includes('--pull=never') && !c.args.includes('-p')));
    assert(!dockerCalls(f).some((c) => c.args.includes('/fixture/w0-entry.cjs') && c.args[4] === 'exec'));
    noCanary(result);
});
for (const key of ['memoryAvailable', 'diskAvailable'])
    test('insufficient ' + key + ' fails before creation', async () => {
        const f = fixture();
        f.pre[key] = 1;
        const r = await run(f);
        assert.equal(r.reason, 'resource_preflight');
        assert.equal(dockerCalls(f).length, 0);
        assert.equal(f.state.writes.length, 0);
    });
for (const [label, change] of [
    [
        'image',
        (p) => {
            p.images[0].present = false;
        },
    ],
    [
        'hash',
        (p) => {
            p.pins.codec = '0'.repeat(64);
        },
    ],
    [
        'topology',
        (p) => {
            p.network = 'host';
        },
    ],
    [
        'socket',
        (p) => {
            p.socket = 'unix:///foreign';
        },
    ],
    [
        'namespace',
        (p) => {
            p.namespace = 'household';
        },
    ],
])
    test(label + ' preflight drift rejects before native plan', async () => {
        const f = fixture();
        change(f.pre);
        const r = await run(f);
        assert.equal(r.status, 'source-mock-failed');
        assert.equal(dockerCalls(f).length, 0);
        noCanary(r);
    });
test('bundle hash drift prevents resource inspection and all creation', async () => {
    const f = fixture();
    f.ports.bundle.verify = async () => ({
        status: 'verified-local-only',
        root: `/private/tmp/inventory-wire-w0-bundle-${OWNER}`,
        manifestHash: '0'.repeat(64),
        fileCount: 2,
        bytes: 10,
        runtimeExecuted: false,
    });
    const r = await run(f);
    assert.equal(r.reason, 'bundle_preflight');
    assert.equal(f.state.calls.length, 0);
});
test('invalid or expired contract rejects before filesystem/resource/Docker I/O', async () => {
    for (const variant of ['expired', 'invalid']) {
        const f = fixture();
        if (variant === 'expired') f.state.time = 1100;
        else f.ports.contract.owner = 'other';
        await assert.rejects(run(f), (e) => e instanceof NativeHeld);
        assert.equal(f.state.calls.length, 0);
    }
});
test('lease expiry forbids further fresh work but captured provenance permits cleanup', async () => {
    const f = fixture({ expireRole: 'runner' }),
        r = await run(f);
    assert.equal(r.reason, 'lease_expired');
    assert.equal(r.removed.length, 5);
    assert.equal(f.state.records.size, 0);
    assert.equal(f.state.bodyCount, 1);
    assert(!dockerCalls(f).some((c) => c.args[4] === 'wait' || c.args[4] === 'logs'));
});
test('late unknown creation retains identity uncertainty and all possible dependencies', async () => {
    const f = fixture({ lateRole: 'mongo' }),
        r = await run(f);
    assert.equal(r.reason, 'creation_unknown');
    assert.equal(r.removed.length, 0);
    assert(r.retained.some((x) => x.role === 'mongo' && x.code === 'late_creation_unknown' && !x.id));
    assert(f.state.records.size > 0);
    assert(!dockerCalls(f).some((c) => ['stop', 'rm'].includes(c.args[4])));
    noCanary(r);
});
test('unknown existence retains affected container and dependencies', async () => {
    const f = fixture({ unknownExistence: true }),
        r = await run(f);
    assert.equal(r.status, 'source-mock-retained');
    assert.equal(r.removed.length, 0);
    assert.equal(r.retained.length, 5);
    assert(!dockerCalls(f).some((c) => ['stop', 'rm'].includes(c.args[4])));
    noCanary(r);
});
test('cleanup deadline expiration retains assets instead of granting new work', async () => {
    const f = fixture({ expireRole: 'runner' });
    f.ports.contract.cleanupEndsAt = 1050;
    const r = await run(f);
    assert.equal(r.reason, 'lease_expired');
    assert.equal(r.removed.length, 0);
    assert.equal(r.retained.length, 5);
});
test('malformed child receipt rejected and raw canary never appears in result', async () => {
    const f = fixture();
    f.state.child = { status: 'baseline', proof: { secret: CANARY } };
    const r = await run(f);
    assert.equal(r.reason, 'child_receipt_invalid');
    assert.equal(r.proof, null);
    assert.equal(r.removed.length, 5);
    noCanary(r);
});
test('ownership drift prevents starting affected resource and cleanup cannot erase it', async () => {
    const f = fixture({ foreignRole: 'mongo' }),
        r = await run(f);
    assert.equal(r.reason, 'operation_failed');
    assert(r.retained.some((x) => x.role === 'mongo'));
    assert(!dockerCalls(f).some((c) => c.args[4] === 'start' && f.state.records.get(c.args[5])?.role === 'mongo'));
    noCanary(r);
});
test('an owner cannot be reused within a controller even after cleanup', async () => {
    const f = fixture(),
        controller = createHostController();
    await controller.run(options(), f.ports);
    const n = f.state.calls.length;
    await assert.rejects(controller.run(options(), f.ports), (e) => e.code === 'owner_reused');
    assert.equal(f.state.calls.length, n);
});

test('native I/O ports cannot masquerade as the guarded mock composition', async () => {
    const f = fixture();
    f.ports.io.kind = 'native-held';
    await assert.rejects(run(f), (e) => e instanceof NativeHeld);
    assert.equal(f.state.calls.length, 0);
});
test('bounded create timeout retains a late-created resource without retry or cleanup', async () => {
    const f = fixture();
    f.ports.clock.bound = async (fn) => {
        const result = await fn();
        const last = f.state.calls.at(-1);
        if (
            last?.op === 'docker' &&
            last.args[4] === 'create' &&
            last.args.includes(`inventory-wire-w0-${OWNER}-mongo`)
        )
            throw Error('mock-timeout-' + CANARY);
        return result;
    };
    const r = await run(f);
    assert.equal(r.reason, 'creation_unknown');
    assert.equal(r.removed.length, 0);
    assert(r.retained.some((x) => x.code === 'late_creation_unknown'));
    assert.equal(
        dockerCalls(f).filter((c) => c.args[4] === 'create' && c.args.includes(`inventory-wire-w0-${OWNER}-mongo`))
            .length,
        1
    );
    noCanary(r);
});
test('exclusive ownership journal failure prevents every create', async () => {
    const f = fixture();
    f.ports.io.mkdirExclusive = async () => {
        throw Error(CANARY);
    };
    const r = await run(f);
    assert.equal(r.reason, 'operation_failed');
    assert.equal(dockerCalls(f).length, 0);
    noCanary(r);
});
test('child status/schema/audit and unsafe metadata all reject with fixed errors', () => {
    const { validateReceipt } = require('./receipt.cjs');
    for (const mutate of [
        (v) => {
            v.runtimeExecuted = true;
        },
        (v) => {
            v.proof.bodyCount = 2;
        },
        (v) => {
            v.proof.witness.terminalClaimsReleased = false;
        },
        (v) => {
            v.audit = { bytes: 0, records: [{ kind: 'result', secret: CANARY }] };
        },
        (v) => {
            v.proof.bridge.transactions[0].transactionNumber = '9007199254740993' + CANARY;
        },
        (v) => {
            v.secret = CANARY;
        },
    ]) {
        const v = child();
        mutate(v);
        assert.throws(
            () => validateReceipt(JSON.stringify(v)),
            (e) => e.code === 'child_receipt_invalid' && !e.message.includes(CANARY)
        );
    }
    assert.throws(
        () => validateReceipt('x'.repeat(1048577)),
        (e) => e.code === 'child_receipt_invalid'
    );
});
