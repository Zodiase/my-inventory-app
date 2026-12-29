'use strict';
const test = require('node:test'),
    assert = require('node:assert/strict'),
    Module = require('node:module');
const { createController } = require('./controller.cjs');
const { PINS, BOUNDS, configFor } = require('../wire-w0/config.cjs');
const { SOCKET } = require('../wire-native/docker.cjs');
const { NativeHeld } = require('../wire-native/gate.cjs');
const { SOURCE_BASE, digest, validateRecord, phaseGuard, assertNative } = require('./record.cjs');
const { validateNativeReceipt } = require('./proof.cjs');
const OWNER = '11111111-2222-4333-8444-555555555555',
    HASH = '1'.repeat(64),
    CANARY = 'HOST-SECRET-CANARY';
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
        controls: new Map(),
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
                        id = String(++seq).padStart(64, '0');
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
                                  {
                                      kind: 'bind',
                                      source: `/private/tmp/inventory-wire-w0-control-${OWNER}/entry-${role === 'anchor' ? 'probe' : 'baseline'}`,
                                      target: '/control',
                                      rw: false,
                                  },
                                  ...(role === 'anchor'
                                      ? ['data', 'config'].map((suffix) => ({
                                            kind: 'volume',
                                            name: `inventory-wire-w0-${OWNER}-${suffix}`,
                                            target: '/probe-' + suffix,
                                            rw: false,
                                        }))
                                      : []),
                              ];
                    records.set(id, {
                        id,
                        name: '/' + name,
                        owner: OWNER,
                        role,
                        image: role === 'mongo' ? PINS.mongoImage : PINS.runnerImage,
                        network: a[a.indexOf('--network') + 1],
                        ports: {},
                        readOnly: true,
                        user: '0:0',
                        userns: '',
                        pidMode: '',
                        running: false,
                        mounts,
                        limits: {
                            memory: role === 'mongo' ? 1073741824 : 268435456,
                            cpu: role === 'mongo' ? 1000000000 : 500000000,
                            pids: 128,
                            privileged: false,
                            capDrop: ['ALL'],
                            securityOpt: ['no-new-privileges'],
                            logConfig: { Type: 'local', Config: { 'max-size': '10m', 'max-file': '2' } },
                            mountPlans: mounts
                                .filter((m) => m.kind === 'volume')
                                .map((m) => ({
                                    Type: 'volume',
                                    Source: m.name,
                                    Target: m.target,
                                    VolumeOptions: { NoCopy: true },
                                })),
                        },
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
    ports.io.writeControl = async (name, raw) => {
        assert(!state.controls.has(name));
        state.controls.set(name, raw);
    };
    ports.prepareControl = async () => {};
    ports.preparePhase = async () => {};
    ports.publishPhase = async (phase, raw) => {
        state.controls.set('ownership-' + phase + '.json', raw);
    };
    ports.assertPublished = async () => {};
    ports.mongoIdentity = async (id) => ({
        containerId: id,
        identity: { ...fakeIdentity('/usr/bin/mongod'), runtimeVersion: '4.4.29' },
    });
    ports.profile = async () => ({ kind: 'guarded-mock', pins: { ...PINS } });
    const context = () => {
        const raw = state.controls.get('ownership-probe.json'),
            own = require('./ownership.cjs').validateOwnership(raw, record, 'probe');
        return {
            kind: 'guarded-mock',
            owner: OWNER,
            recordHash: record.recordHash,
            bundleManifest: HASH,
            anchorId: own.anchorId,
            ownershipHash: own.ownershipHash,
        };
    };
    ports.accounting = async () => ({
        kind: 'guarded-mock',
        layersBytes: '0',
        controlBytes: '8192',
        logReserveBytes: '134217728',
        measuredAt: time,
    });
    ports.hostBacking = async () => ({
        kind: 'guarded-mock',
        socket: SOCKET,
        socketLinkHash: HASH,
        daemonPidHash: HASH,
        provenance: 'settings.DataFolder+active-backend-file+socket-lsof',
        backingPathHash: HASH,
        settingsHash: HASH,
        openByBackend: true,
        availableBytes: '20000000000',
        measuredAt: time,
    });
    ports.probe = async (id, initial) => {
        const input = probeIO();
        input.io.now = () => time;
        if (state.memory !== undefined) {
            const read = input.io.readText;
            input.io.readText = async (path, ...args) =>
                path === '/proc/meminfo'
                    ? 'MemAvailable: ' + (BigInt(state.memory) / 1024n || 1n).toString() + ' kB\n'
                    : read(path, ...args);
        }
        return require('./resources.cjs').observeProbe(input.io, context(), { empty: initial });
    };
    ports.usage = async () => ({
        schema: 'w0-usage/v1',
        owner: OWNER,
        recordHash: record.recordHash,
        anchorId: context().anchorId,
        ownershipHash: context().ownershipHash,
        kind: 'guarded-mock',
        measuredAt: time,
        entries: 2,
        allocatedBytes: state.allocated ?? '8192',
        source: 'owned-lstat-blocks-512-no-follow',
        identity: fakeIdentity('/usr/local/bin/node'),
    });
    let meterFailure = false;
    ports.beginMeter = async (check, stop) => {
        await check();
        state.meterStop = stop;
        return {
            assert() {
                if (meterFailure) throw new NativeHeld('usage_unknown_or_excess');
            },
            async stop() {},
        };
    };
    ports.child = async () => {
        if (state.failMeter) {
            meterFailure = true;
            await state.meterStop();
        }
        const own = require('./ownership.cjs').validateOwnership(
            state.controls.get('ownership-baseline.json'),
            record,
            'baseline'
        );
        return JSON.stringify(
            nativeChild(child(), {
                owner: OWNER,
                namespace: configFor(OWNER).namespace,
                recordHash: record.recordHash,
                bundleManifest: HASH,
                ownershipHash: own.ownershipHash,
            })
        );
    };
    const recordRaw = JSON.stringify({
        schema: 'w0-external/v1',
        owner: OWNER,
        sourceBase: SOURCE_BASE,
        hostFiles: { 'tools/wire-integration/record.cjs': HASH },
        bundleManifest: HASH,
        pins: PINS,
        startsAt: 0,
        endsAt: 1000,
        cleanupEndsAt: 2000,
        purpose: 'W0_NO_FAULT_ONLY',
    });
    const expected = { owner: OWNER, bundleManifest: HASH, hostFiles: { 'tools/wire-integration/record.cjs': HASH } },
        record = validateRecord(recordRaw, expected, time);
    Object.assign(state, tweak);
    return { state, ports, pre, input: { raw: recordRaw, expected }, record, context };
}

function nativeChild(value, context) {
    value.runtimeExecuted = true;
    value.proof.runtimeExecuted = true;
    value.native = {
        schema: 'w0-native/v1',
        owner: context.owner,
        namespace: context.namespace,
        requestId: 'wire-w0-' + context.owner,
        recordHash: context.recordHash,
        bundleManifest: context.bundleManifest,
        ownershipHash: context.ownershipHash,
        identity: fakeIdentity('/usr/local/bin/node'),
        roles: ['F', 'F-reconnect', 'W', 'bridge-upstream'].map((role) => ({
            role,
            host: '127.0.0.1',
            port: ['F', 'F-reconnect'].includes(role) ? 28017 : 27017,
        })),
        snapshot: {
            sessionHash: HASH,
            transactionNumber: '9007199254740993',
            readConcern: 'snapshot',
            afterClusterTime: '7',
            barrierTime: '6',
            reads: require('../wire-w0/witness.cjs').ROWS.map((collection) => ({
                collection,
                sessionHash: HASH,
                transactionNumber: '9007199254740993',
            })),
            commitWriteConcern: 'majority',
            majorityCommit: true,
        },
        wireCommits: value.proof.bridge.transactions,
        faultsInjected: 0,
        bodyCount: 1,
        replayed: true,
    };
    return value;
}
const run = (f) => createController().runMock(f.input, f.ports);
const noCanary = (value) => assert(!JSON.stringify(value).includes(CANARY));

test('held defaults/native calls and fake capability cannot activate native modules', async () => {
    const blocked = new Proxy(
        {},
        {
            get() {
                throw Error(CANARY);
            },
        }
    );
    assert.equal((await createController().run()).runtimeExecuted, false);
    await assert.rejects(
        createController().run({ run: true, approval: true }, blocked),
        (e) => e instanceof NativeHeld
    );
    await assert.rejects(require('./entry.cjs').runNativeEntry(['usage']), (e) => e instanceof NativeHeld);
    assert.throws(
        () => require('./ports.cjs').createNativePorts({ mock: false, assert() {} }),
        (e) => e instanceof NativeHeld
    );
    assert.throws(
        () => require('./probe-io.cjs').createProbeIO({ mock: false, assert() {} }),
        (e) => e instanceof NativeHeld
    );
    const old = Module._load,
        saved = new Map(Object.entries(require.cache));
    try {
        Module._load = function (name, ...args) {
            assert(
                ![
                    'node:fs',
                    'node:fs/promises',
                    'node:net',
                    'node:child_process',
                    'node:async_hooks',
                    'mongodb',
                ].includes(name)
            );
            return old.call(this, name, ...args);
        };
        for (const file of [
            'record',
            'identity',
            'export',
            'meter',
            'ports',
            'probe-io',
            'controller',
            'entry',
            'resources',
            'proof',
            'payload',
            'ownership',
            'docker',
            'mongo',
            'fixed-process',
            'build-bundle',
        ]) {
            delete require.cache[require.resolve('./' + file + '.cjs')];
            require('./' + file + '.cjs');
        }
    } finally {
        Module._load = old;
        for (const [k, v] of saved) require.cache[k] = v;
    }
});
test('complete guarded composition measures before larger allocation and cleans exact five identities', async () => {
    const f = fixture(),
        r = await run(f);
    assert.equal(r.status, 'completed');
    assert.equal(r.runtimeExecuted, false);
    assert.equal(r.evidenceKind, 'guarded-mock');
    assert.equal(r.removed.length, 5);
    assert.equal(r.retained.length, 0);
    assert.equal(f.state.bodyCount, 1);
    assert.equal(f.state.records.size, 0);
    assert.equal(f.state.controls.size, 2);
    noCanary(r);
});
for (const [label, change] of [
    [
        'owner',
        (r) => {
            r.owner = 'other';
        },
    ],
    [
        'source',
        (r) => {
            r.sourceBase = '0'.repeat(40);
        },
    ],
    [
        'bundle',
        (r) => {
            r.bundleManifest = '0'.repeat(64);
        },
    ],
    [
        'lease',
        (r) => {
            r.endsAt = 99;
        },
    ],
    [
        'cleanup',
        (r) => {
            r.cleanupEndsAt = r.endsAt;
        },
    ],
    [
        'source-hash',
        (r) => {
            r.hostFiles['tools/wire-integration/record.cjs'] = '0'.repeat(64);
        },
    ],
])
    test(label + ' external record mismatch rejects before ports', async () => {
        const f = fixture(),
            r = JSON.parse(f.input.raw);
        change(r);
        f.input.raw = JSON.stringify(r);
        await assert.rejects(run(f), (e) => e instanceof NativeHeld);
        assert.equal(f.state.calls.length, 0);
    });
test('shared native phase implementation permits only captured cleanup after run expiry', () => {
    let time = 100;
    const f = fixture(),
        g = phaseGuard(f.record, () => time),
        id = '2'.repeat(64);
    g.capture(id);
    time = 1100;
    assert.throws(() => g.assertRun());
    g.enterCleanup();
    g.assertCleanupTarget(id);
    assert.throws(() => g.assertCleanupTarget('3'.repeat(64)));
    assert.throws(() => g.capture('4'.repeat(64)));
    assert.throws(() => g.assertRun());
    assert.throws(() => assertNative({ ...g, mock: false }));
    time = 2100;
    assert.throws(() => g.assertCleanupTarget(id));
});
test('unavailable/low VM resource proof stops before Mongo/runner; only probe allocation exists', async () => {
    const f = fixture({ memory: '1' }),
        r = await run(f);
    assert.equal(r.reason, 'resource_unavailable');
    assert.equal(f.state.bodyCount, 0);
    assert(
        !f.state.calls.some(
            (c) => c.op === 'docker' && c.args[4] === 'create' && c.args.includes(`inventory-wire-w0-${OWNER}-mongo`)
        )
    );
    assert.equal(r.removed.length, 3);
});
test('late probe creation retains both volumes and unknown anchor without retry', async () => {
    const f = fixture({ lateRole: 'anchor' }),
        r = await run(f);
    assert.equal(r.reason, 'creation_unknown');
    assert.equal(r.removed.length, 0);
    assert.equal(f.state.bodyCount, 0);
    assert(r.retained.some((x) => x.role === 'anchor' && !x.id));
    noCanary(r);
});
test('usage excess stops work before Mongo and never becomes a hard-quota claim', async () => {
    const f = fixture({ allocated: '2147483649' }),
        r = await run(f);
    assert.equal(r.reason, 'resource_unavailable');
    assert.equal(f.state.bodyCount, 0);
    assert.equal(r.removed.length, 3);
});
test('interval-meter uncertainty stops captured workloads and denies subsequent fresh work', async () => {
    const f = fixture({ failMeter: true }),
        r = await run(f);
    assert.equal(r.status, 'failed');
    assert.equal(f.state.bodyCount, 1);
    assert.equal(r.proof, null);
    assert.equal(r.removed.length, 5);
    noCanary(r);
});
test('native boolean flip alone does not satisfy native result schema', () => {
    const f = fixture(),
        v = child();
    v.runtimeExecuted = true;
    v.proof.runtimeExecuted = true;
    assert.throws(
        () => validateNativeReceipt(JSON.stringify(v), { owner: OWNER }),
        (e) => e.code === 'native_receipt_invalid'
    );
});
for (const [label, change] of [
    [
        'route',
        (n) => {
            n.roles[0].port = 27017;
        },
    ],
    [
        'session',
        (n) => {
            n.snapshot.reads[0].sessionHash = '0'.repeat(64);
        },
    ],
    [
        'causal-barrier',
        (n) => {
            n.snapshot.barrierTime = '8';
        },
    ],
    [
        'majority',
        (n) => {
            n.snapshot.majorityCommit = false;
        },
    ],
    [
        'ownership',
        (n) => {
            n.ownershipHash = '0'.repeat(64);
        },
    ],
    [
        'mock-evidence',
        (n) => {
            n.schema = 'mock';
        },
    ],
    [
        'commit',
        (n) => {
            n.wireCommits = [];
        },
    ],
    [
        'canary',
        (n) => {
            n.secret = CANARY;
        },
    ],
])
    test('native proof rejects ' + label, () => {
        const ctx = {
                owner: OWNER,
                namespace: configFor(OWNER).namespace,
                recordHash: HASH,
                bundleManifest: HASH,
                ownershipHash: HASH,
            },
            value = nativeChild(child(), ctx);
        change(value.native);
        assert.throws(
            () => validateNativeReceipt(JSON.stringify(value), ctx),
            (e) => e.code === 'native_receipt_invalid' && !e.message.includes(CANARY)
        );
    });
test('synthetic native-schema positive control preserves exact transaction integer', () => {
    const ctx = {
        owner: OWNER,
        namespace: configFor(OWNER).namespace,
        recordHash: HASH,
        bundleManifest: HASH,
        ownershipHash: HASH,
    };
    const p = validateNativeReceipt(JSON.stringify(nativeChild(child(), ctx)), ctx);
    assert.equal(p.snapshot.transactionNumber, '9007199254740993');
});
test('MemAvailable single kB field is distinct from cap/host totals; bigint statfs no rounding', () => {
    const { availableMemory, freeBytes } = require('./resources.cjs');
    assert.equal(availableMemory('MemTotal: 1 kB\nMemAvailable: 8388608 kB\n'), '8589934592');
    for (const text of [
        'MemAvailable: 1 MB',
        'MemAvailable: 1 kB\nMemAvailable: 2 kB',
        'MemTotal: 999999999999 kB',
        'MemAvailable: -1 kB',
    ])
        assert.throws(() => availableMemory(text));
    assert.equal(freeBytes({ bavail: 9007199254740993n, bsize: 4096n }), (9007199254740993n * 4096n).toString());
    assert.throws(() => freeBytes({ bavail: 1, bsize: 4096 }));
});
function fakeIdentity(executable) {
    return {
        uid: 0,
        gid: 0,
        groups: [0],
        capEff: '0000000000000000',
        capPrm: '0000000000000000',
        capBnd: '0000000000000000',
        noNewPrivs: 1,
        uidMapHash: HASH,
        gidMapHash: HASH,
        executableHash: digest(Buffer.from(executable)),
        runtimeVersion: 'v22.0.0',
    };
}
function probeIO(tweak = {}) {
    let now = 100;
    const files = { '/probe-data': { dir: true, ino: 1n }, '/probe-config': { dir: true, ino: 2n } };
    const io = {
        identity: () => ({ uid: 0, gid: 0, executable: '/usr/local/bin/node', version: 'v22.0.0' }),
        now: () => now,
        readText: async (p) =>
            p === '/proc/self/status'
                ? 'Uid: 0 0 0 0\nGid: 0 0 0 0\nGroups: 0\nCapEff: 0000000000000000\nCapPrm: 0000000000000000\nCapBnd: 0000000000000000\nNoNewPrivs: 1\n'
                : p.endsWith('_map')
                  ? '0 0 4294967295\n'
                  : p === '/proc/meminfo'
                    ? 'MemAvailable: 8388608 kB\n'
                    : p === '/sys/fs/cgroup/memory.max'
                      ? '268435456\n'
                      : '10 1 0:1 / /probe-data ro - ext4 /dev/test ro\n11 1 0:1 / /probe-config ro - ext4 /dev/test ro\n',
        lstat: async (p) => {
            const n = files[p];
            if (!n) throw Error(CANARY);
            return {
                dev: n.dev ?? 1n,
                uid: 0n,
                gid: 0n,
                mode: 0o755n,
                ino: n.ino,
                blocks: n.blocks ?? 8n,
                isDirectory: () => n.dir === true,
                isFile: () => n.dir === false,
                isSymbolicLink: () => n.link === true,
            };
        },
        statfs: async () => ({ type: 0xef53n, bavail: 3000000n, bsize: 4096n }),
        listBounded: async (p) =>
            Object.keys(files)
                .filter((x) => x.startsWith(p + '/') && !x.slice(p.length + 1).includes('/'))
                .map((x) => x.slice(p.length + 1)),
    };
    Object.assign(io, tweak);
    return {
        io,
        files,
        setTime: (v) => {
            now = v;
        },
    };
}
test('probe measures both exact RO empty mounts; unknown units/mount/permission fail closed', async () => {
    const { observeProbe } = require('./resources.cjs'),
        ctx = {
            owner: OWNER,
            recordHash: HASH,
            bundleManifest: HASH,
            anchorId: HASH,
            ownershipHash: HASH,
            kind: 'guarded-mock',
        };
    const f = probeIO(),
        p = await observeProbe(f.io, ctx);
    assert.equal(p.volumes.length, 2);
    assert.equal(p.memory.availableBytes, '8589934592');
    for (const tweak of [
        { readText: async () => '' },
        { statfs: async () => ({ type: 0xef53n, bavail: 0n, bsize: 4096n }) },
        { listBounded: async () => ['nonempty'] },
        {
            lstat: async () => {
                throw Error(CANARY);
            },
        },
    ])
        await assert.rejects(
            observeProbe(probeIO(tweak).io, ctx),
            (e) => e.code === 'resource_unavailable' && !e.message.includes(CANARY)
        );
});
test('allocated-block meter rejects symlink/crossmount/unreadable paths without following them', async () => {
    const { observeUsage } = require('./resources.cjs'),
        ctx = { owner: OWNER, recordHash: HASH, anchorId: HASH, ownershipHash: HASH, kind: 'guarded-mock' },
        f = probeIO();
    f.files['/probe-data/file'] = { dir: false, ino: 3n, blocks: 10n };
    assert.equal((await observeUsage(f.io, ctx)).allocatedBytes, '13312');
    for (const tweak of [
        { dir: false, ino: 3n, link: true },
        { dir: false, ino: 3n, dev: 2n },
        { dir: false, ino: 3n, blocks: -1n },
    ]) {
        f.files['/probe-data/file'] = tweak;
        await assert.rejects(observeUsage(f.io, ctx), (e) => e.code === 'resource_unavailable');
    }
});

test('actual native command phase classifier admits only captured cleanup targets', () => {
    const { assertCommand } = require('./ports.cjs'),
        f = fixture();
    let now = 100;
    const g = phaseGuard(f.record, () => now),
        id = '2'.repeat(64),
        cap = { ...g, owner: OWNER };
    g.capture(id);
    now = 1100;
    g.enterCleanup();
    const prefix = ['--host', SOCKET, '--config', `/private/tmp/inventory-wire-w0-control-${OWNER}/docker-config`],
        opts = { shell: false };
    assertCommand(cap, '/usr/local/bin/docker', [...prefix, 'stop', '--time', '5', id], opts);
    assertCommand(cap, '/usr/local/bin/docker', [...prefix, 'container', 'inspect', '--format', '{{.Id}}', id], opts);
    for (const args of [
        ['create', '--name', `inventory-wire-w0-${OWNER}-runner`],
        ['exec', id, 'node', 'x'],
        ['image', 'inspect', PINS.runnerImage],
        ['stop', '--time', '5', '3'.repeat(64)],
    ])
        assert.throws(() => assertCommand(cap, '/usr/local/bin/docker', [...prefix, ...args], opts));
    now = 2100;
    assert.throws(() => assertCommand(cap, '/usr/local/bin/docker', [...prefix, 'rm', id], opts));
});
test('positive resource predicate rejects stale/provenance values and never sums shared free space', async () => {
    const f = fixture();
    await run(f);
    const ctx = f.context(),
        probe = await f.ports.probe(ctx.anchorId, false),
        host = await f.ports.hostBacking(),
        { positiveResources } = require('./resources.cjs');
    assert(positiveResources(probe, host, ctx, 100, { requireEmpty: false }).positive);
    for (const change of [
        (p) => {
            p.volumes[0].availableBytes = '1';
        },
        (p) => {
            p.measuredAt = -3000;
        },
        (p) => {
            p.kind = 'native';
        },
        (p) => {
            p.memory.source = 'Docker.MemTotal';
        },
    ]) {
        const p = structuredClone(probe);
        change(p);
        assert.throws(() => positiveResources(p, host, ctx, 100, { requireEmpty: false }));
    }
    for (const change of [
        (h) => {
            h.openByBackend = false;
        },
        (h) => {
            h.provenance = 'caller';
        },
        (h) => {
            h.availableBytes = '1';
        },
        (h) => {
            h.socketLinkHash = 'invalid';
        },
    ]) {
        const h = structuredClone(host);
        change(h);
        assert.throws(() => positiveResources(probe, h, ctx, 100, { requireEmpty: false }));
    }
});
test('layer/control/log accounting unknown or excess prevents Mongo allocation', async () => {
    for (const extra of [
        {
            kind: 'guarded-mock',
            layersBytes: '2147483648',
            controlBytes: '1',
            logReserveBytes: '134217728',
            measuredAt: 100,
        },
        { kind: 'native', layersBytes: '0', controlBytes: '1', logReserveBytes: '134217728', measuredAt: 100 },
    ]) {
        const f = fixture();
        f.ports.accounting = async () => extra;
        const r = await run(f);
        assert.equal(r.reason, 'resource_unavailable');
        assert.equal(f.state.bodyCount, 0);
        assert.equal(r.removed.length, 3);
    }
});
test('probe ownership snapshot rejects unknown resources and changed RO mounts', async () => {
    const f = fixture();
    await run(f);
    const { validateOwnership } = require('./ownership.cjs'),
        raw = f.state.controls.get('ownership-probe.json');
    for (const change of [
        (r) => {
            r.resources[2].id = 'unknown';
        },
        (r) => {
            r.resources[2].mounts[0].readOnly = false;
        },
        (r) => {
            r.resources[0].role = 'foreign';
        },
        (r) => {
            r.resources[2].mounts[0].secret = CANARY;
        },
    ]) {
        const r = JSON.parse(raw);
        change(r);
        assert.throws(
            () => validateOwnership(JSON.stringify(r), f.record, 'probe'),
            (e) => e.code === 'ownership_invalid' && !e.message.includes(CANARY)
        );
    }
});
test('missing volume-nocopy prevents probe start and larger allocation', async () => {
    const f = fixture(),
        old = f.ports.io.execFixed;
    f.ports.io.execFixed = async (...args) => {
        const r = await old(...args);
        if (args[1][4] === 'create' && args[1].includes(`inventory-wire-w0-${OWNER}-anchor`)) {
            const meta = f.state.records.get(r.stdout);
            meta.limits.mountPlans[0].VolumeOptions.NoCopy = false;
        }
        return r;
    };
    const r = await run(f);
    assert.equal(r.status, 'failed');
    assert.equal(f.state.bodyCount, 0);
    assert(r.retained.some((x) => x.role === 'anchor'));
    noCanary(r);
});
test('payload integrity validator hashes all declared bytes and refuses drift/owner mismatch', () => {
    const { verifyPayload } = require('./payload.cjs');
    const files = {};
    for (const name of [
        'record',
        'ports',
        'controller',
        'entry',
        'resources',
        'proof',
        'probe-io',
        'ownership',
        'mongo',
        'docker',
        'payload',
        'identity',
        'export',
        'meter',
        'fixed-process',
    ])
        files['tools/wire-integration/' + name + '.cjs'] = Buffer.from('synthetic-' + name);
    const manifest = {
            owner: OWNER,
            pins: PINS,
            files: Object.fromEntries(
                Object.entries(files).map(([name, b]) => [name, { bytes: b.length, sha256: digest(b) }])
            ),
        },
        raw = JSON.stringify(manifest),
        expected = { owner: OWNER, bundleManifest: digest(Buffer.from(raw)) },
        io = { read: (n) => files[n], stat: () => ({ file: true, symlink: false, writable: false }) };
    assert.equal(verifyPayload(raw, io, expected).fileCount, 15);
    assert.throws(() => verifyPayload(raw, io, { ...expected, owner: 'other' }));
    files['tools/wire-integration/record.cjs'] = Buffer.from('bad');
    assert.throws(() => verifyPayload(raw, io, expected));
});
test('bounded allocated-block traversal rejects excess depth/entries/time and permission faults', async () => {
    const { observeUsage } = require('./resources.cjs'),
        ctx = { owner: OWNER, recordHash: HASH, anchorId: HASH, ownershipHash: HASH, kind: 'guarded-mock' };
    const f = probeIO();
    let p = '/probe-data';
    for (let n = 0; n < 17; n++) {
        p += '/d';
        f.files[p] = { dir: true, ino: BigInt(10 + n) };
    }
    await assert.rejects(observeUsage(f.io, ctx));
    const slow = probeIO();
    let time = 0;
    slow.io.now = () => (time += 1001);
    await assert.rejects(observeUsage(slow.io, ctx));
    const denied = probeIO({
        listBounded: async () => {
            throw Error(CANARY);
        },
    });
    await assert.rejects(
        observeUsage(denied.io, ctx),
        (e) => e.code === 'resource_unavailable' && !e.message.includes(CANARY)
    );
});
test('new driver telemetry captures adapter hook barrier separately from first snapshot read', async () => {
    const { EventEmitter } = require('node:events'),
        { createMongo } = require('./mongo.cjs');
    let rawClient;
    const stamp = (n) => ({ getHighBitsUnsigned: () => 0, getLowBitsUnsigned: () => n });
    class ClientSession {
        constructor() {
            this.id = { id: { _bsontype: 'Binary', sub_type: 4, length: () => 16, value: () => Buffer.alloc(16, 3) } };
            this.operationTime = stamp(6);
        }
        startTransaction() {}
    }
    class MongoClient extends EventEmitter {
        constructor() {
            super();
            rawClient = this;
        }
        connect() {
            return Promise.resolve(this);
        }
        startSession() {
            return new ClientSession();
        }
    }
    const mongo = createMongo({
            gate: { assert() {} },
            network: { run: (r, f) => f() },
            load: () => ({ MongoClient }),
        }),
        client = await mongo.connect({
            role: 'W',
            endpoint: { host: '127.0.0.1', port: 27017 },
            options: { directConnection: true, compressors: [] },
        }),
        session = client.startSession();
    session.startTransaction();
    const txn = { _bsontype: 'Long', isNegative: () => false, toString: () => '9007199254740993' };
    for (const collection of require('../wire-w0/witness.cjs').ROWS)
        rawClient.emit('commandStarted', {
            requestId: 1,
            commandName: 'find',
            command: {
                autocommit: false,
                lsid: session.id,
                txnNumber: txn,
                find: collection,
                readConcern: { level: 'snapshot', afterClusterTime: stamp(7) },
            },
        });
    rawClient.emit('commandStarted', {
        requestId: 2,
        commandName: 'commitTransaction',
        command: { autocommit: false, lsid: session.id, txnNumber: txn, writeConcern: { w: 'majority' } },
    });
    rawClient.emit('commandSucceeded', { requestId: 2, commandName: 'commitTransaction', reply: { ok: 1 } });
    mongo.telemetry.snapshot(session);
    const proof = mongo.telemetry.evidence();
    assert.equal(proof.barrierTime, '6');
    assert.equal(proof.afterClusterTime, '7');
    assert.equal(proof.reads.length, 8);
    assert.equal(proof.majorityCommit, true);
});

test('actual usage-meter implementation has no backlog and latches timeout before stopping workload', async () => {
    const { startUsageMeter } = require('./meter.cjs');
    let id = 0,
        checks = 0,
        stops = 0,
        cb;
    const pending = new Map();
    const timers = {
        setTimeout(fn) {
            const k = ++id;
            pending.set(k, fn);
            return k;
        },
        clearTimeout(k) {
            pending.delete(k);
        },
        setInterval(fn) {
            cb = fn;
            return 1;
        },
        clearInterval() {
            cb = null;
        },
    };
    let slow = false;
    const meter = await startUsageMeter({
        check: async () => {
            checks++;
            if (slow) return new Promise(() => {});
        },
        stop: async () => {
            stops++;
        },
        timers,
    });
    slow = true;
    const first = cb();
    await Promise.resolve();
    await cb();
    assert.equal(checks, 2);
    assert.equal(pending.size, 1);
    [...pending.values()][0]();
    await first;
    assert.throws(
        () => meter.assert(),
        (e) => e.code === 'usage_unknown_or_excess'
    );
    assert.equal(stops, 1);
    await meter.stop();
    assert.equal(cb, null);
});

test('actual bundle wrapper frames probe/usage/baseline outputs and keeps held/default paths silent', async () => {
    const vm = require('node:vm'),
        source = require('./build-bundle.cjs').entryWrapper();
    for (const result of [
        { schema: 'w0-probe/v1' },
        { schema: 'w0-usage/v1' },
        { status: 'baseline' },
        { status: 'held' },
        { status: 'not-run' },
        { status: 'anchor-ended' },
    ]) {
        let out = '';
        const process = {
            argv: [],
            stdout: {
                write: (x) => {
                    out += x;
                },
            },
        };
        vm.runInNewContext(source, { require: () => ({ cli: () => result }), process });
        await new Promise(setImmediate);
        if (result.status === 'held') {
            assert.equal(process.exitCode, 78);
            assert.equal(out, '');
        } else if (['not-run', 'anchor-ended'].includes(result.status)) assert.equal(out, '');
        else {
            assert.equal(out.at(-1), '\n');
            assert.deepEqual(JSON.parse(out), result);
        }
    }
});

function exportIO() {
    let mode = 0o700,
        symlink = false;
    const files = new Map(),
        events = [];
    return {
        files,
        events,
        setMode: (v) => {
            mode = v;
        },
        setSymlink: (v) => {
            symlink = v;
        },
        io: {
            directory: async () => ({ mode, symlink }),
            names: async () => [...files.keys()],
            stat: async (n) => ({
                file: true,
                symlink: false,
                mode: files.get(n).mode,
                bytes: Buffer.byteLength(files.get(n).raw),
            }),
            read: async (n) => files.get(n).raw,
            writeExclusive: async (n, b, m) => {
                assert(!files.has(n));
                files.set(n, { raw: b.toString(), mode: m });
                events.push({ op: 'new-copy', name: n, mode: m });
            },
            sync: async () => {},
            freeze: async (m) => {
                mode = m;
                events.push({ op: 'freeze-version-only', mode: m });
            },
        },
    };
}
test('version exports new closed nonsecret copies; published versions cannot be mutated', async () => {
    const f = fixture();
    await run(f);
    const { freezeExport, validateFrozenExport } = require('./export.cjs'),
        p = exportIO(),
        args = {
            record: f.record,
            phase: 'probe',
            rawRecord: f.input.raw,
            approval: JSON.stringify({
                schema: 'w0-coordinator-permit/v1',
                approvedBy: '01a0e625-deaa-7792-8930-c8649c432096',
                approvalReference: OWNER,
                recordHash: f.record.recordHash,
                owner: OWNER,
                bundleManifest: HASH,
                hostFiles: f.record.hostFiles,
            }),
            ownership: f.state.controls.get('ownership-probe.json'),
        };
    await freezeExport(p.io, args);
    assert.equal(p.files.size, 4);
    assert(p.events.filter((e) => e.op === 'new-copy').every((e) => e.mode === 0o444));
    const count = p.events.length;
    await assert.rejects(freezeExport(p.io, args));
    assert.equal(p.events.length, count);
    await validateFrozenExport(p.io, f.record, 'probe');
    for (const mutate of [
        () => {
            p.setMode(0o700);
        },
        () => {
            p.setMode(0o555);
            p.setSymlink(true);
        },
        () => {
            p.setSymlink(false);
            p.files.get('record.json').mode = 0o600;
        },
        () => {
            p.files.get('record.json').mode = 0o444;
            p.files.get('record.json').raw = '{}';
        },
    ]) {
        mutate();
        await assert.rejects(validateFrozenExport(p.io, f.record, 'probe'));
    }
    const q = exportIO();
    await assert.rejects(
        freezeExport(q.io, { ...args, approval: JSON.stringify({ ...JSON.parse(args.approval), TOKEN: CANARY }) }),
        (e) => e.code === 'export_invalid' && !e.message.includes(CANARY)
    );
    assert.equal(q.events.length, 0);
});
test('identity observations reject nonroot/groups/capability/mapping and read-denial drift', async () => {
    const { parseIdentity, observeIdentity } = require('./identity.cjs');
    const status =
        'Uid: 0 0 0 0\nGid: 0 0 0 0\nGroups: 0\nCapEff: 0000000000000000\nCapPrm: 0000000000000000\nCapBnd: 0000000000000000\nNoNewPrivs: 1\n';
    for (const bad of [
        status.replace('Uid: 0 0 0 0', 'Uid: 1000 1000 1000 1000'),
        status.replace('Groups: 0', 'Groups: 1'),
        status.replace('CapEff: 0000000000000000', 'CapEff: 0000000000000001'),
    ])
        assert.throws(() => parseIdentity(bad, '0 0 4294967295', '0 0 4294967295', '/usr/local/bin/node', 'v22.0.0'));
    await assert.rejects(
        observeIdentity({
            identity: () => ({ uid: 0, gid: 0, executable: '/usr/local/bin/node', version: 'v22.0.0' }),
            readText: async () => {
                throw Error(CANARY);
            },
        }),
        (e) => e.code === 'identity_unavailable' && !e.message.includes(CANARY)
    );
});

test('all three proposed roots are RO with explicit UID and no privileged fallback', async () => {
    const f = fixture();
    await run(f);
    const creates = f.state.calls.filter((c) => c.op === 'docker' && c.args[4] === 'create');
    assert.equal(creates.length, 3);
    for (const c of creates) {
        assert(c.args.includes('--read-only'));
        assert(c.args.includes('0:0'));
        assert(!c.args.includes('--privileged'));
        assert(!c.args.includes('--pid=host'));
    }
    assert(creates.find((c) => c.args.includes(`inventory-wire-w0-${OWNER}-mongo`)).args.includes('--nounixsocket'));
});

test('actual probe producer/consumer roundtrip carries lstat uid/gid/mode in both phases', async () => {
    const { observeProbe, positiveResources } = require('./resources.cjs'),
        hash = HASH,
        ctx = {
            owner: OWNER,
            recordHash: hash,
            bundleManifest: hash,
            anchorId: hash,
            ownershipHash: hash,
            kind: 'guarded-mock',
        };
    const host = {
        kind: ctx.kind,
        socket: SOCKET,
        socketLinkHash: hash,
        daemonPidHash: hash,
        provenance: 'settings.DataFolder+active-backend-file+socket-lsof',
        backingPathHash: hash,
        settingsHash: hash,
        openByBackend: true,
        availableBytes: '20000000000',
        measuredAt: 100,
    };
    for (const empty of [true, false])
        for (const observedMode of [0o755n, 0o700n]) {
            const input = probeIO(),
                lstat = input.io.lstat;
            input.io.lstat = async (path) => ({ ...(await lstat(path)), mode: observedMode });
            const actual = await observeProbe(input.io, ctx, { empty });
            for (const volume of actual.volumes) {
                const stat = await input.io.lstat(volume.path);
                assert.equal(volume.uid, Number(stat.uid));
                assert.equal(volume.gid, Number(stat.gid));
                assert.equal(volume.mode, (stat.mode & 0o777n).toString(8));
            }
            assert.equal(positiveResources(actual, host, ctx, 100, { requireEmpty: empty }).positive, true);
            for (const index of [0, 1])
                for (const [field, bad] of [
                    ['uid', 1],
                    ['gid', 1],
                    ['mode', '777'],
                ]) {
                    const removed = structuredClone(actual);
                    delete removed.volumes[index][field];
                    assert.throws(
                        () => positiveResources(removed, host, ctx, 100, { requireEmpty: empty }),
                        (e) => e.code === 'resource_unavailable'
                    );
                    const invalid = structuredClone(actual);
                    invalid.volumes[index][field] = bad;
                    assert.throws(
                        () => positiveResources(invalid, host, ctx, 100, { requireEmpty: empty }),
                        (e) => e.code === 'resource_unavailable'
                    );
                }
        }
});
