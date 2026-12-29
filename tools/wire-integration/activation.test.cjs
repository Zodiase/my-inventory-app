'use strict';
// Source-policy controls only: all registry/native access is intercepted in a VM.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '../..');
const owner = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const registry = '/private/tmp/inventory-wire-w0-approval';
const bundle = '/private/tmp/inventory-wire-w0-bundle-' + owner;
const virtualRoot = '/VM_SOURCE_ONLY';
const canary = 'NEVER_LOG_PRIVATE_CANARY';
const hash = (b) => crypto.createHash('sha256').update(b).digest('hex');
const sources = new Map();
// Real reads are limited to this test's reviewed source tree, never registry or runtime.
for (const folder of ['wire-integration', 'wire-native', 'wire-host', 'wire-w0', 'wire-codec']) {
    for (const n of fs.readdirSync(path.join(root, 'tools', folder))) {
        if (n.endsWith('.cjs') && !n.endsWith('.test.cjs')) {
            const name = 'tools/' + folder + '/' + n;
            sources.set(name, fs.readFileSync(path.join(root, name)));
        }
    }
}
function fixture(change = () => {}) {
    const state = { now: 100, reads: [], imports: [], denied: [], missing: false, fileModes: new Map() };
    const files = new Map();
    const payload = Object.fromEntries(
        [...sources]
            .filter(([n]) => !n.endsWith('/build-bundle.cjs'))
            .map(([n, b]) => [n, { bytes: b.length, sha256: hash(b) }])
    );
    const hostFiles = Object.fromEntries(Object.entries(payload).map(([n, m]) => [n, m.sha256]));
    // Read only the pure pinned config in the isolated loader below.
    const configText = sources.get('tools/wire-w0/config.cjs').toString();
    const configModule = { exports: {} };
    vm.runInNewContext(configText, {
        module: configModule,
        exports: configModule.exports,
        require(name) {
            throw Error('Unexpected config dependency: ' + name);
        },
    });
    const pins = configModule.exports.PINS;
    const manifest = JSON.stringify({ owner, pins, files: payload });
    const record = {
        schema: 'w0-external/v1',
        owner,
        sourceBase: '9ea56d51c70834d9617eefaedd8f3cf56ce250ce',
        hostFiles,
        bundleManifest: hash(manifest),
        pins,
        startsAt: 0,
        endsAt: 1000,
        cleanupEndsAt: 2000,
        purpose: 'W0_NO_FAULT_ONLY',
    };
    const permit = {
        schema: 'w0-coordinator-permit/v1',
        approvedBy: '01a0e625-deaa-7792-8930-c8649c432096',
        // Toy UUID in memory only; not the source instruction or an execution authorization.
        approvalReference: '00000000-0000-7000-8000-000000000001',
        recordHash: '',
        owner,
        bundleManifest: record.bundleManifest,
        hostFiles: { ...hostFiles },
    };
    const edits = { record, permit, state, files, payload, manifest, hostFiles };
    change(edits);
    const raw = JSON.stringify(record);
    if (!permit.recordHash) permit.recordHash = hash(raw);
    const put = (p, b, mode = 0o444) => files.set(p, { bytes: Buffer.from(b), mode });
    put(registry + '/record.json', raw, 0o600);
    put(registry + '/approval.json', JSON.stringify(permit), 0o600);
    put('/control/record.json', raw);
    put('/control/approval.json', JSON.stringify(permit));
    put('/control/ownership-probe.json', '{}');
    const ready = {
        schema: 'w0-export/v1',
        owner,
        recordHash: hash(raw),
        bundleManifest: record.bundleManifest,
        phase: 'probe',
        files: Object.fromEntries(
            ['approval.json', 'record.json', 'ownership-probe.json'].map((n) => [
                n,
                hash(files.get('/control/' + n).bytes),
            ])
        ),
    };
    put('/control/ready.json', JSON.stringify(ready));
    put(bundle + '/manifest.json', manifest);
    put('/fixture/manifest.json', manifest);
    for (const [n, b] of sources) {
        put(bundle + '/' + n, b);
        put('/fixture/' + n, b);
        put(virtualRoot + '/' + n, b);
    }
    if (state.afterFiles) state.afterFiles(files);
    const fakeFS = new Proxy(
        {
            lstatSync(p) {
                state.reads.push(p);
                if (state.missing || (!files.has(p) && ![registry, '/control'].includes(p))) throw Error('VM_MISSING');
                const f = files.get(p);
                return {
                    isDirectory: () => !f,
                    isFile: () => !!f,
                    isSymbolicLink: () => state.symlink === p,
                    size: f?.bytes.length ?? 0,
                    mode: state.fileModes.get(p) ?? f?.mode ?? (p === registry ? 0o700 : 0o555),
                };
            },
            readFileSync(p, encoding) {
                state.reads.push(p);
                if (!files.has(p)) throw Error('VM_MISSING');
                return encoding ? files.get(p).bytes.toString(encoding) : files.get(p).bytes;
            },
            readdirSync(p) {
                state.reads.push(p);
                assert.equal(p, '/control');
                return [...files.keys()].filter((n) => n.startsWith('/control/')).map((n) => n.slice(9));
            },
        },
        {
            get(target, name) {
                if (!Object.hasOwn(target, name)) throw Error('VM_FS_OPERATION_DENIED');
                return target[name];
            },
        }
    );
    const cache = new Map();
    function load(name) {
        if (cache.has(name)) return cache.get(name).exports;
        assert(sources.has(name), 'Only reviewed source files may load');
        const m = { exports: {} };
        cache.set(name, m);
        const resolve = (request) => {
            state.imports.push(request);
            if (request === 'node:crypto') return crypto;
            if (request === 'node:path') return path;
            if (request === 'node:util') return { TextDecoder: require('node:util').TextDecoder };
            if (request === 'node:fs') {
                state.fsLoads = (state.fsLoads ?? 0) + 1;
                return fakeFS;
            }
            if (request.startsWith('.')) {
                const target = path.posix.normalize(path.posix.join(path.posix.dirname(name), request));
                return load(target);
            }
            state.denied.push(request);
            throw Error('VM_NATIVE_MODULE_DENIED');
        };
        vm.runInNewContext(
            sources.get(name).toString(),
            {
                module: m,
                exports: m.exports,
                require: resolve,
                __dirname: virtualRoot + '/' + path.posix.dirname(name),
                Buffer,
                Date: { now: () => state.now },
                process: { env: { W0_APPROVED: 'true', SECRET: canary } },
            },
            { timeout: 1000 }
        );
        return m.exports;
    }
    return { state, files, load, authority: () => load('tools/wire-integration/record.cjs').nativeAuthority() };
}
function rejected(change, code) {
    const f = fixture(change);
    assert.throws(f.authority, (e) => {
        assert(!String(e).includes(canary));
        return !code || e.code === code;
    });
    assert.equal(f.state.denied.length, 0);
}
test('actual policy is enabled; historical gate remains null; importing modules performs no IO', async () => {
    const f = fixture();
    const record = f.load('tools/wire-integration/record.cjs');
    assert.equal(record.ACTIVE_APPROVAL.schema, 'reviewed-w0-policy/v1');
    assert.equal(f.load('tools/wire-native/gate.cjs').ACTIVE_W0_CONTRACT, null);
    for (const n of sources.keys()) f.load(n);
    assert.equal(f.state.reads.length, 0);
    assert.equal(f.state.fsLoads ?? 0, 0);
    assert.equal((await f.load('tools/wire-integration/controller.cjs').createController().run()).status, 'not-run');
    assert.equal((await f.load('tools/wire-integration/entry.cjs').cli()).status, 'not-run');
    assert.equal(f.load('tools/wire-integration/build-bundle.cjs').buildBundle().status, 'not-built');
    assert.equal(f.state.reads.length, 0);
    assert.equal(f.state.fsLoads ?? 0, 0);
});
test('missing registry denies in fake FS without native fallthrough', () =>
    rejected(({ state }) => {
        state.missing = true;
    }));
for (const [label, edit, code] of [
    [
        'forged record hash',
        ({ permit }) => {
            permit.recordHash = '0'.repeat(64);
        },
        'approval_invalid',
    ],
    [
        'wrong issuer',
        ({ permit }) => {
            permit.approvedBy = 'other';
        },
        'approval_invalid',
    ],
    [
        'non-UUID provenance',
        ({ permit }) => {
            permit.approvalReference = canary;
        },
        'approval_invalid',
    ],
    [
        'extra permit field',
        ({ permit }) => {
            permit.token = canary;
        },
        'approval_invalid',
    ],
    [
        'owner mismatch',
        ({ permit }) => {
            permit.owner = 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee';
        },
        'record_mismatch',
    ],
    [
        'source ancestry mismatch',
        ({ record }) => {
            record.sourceBase = '0'.repeat(40);
        },
        'record_mismatch',
    ],
    [
        'source hash mismatch',
        ({ permit }) => {
            permit.hostFiles['tools/wire-integration/record.cjs'] = '0'.repeat(64);
        },
        'record_source_mismatch',
    ],
    [
        'source key mismatch',
        ({ permit }) => {
            delete permit.hostFiles['tools/wire-integration/record.cjs'];
        },
        'record_source_mismatch',
    ],
    [
        'bundle mismatch',
        ({ permit }) => {
            permit.bundleManifest = '0'.repeat(64);
        },
        'record_mismatch',
    ],
    [
        'wrong pin',
        ({ record }) => {
            record.pins = { ...record.pins, driver: '0'.repeat(64) };
        },
        'record_mismatch',
    ],
    [
        'stale lease',
        ({ state }) => {
            state.now = 1001;
        },
        'record_lease',
    ],
    [
        'not-yet-valid lease',
        ({ record }) => {
            record.startsAt = 101;
        },
        'record_lease',
    ],
    [
        'unbounded run',
        ({ record }) => {
            record.endsAt = 600001;
            record.cleanupEndsAt = 600002;
        },
        'record_lease',
    ],
    [
        'unbounded cleanup',
        ({ record }) => {
            record.cleanupEndsAt = 121001;
        },
        'record_lease',
    ],
    [
        'registry mode',
        ({ state }) => {
            state.fileModes.set(registry, 0o755);
        },
        'approval_invalid',
    ],
    [
        'registry symlink',
        ({ state }) => {
            state.symlink = registry;
        },
        'approval_invalid',
    ],
    [
        'writable permit',
        ({ state }) => {
            state.fileModes.set(registry + '/approval.json', 0o666);
        },
        'approval_invalid',
    ],
    [
        'payload corruption',
        ({ state }) => {
            state.afterFiles = (files) => {
                files.get(bundle + '/tools/wire-integration/record.cjs').bytes = Buffer.from(canary);
            };
        },
        'payload_invalid',
    ],
    [
        'payload writable',
        ({ state }) => {
            state.fileModes.set(bundle + '/tools/wire-integration/record.cjs', 0o644);
        },
        'payload_invalid',
    ],
    [
        'host source drift',
        ({ state }) => {
            state.afterFiles = (files) => {
                files.get(virtualRoot + '/tools/wire-integration/record.cjs').bytes = Buffer.from(canary);
            };
        },
        'approval_source_drift',
    ],
])
    test(label + ' rejected before any native module', () => rejected(edit, code));
test('positive host metadata capability and finite captured cleanup use fake registry only', () => {
    const f = fixture(),
        record = f.load('tools/wire-integration/record.cjs'),
        cap = f.authority();
    assert.equal(cap.owner, owner);
    assert.equal(cap.surface, 'host');
    record.assertNative(cap);
    assert.equal(cap.rawRecord.includes(canary), false);
    cap.capture('1'.repeat(64));
    f.state.now = 1001;
    assert.throws(cap.assertRun, (e) => e.code === 'lease_expired');
    cap.enterCleanup();
    cap.assertCleanupTarget('1'.repeat(64));
    assert.throws(() => cap.capture('2'.repeat(64)));
    assert.throws(() => cap.assertCleanupTarget('2'.repeat(64)));
    f.state.now = 2001;
    assert.throws(() => cap.assertCleanupTarget('1'.repeat(64)));
    assert.equal(f.state.denied.length, 0);
});
test('positive immutable entry metadata path validates ready hashes without loading native IO', () => {
    const f = fixture();
    const cap = f.load('tools/wire-integration/record.cjs').nativeAuthority('entry');
    assert.equal(cap.surface, 'entry');
    assert.equal(f.state.denied.length, 0);
});
test('invalid entry publication hash rejects', () => {
    const f = fixture(({ state }) => {
        state.afterFiles = (files) => {
            files.get('/control/ownership-probe.json').bytes = Buffer.from(canary);
        };
    });
    assert.throws(
        () => f.load('tools/wire-integration/record.cjs').nativeAuthority('entry'),
        (e) => e.code === 'export_invalid'
    );
    assert.equal(f.state.denied.length, 0);
});
test('unregistered copied/forged/cross-VM capabilities cannot load native IO factories', () => {
    const f = fixture(),
        cap = f.authority(),
        other = fixture();
    const before = f.state.fsLoads;
    for (const bad of [{ mock: false, assert() {} }, { ...cap }, other.authority()]) {
        assert.throws(
            () => f.load('tools/wire-integration/ports.cjs').createNativePorts(bad),
            (e) => e.code === 'native_fallthrough'
        );
        assert.throws(
            () => f.load('tools/wire-integration/probe-io.cjs').createProbeIO(bad),
            (e) => e.code === 'native_fallthrough'
        );
    }
    assert.equal(f.state.fsLoads, before);
    assert.equal(f.state.denied.length, 0);
});
test('host and entry native factories are intercepted even with positive VM capability', () => {
    const f = fixture(),
        cap = f.authority();
    assert.throws(() => f.load('tools/wire-integration/ports.cjs').createNativePorts(cap), /VM_NATIVE_MODULE_DENIED/);
    assert.deepEqual(f.state.denied, ['node:fs/promises']);
    const e = fixture(),
        entryCap = e.load('tools/wire-integration/record.cjs').nativeAuthority('entry');
    assert.throws(
        () => e.load('tools/wire-integration/probe-io.cjs').createProbeIO(entryCap),
        /VM_NATIVE_MODULE_DENIED/
    );
    assert.deepEqual(e.state.denied, ['node:fs/promises']);
});
