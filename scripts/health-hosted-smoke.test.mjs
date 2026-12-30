import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { test } from 'node:test';

import {
    cleanupMembers,
    createWireReader,
    fixedChildEnvironment,
    observeCleanupMembers,
    rawRequest,
    readProcStat,
    readTcpTable,
    revalidateCleanupMember,
    runHostedSmoke,
    selectListeners,
    terminateOwnedLaunch,
    validateInvocation,
    verifyCheckout,
    verifyConnected,
    wireCases,
} from './health-hosted-smoke.mjs';

/** @typedef {Parameters<typeof verifyCheckout>[1]} Checkout */
/** @typedef {Parameters<typeof selectListeners>[0]} Snapshot */
/** @typedef {Parameters<typeof selectListeners>[1]} OwnedProcess */
/** @typedef {Parameters<typeof rawRequest>[0]} WireCase */
/** @typedef {Parameters<typeof runHostedSmoke>[1]} Ports */
const workspace = '/home/runner/work/my-inventory-app/my-inventory-app';
const app = workspace + '/meteor-app';
const temp = '/home/runner/work/_temp/synthetic-health-test';
const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const revision = 'c'.repeat(40);
/** @param {() => unknown} fn @param {string} phase */
const phaseThrows = (fn, phase) => assert.throws(fn, { message: phase });
const identityEnv = () => ({
    CI: 'true',
    GITHUB_ACTIONS: 'true',
    RUNNER_ENVIRONMENT: 'github-hosted',
    RUNNER_OS: 'Linux',
    GITHUB_REPOSITORY: 'Zodiase/my-inventory-app',
    GITHUB_WORKFLOW: 'App Tests',
    GITHUB_JOB: 'health-wire-smoke',
    GITHUB_WORKSPACE: workspace,
    GITHUB_EVENT_NAME: 'pull_request',
    GITHUB_REF: 'refs/pull/5/merge',
    GITHUB_SHA: revision,
    GITHUB_RUN_ID: '104',
    GITHUB_RUN_ATTEMPT: '1',
    RUNNER_TEMP: '/home/runner/work/_temp',
    HOME: '/home/runner',
    METEOR_VERSION: '3.4.1',
    HEALTH_SMOKE_LANE: 'owned-health-wire-v1',
    HEALTH_SMOKE_HEAD: head,
    HEALTH_SMOKE_BASE: base,
    HEALTH_SMOKE_REVISION: revision,
});
const invocation = () => ({ env: identityEnv(), platform: 'linux', arch: 'x64', argv: [] });
/** @returns {Checkout} */
const checkout = () => ({
    working: workspace,
    root: workspace,
    revision,
    parents: [base, head],
    tracked: '',
    other: '',
    release: 'METEOR@3.4.1\n',
});

/** @type {OwnedProcess} */
const root = {
    pid: 31,
    ppid: 11,
    group: 31,
    session: 31,
    started: '410',
    uid: 1001,
    state: 'S',
    namespace: 'net:[72]',
    cwd: app,
};
/** @type {OwnedProcess} */
const worker = {
    ...root,
    pid: 32,
    ppid: 31,
    started: '450',
    bundleEntry: temp + '/meteor-local/build/main.js',
    cwd: temp + '/meteor-local/build/programs/server',
};
const sampleListener = {
    family: 4,
    local: '0100007F:0BB8',
    remote: '00000000:0000',
    state: '0A',
    uid: 1001,
    inode: '128',
};
const accepted = { ...sampleListener, remote: '0100007F:B798', state: '01', inode: '129' };
const backend = { ...sampleListener, local: '0100007F:0C83', inode: '131' };
const connected = { remoteAddress: '127.0.0.1', localAddress: '127.0.0.1', remotePort: 3000, localPort: 47000 };
/** @param {{ tcp?: Snapshot['tcp'], owners?: [string, number[]][], processes?: OwnedProcess[] }} [input] @returns {Snapshot} */
const snapshot = ({
    tcp = [sampleListener, accepted, backend],
    owners = [
        ['128', [31]],
        ['129', [31]],
        ['131', [32]],
    ],
    processes = [root, worker],
} = {}) => ({
    tcp,
    owners: new Map(owners),
    processes: new Map(processes.map((entry) => [entry.pid, entry])),
});

test('hosted health: canonical workflow identity and invalid entry before any effect', async () => {
    const env = identityEnv();
    assert.deepEqual(validateInvocation(env, 'linux', 'x64', []), {
        revision,
        head,
        base,
        event: 'pull_request',
        run: '104',
        attempt: '1',
    });
    const push = {
        ...env,
        GITHUB_EVENT_NAME: 'push',
        GITHUB_REF: 'refs/heads/master',
        HEALTH_SMOKE_HEAD: revision,
        HEALTH_SMOKE_BASE: '',
    };
    assert.equal(validateInvocation(push, 'linux', 'x64', []).event, 'push');
    for (const bad of [
        { GITHUB_RUN_ATTEMPT: '00' },
        { GITHUB_REF: 'refs/heads/master' },
        { HEALTH_SMOKE_HEAD: 'A'.repeat(40) },
        { GITHUB_WORKSPACE: workspace + '/' },
        { GITHUB_JOB: 'app-e2e' },
        { GITHUB_EVENT_NAME: 'pull_request_target' },
        { HEALTH_SMOKE_REVISION: head },
        { RUNNER_ENVIRONMENT: 'self-hosted' },
    ])
        phaseThrows(() => validateInvocation({ ...env, ...bad }, 'linux', 'x64', []), 'invocation');
    phaseThrows(() => validateInvocation(env, 'linux', 'x64', ['--port=3000']), 'invocation');
    /** @type {string[]} */
    const effects = [];
    assert.equal(
        await runHostedSmoke(
            { ...invocation(), platform: 'darwin' },
            new Proxy(
                { ...fixture().ports, log: (label) => effects.push(label) },
                {
                    get(target, key) {
                        if (key !== 'log') assert.fail('effect before validated entry');
                        return target.log;
                    },
                }
            )
        ),
        false
    );
    assert.deepEqual(effects, ['health-wire-fail invocation']);
});

test('hosted health: rejects inherited target and sensitive overrides and builds a fixed allowlist', () => {
    for (const key of [
        'MONGO_URL',
        'MONGO_OPLOG_URL',
        'NAS_MONGO_URL',
        'HTTP_PROXY',
        'https_proxy',
        'METEOR_SETTINGS',
        'ROOT_URL',
        'PORT',
        'BIND_IP',
        'PLAYWRIGHT_APP_PORT',
        'NODE_OPTIONS',
        'INVENTORY_SEARCH_INDEX',
        'INVENTORY_AGENT_TOKEN',
        'E2E_RESET_DATABASE',
        'HEALTH_SMOKE_TARGET',
    ])
        phaseThrows(() => validateInvocation({ ...identityEnv(), [key]: '' }, 'linux', 'x64', []), 'invocation');
    const child = fixedChildEnvironment(temp);
    assert.deepEqual(Object.keys(child), [
        'HOME',
        'PATH',
        'LANG',
        'TMPDIR',
        'METEOR_LOCAL_DIR',
        'INVENTORY_SEARCH_URL',
        'INVENTORY_SEARCH_API_KEY',
        'INVENTORY_SEARCH_INDEX',
    ]);
    assert.equal(child.METEOR_LOCAL_DIR, temp + '/meteor-local');
    assert.equal(child.INVENTORY_SEARCH_URL, 'http://127.0.0.1:7700');
    assert.equal(child.INVENTORY_SEARCH_INDEX, 'inventory_health_wire_smoke');
});

test('hosted health: checks real checkout facts and ordered parents before launch', () => {
    const identity = validateInvocation(identityEnv(), 'linux', 'x64', []);
    verifyCheckout(identity, checkout());
    for (const bad of [
        { working: '/unrelated' },
        { revision: head },
        { tracked: ' M synthetic' },
        { other: 'unknown\n' },
        { parents: [head, base] },
        { parents: [base] },
        { release: 'METEOR@3.5.0\n' },
    ])
        phaseThrows(() => verifyCheckout(identity, { ...checkout(), ...bad }), 'checkout');
});

test('hosted health: parses bounded IPv4 and IPv6 kernel TCP shapes', () => {
    const header = ' sl local_address rem_address st tx_queue rx_queue tr tm->when retrnsmt uid timeout inode\n';
    /** @param {string} local @param {string} far @param {string} state */
    const line = (local, far, state) =>
        ` 0: ${local} ${far} ${state} 00000000:00000000 00:00000000 00000000 1001 0 128\n`;
    assert.deepEqual(readTcpTable(header + line(sampleListener.local, sampleListener.remote, '0A'), 4), [
        sampleListener,
    ]);
    const local6 = '00000000000000000000000000000000:0BB8';
    const remote6 = local6.replace('0BB8', '0000');
    assert.equal(
        readTcpTable(header.replace('rem_address', 'remote_address') + line(local6, remote6, '0A'), 6)[0].family,
        6
    );
    phaseThrows(() => readTcpTable(header + line(local6, remote6, '0A'), 4), 'ownership');
    phaseThrows(() => readTcpTable('unknown header\n', 4), 'ownership');
    phaseThrows(
        () => readTcpTable(header + line(sampleListener.local, sampleListener.remote, '0A').repeat(1025), 4),
        'ownership'
    );
});

test('hosted health: process stat uses the final parenthesis and canonical PID identity', () => {
    const fields = ['11', '31', '31', ...Array(15).fill('0'), '410', '0', '0'];
    assert.deepEqual(readProcStat('31 (odd ) process) S ' + fields.join(' ')), {
        pid: 31,
        ppid: 11,
        group: 31,
        session: 31,
        started: '410',
        state: 'S',
    });
    phaseThrows(() => readProcStat('31 (truncated) S 11'), 'ownership');
});

test('hosted health: exact listener rejects shared, replaced, wildcard and unowned holders', () => {
    const prior = selectListeners(snapshot(), root, app, temp);
    assert.deepEqual(prior, { front: { inode: '128', owner: root }, backend: { inode: '131', owner: worker } });
    const changed = { ...worker, started: '451' };
    for (const newer of [
        snapshot({ owners: [['128', [32, 40]]] }),
        snapshot({ tcp: [{ ...sampleListener, local: '00000000:0BB8' }] }),
        snapshot({ processes: [root, { ...worker, ppid: 43 }] }),
        snapshot({ processes: [root, { ...worker, cwd: '/unrelated' }] }),
        snapshot({ processes: [root, { ...worker, namespace: 'net:[99]' }] }),
        snapshot({ processes: [root, changed] }),
        snapshot({ tcp: [] }),
    ])
        phaseThrows(() => selectListeners(newer, root, app, temp, prior), 'ownership');
    assert.equal(selectListeners(snapshot({ owners: [] }), root, app, temp), undefined);
});

test('hosted health: socket proof requires exact reversed tuple and same server owner', () => {
    const listener = selectListeners(snapshot(), root, app, temp);
    assert.ok(listener);
    assert.equal(verifyConnected(snapshot(), listener.front, connected), '129');
    assert.equal(verifyConnected(snapshot({ tcp: [sampleListener] }), listener.front, connected), undefined);
    assert.equal(verifyConnected(snapshot({ owners: [['128', [31]]] }), listener.front, connected), undefined);
    phaseThrows(() => verifyConnected(snapshot({ owners: [['129', [32]]] }), listener.front, connected), 'ownership');
    phaseThrows(
        () => verifyConnected(snapshot(), listener.front, { ...connected, remoteAddress: '192.0.2.2' }),
        'ownership'
    );
});

/** @param {WireCase} item */
const frame = (item) =>
    Buffer.from(
        `HTTP/1.1 ${item.status} Fixed reason\r\nContent-Type: text/plain; charset=utf-8\r\nCache-Control: no-store\r\nContent-Length: ${Buffer.byteLength(item.body)}\r\n` +
            (item.status === 405 ? 'Allow: GET, HEAD\r\n' : '') +
            '\r\n' +
            (item.method === 'HEAD' ? '' : item.body)
    );

test('hosted health: all seven raw origin-form and response oracles', () => {
    assert.deepEqual(
        wireCases.map((item) => [item.method, item.target, item.status]),
        [
            ['GET', '/livez', 200],
            ['HEAD', '/livez', 200],
            ['GET', '/readyz', 200],
            ['HEAD', '/readyz', 200],
            ['POST', '/readyz', 405],
            ['POST', '/readyz?probe=1', 404],
            ['HEAD', '/livez/', 404],
        ]
    );
    for (const item of wireCases) {
        const request = rawRequest(item);
        assert.equal(request.startsWith(`${item.method} ${item.target} HTTP/1.1\r\n`), true);
        assert.match(request, /Host: 127\.0\.0\.1:3000\r\nConnection: close\r\n/u);
        assert.equal(request.includes('Content-Length: 0'), item.method === 'POST');
        const reader = createWireReader(item);
        const bytes = frame(item);
        for (const byte of bytes) reader.add(Buffer.from([byte]));
        reader.finish();
    }
    phaseThrows(() => rawRequest({ ...wireCases[0], target: '/other' }), 'wire');
});

test('hosted health: malformed wire, bounded capture and unsolicited HEAD body fail closed', () => {
    const item = wireCases[0];
    const normal = frame(item).toString();
    const cases = [
        normal.replace('200', '302'),
        normal.replace('text/plain', 'text/html'),
        normal.replace('Content-Length: 3', 'Content-Length: 03'),
        normal.replace('Cache-Control: no-store', 'Cache-Control: no-store\r\nCache-Control: no-store'),
        normal.replace('Content-Length: 3', 'Content-Length: 3\r\nTransfer-Encoding: chunked'),
        normal.replace('Content-Length: 3', 'Content-Length: 3\r\nContent-Encoding: gzip'),
        normal.replace('Content-Length: 3', 'Content-Length: 3\r\nLocation: /other'),
        normal.replace('Content-Length: 3', 'Content-Length: 3\r\nAllow: GET, HEAD'),
        normal.slice(0, -1),
        normal.split('\r\n\r\n')[0],
        normal + 'x'.repeat(65),
        'x'.repeat(8196),
    ];
    for (const contents of cases) {
        const reader = createWireReader(item);
        phaseThrows(() => {
            reader.add(Buffer.from(contents));
            reader.finish();
        }, 'wire');
    }
    const headItem = wireCases[1];
    const unexpected = createWireReader(headItem);
    unexpected.add(Buffer.concat([frame(headItem), Buffer.from('ok\n')]));
    phaseThrows(() => unexpected.finish(), 'wire');
});

/** @param {Partial<Ports>} [overrides] */
function fixture(overrides = {}) {
    let time = 0;
    let launches = 0;
    let connects = 0;
    let cleanups = 0;
    let removals = 0;
    /** @type {{ request: string, time: number }[]} */
    const sends = [];
    /** @type {string[]} */
    const logs = [];
    /** @type {Ports} */
    const ports = {
        now: () => time,
        async pause(ms) {
            time += ms;
        },
        checkout,
        reserve: () => temp,
        tcp: () => [],
        spawn(owned, cwd) {
            assert.equal(owned, temp);
            assert.equal(cwd, app);
            launches++;
            return {};
        },
        root: () => root,
        record(owned, meta, owner) {
            assert.equal(owned, temp);
            assert.equal(meta.revision, revision);
            assert.strictEqual(owner, root);
        },
        snapshot: () => snapshot(),
        async connect() {
            const index = connects++;
            return {
                ...connected,
                close() {},
                async exchange(request, reader) {
                    const item = wireCases[index];
                    sends.push({ request, time });
                    assert.equal(request, rawRequest(item));
                    reader.add(frame(item));
                    reader.finish();
                },
            };
        },
        async cleanup() {
            cleanups++;
        },
        release() {},
        remove() {
            removals++;
        },
        log(label) {
            logs.push(label);
        },
        ...overrides,
    };
    return {
        ports,
        sends,
        logs,
        counts: () => ({ launches, connects, cleanups, removals }),
        /** @param {number} ms */
        advance(ms) {
            time += ms;
        },
    };
}

test('hosted health: proxy-only, wrong backend, swapped backend or front owner sends zero bytes', async () => {
    const badInitial = [
        snapshot({ tcp: [sampleListener, accepted] }),
        snapshot({ tcp: [sampleListener, accepted, { ...backend, local: '0100007F:0C84' }] }),
        snapshot({ tcp: [sampleListener, accepted, { ...backend, local: '00000000:0C83' }] }),
        snapshot({ processes: [root, { ...worker, bundleEntry: temp + '/other/main.js' }] }),
        snapshot({
            owners: [
                ['128', [32]],
                ['129', [32]],
                ['131', [31]],
            ],
        }),
    ];
    for (const state of badInitial) {
        const fake = fixture({ snapshot: () => state });
        assert.equal(await runHostedSmoke(invocation(), fake.ports), false);
        assert.deepEqual(fake.sends, []);
        assert.equal(fake.counts().connects, 0);
    }
    for (const swapped of [
        snapshot({ processes: [root, { ...worker, started: '451' }] }),
        snapshot({ tcp: [sampleListener, accepted] }),
        snapshot({ tcp: [{ ...sampleListener, inode: '130' }, accepted, backend] }),
        snapshot({
            owners: [
                ['128', [31]],
                ['129', [32]],
                ['131', [32]],
            ],
        }),
    ]) {
        let reads = 0;
        const fake = fixture({ snapshot: () => (++reads < 3 ? snapshot() : swapped) });
        assert.equal(await runHostedSmoke(invocation(), fake.ports), false);
        assert.equal(fake.counts().connects, 1);
        assert.deepEqual(fake.sends, []);
    }
});

test('hosted health: one fake owned launch, seven front exchanges, bounded spacing and cleanup', async () => {
    const fake = fixture();
    assert.equal(await runHostedSmoke(invocation(), fake.ports), true);
    assert.deepEqual(fake.counts(), { launches: 1, connects: 7, cleanups: 1, removals: 1 });
    assert.deepEqual(
        fake.sends.map(({ request }) => request),
        wireCases.map(rawRequest)
    );
    assert.equal(fake.sends[3].time - fake.sends[2].time, 1000);
    assert.deepEqual(fake.logs, [
        `health-wire-source pull_request ${revision} ${head} 104 1`,
        'listener-owned',
        ...wireCases.map((item) => item.label + ' ' + item.status),
        'health-wire-pass',
    ]);
});

test('hosted health: either occupied port, failed launch or listener expiry stops without traffic', async () => {
    for (const occupied of [sampleListener, backend]) {
        const fake = fixture({ tcp: () => [occupied] });
        assert.equal(await runHostedSmoke(invocation(), fake.ports), false);
        assert.deepEqual(fake.counts(), { launches: 0, connects: 0, cleanups: 0, removals: 1 });
    }
    const launchFailure = fixture({
        spawn() {
            throw new Error('raw private-path canary');
        },
    });
    assert.equal(await runHostedSmoke(invocation(), launchFailure.ports), false);
    assert.deepEqual(launchFailure.logs, [
        `health-wire-source pull_request ${revision} ${head} 104 1`,
        'health-wire-fail launch',
    ]);
    const noListener = fixture({ snapshot: () => snapshot({ tcp: [] }) });
    assert.equal(await runHostedSmoke(invocation(), noListener.ports), false);
    assert.deepEqual(noListener.sends, []);
    assert.equal(noListener.counts().cleanups, 1);
});

test('hosted health: exact exchange deadline and failed wire do not retry', async () => {
    const delayed = fixture();
    delayed.ports.connect = async () => {
        delayed.advance(3000);
        return {
            ...connected,
            close() {},
            exchange() {
                assert.fail('wire after deadline');
            },
        };
    };
    assert.equal(await runHostedSmoke(invocation(), delayed.ports), false);
    assert.equal(delayed.logs.at(-1), 'health-wire-fail deadline');
    const failure = fixture();
    const connect = failure.ports.connect;
    failure.ports.connect = async (limit) => {
        const socket = await connect(limit);
        return {
            ...socket,
            exchange() {
                throw new Error('synthetic bad response');
            },
        };
    };
    assert.equal(await runHostedSmoke(invocation(), failure.ports), false);
    assert.equal(failure.counts().connects, 1);
    assert.equal(failure.logs.at(-1), 'health-wire-fail wire');
});

test('hosted health: cleanup needs the same owning root and retains uncertain state', async () => {
    assert.deepEqual(
        cleanupMembers(snapshot(), root).map((member) => member.pid),
        [32, 31]
    );
    phaseThrows(() => cleanupMembers(snapshot({ processes: [worker] }), root), 'cleanup');
    phaseThrows(() => cleanupMembers(snapshot({ processes: [{ ...root, started: '500' }] }), root), 'cleanup');
    assert.equal(
        revalidateCleanupMember(worker, root, (pid) => snapshot().processes.get(pid)),
        true
    );
    assert.equal(
        revalidateCleanupMember(worker, root, () => undefined),
        false
    );
    phaseThrows(
        () =>
            revalidateCleanupMember(worker, root, (pid) => (pid === worker.pid ? { ...worker, started: '451' } : root)),
        'cleanup'
    );
    phaseThrows(
        () =>
            revalidateCleanupMember(worker, root, (pid) => (pid === worker.pid ? { ...worker, ppid: 12 } : undefined)),
        'cleanup'
    );
    const failed = fixture({
        async cleanup() {
            throw new Error('unknown process identity');
        },
    });
    assert.equal(await runHostedSmoke(invocation(), failed.ports), false);
    assert.equal(failed.sends.length, 7);
    assert.equal(failed.counts().removals, 0);
    assert.deepEqual(failed.logs.slice(-2), ['cleanup-failed', 'health-wire-fail cleanup']);
});

const tcp4Header = '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n';
const tcp6Header =
    '  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n';

test('tcp header: valid kernel spellings parse empty IPv4 and IPv6 tables', () => {
    assert.deepEqual(readTcpTable(tcp4Header, 4), []);
    assert.deepEqual(readTcpTable(tcp6Header, 6), []);
});

test('tcp header: valid IPv6 established rows preserve parsed values', () => {
    const local = '0000000000000000FFFF00000100007F:0BB8';
    const peer = '0000000000000000FFFF00000100007F:B798';
    const row = ` 0: ${local} ${peer} 01 00000000:00000000 00:00000000 00000000 1001 0 129\n`;
    const parsed = readTcpTable(tcp6Header + row, 6);
    assert.deepEqual(parsed, [{ family: 6, local, remote: peer, state: '01', uid: 1001, inode: '129' }]);
    phaseThrows(() => readTcpTable(tcp6Header + row.replace('1001', 'unknown'), 6), 'ownership');
    phaseThrows(() => readTcpTable(tcp6Header + row.repeat(1025), 6), 'ownership');
});

test('tcp header: cross-family, malformed and unknown headers fail closed', () => {
    for (const [header, family] of [
        /** @type {[string, number]} */ ([tcp4Header, 6]),
        /** @type {[string, number]} */ ([tcp6Header, 4]),
        /** @type {[string, number]} */ ([tcp6Header.replace('remote_address', 'remote_unknown'), 6]),
        /** @type {[string, number]} */ ([tcp4Header.replace('local_address', 'other'), 4]),
        /** @type {[string, number]} */ ([tcp4Header, 5]),
    ]) {
        phaseThrows(() => readTcpTable(header, family), 'ownership');
    }
});

test('tcp header: parsed IPv6 wildcard and mapped occupied ports block pre-launch', async () => {
    const wildcard = '00000000000000000000000000000000';
    const mapped = '0000000000000000FFFF00000100007F';
    for (const ip of [wildcard, mapped]) {
        for (const target of ['0BB8', '0C83']) {
            const row = ` 0: ${ip}:${target} ${wildcard}:0000 0A 00000000:00000000 00:00000000 00000000 1001 0 128\n`;
            const fake = fixture({ tcp: () => [...readTcpTable(tcp4Header, 4), ...readTcpTable(tcp6Header + row, 6)] });
            assert.equal(await runHostedSmoke(invocation(), fake.ports), false);
            assert.deepEqual(fake.counts(), { launches: 0, connects: 0, cleanups: 0, removals: 1 });
            assert.deepEqual(fake.sends, []);
            assert.equal(fake.logs.at(-1), 'health-wire-fail listener');
        }
    }
});

test('tcp header: both valid empty tables reach a fake spawn sentinel before any connection', async () => {
    let launches = 0;
    const fake = fixture({
        tcp: () => [...readTcpTable(tcp4Header, 4), ...readTcpTable(tcp6Header, 6)],
        spawn() {
            launches++;
            throw new Error('synthetic pre-connection stop');
        },
    });
    assert.equal(await runHostedSmoke(invocation(), fake.ports), false);
    assert.equal(launches, 1);
    assert.equal(fake.counts().connects, 0);
    assert.deepEqual(fake.sends, []);
    assert.equal(fake.logs.at(-1), 'health-wire-fail launch');
});

/** @typedef {Parameters<typeof observeCleanupMembers>[4]} CleanupReads */

/** @param {Map<number, OwnedProcess>} entries @returns {CleanupReads} */
function cleanupReads(entries) {
    return {
        readStat: (pid) => entries.get(pid),
        readUid: (pid) => entries.get(pid)?.uid,
        readProcess: (pid) => entries.get(pid),
        checkTime() {},
    };
}

const knownLaunch = () =>
    new Map([
        [root.pid, root],
        [worker.pid, worker],
    ]);

test('proc cleanup: neutral zero identifiers parse without weakening active attribution', () => {
    const fields = ['0', '0', '0', ...Array(15).fill('0'), '9'];
    assert.deepEqual(readProcStat('2 (synthetic process) S ' + fields.join(' ')), {
        pid: 2,
        ppid: 0,
        group: 0,
        session: 0,
        started: '9',
        state: 'S',
    });
    phaseThrows(() => readProcStat('0 (synthetic process) S ' + fields.join(' ')), 'ownership');
    for (const mutation of [{ group: 0, session: 0 }, { state: 'Z' }]) {
        phaseThrows(
            () => selectListeners(snapshot({ processes: [root, { ...worker, ...mutation }] }), root, app, temp),
            'ownership'
        );
    }
    assert.equal(selectListeners(snapshot(), root, app, temp)?.backend.owner.pid, worker.pid);
    const unrelated = { ...root, pid: 2, ppid: 0, group: 0, session: 0 };
    const reads = cleanupReads(new Map([[unrelated.pid, unrelated]]));
    reads.readUid = () => assert.fail('unrelated process must not be hydrated');
    assert.equal(observeCleanupMembers([unrelated.pid], root, new Map(), true, reads).pending.size, 0);
});

test('proc cleanup: a known zombie remains pending until twice-observed absence', () => {
    const processes = knownLaunch();
    const reads = cleanupReads(processes);
    reads.readProcess = () => assert.fail('a zombie is not a signal candidate');
    processes.set(worker.pid, { ...worker, state: 'Z' });
    const known = new Map([[worker.pid, worker]]);
    const zombie = observeCleanupMembers([worker.pid], root, known, false, reads);
    assert.equal(zombie.live.size, 0);
    assert.equal(zombie.pending.get(worker.pid), worker);
    processes.clear();
    let statReads = 0;
    const readStat = reads.readStat;
    reads.readStat = (pid) => {
        statReads++;
        return readStat(pid);
    };
    assert.equal(observeCleanupMembers([], root, known, false, reads).pending.size, 0);
    assert.equal(statReads, 2);
});

test('proc cleanup: a known member that vanishes during hydration needs fresh stat evidence', () => {
    const known = new Map([[worker.pid, worker]]);
    for (const after of [undefined, { ...worker, state: 'Z' }, worker, { ...worker, started: '451' }]) {
        let statReads = 0;
        const reads = {
            ...cleanupReads(known),
            readStat: () => (statReads++ === 0 ? worker : after),
            readProcess: () => undefined,
        };
        const observe = () => observeCleanupMembers([worker.pid], root, known, false, reads);
        if (after === undefined || after.state === 'Z') {
            const result = observe();
            assert.equal(result.live.size, 0);
            assert.equal(result.pending.size, after === undefined ? 0 : 1);
        } else phaseThrows(observe, 'cleanup');
        assert.equal(statReads, after === undefined ? 3 : 2);
    }
    phaseThrows(
        () =>
            observeCleanupMembers([worker.pid], root, new Map(), true, {
                ...cleanupReads(known),
                readProcess: () => undefined,
            }),
        'cleanup'
    );
});

test('proc cleanup: an unknown zombie or mismatched and unreadable known identity stays uncertain', () => {
    const known = new Map([[worker.pid, worker]]);
    const observe = (/** @type {CleanupReads} */ reads) => observeCleanupMembers([], root, known, false, reads);
    const zombie = new Map([[worker.pid, { ...worker, state: 'Z' }]]);
    phaseThrows(() => observeCleanupMembers([worker.pid], root, new Map(), true, cleanupReads(zombie)), 'cleanup');
    for (const change of [
        { started: '451' },
        { pid: 99 },
        { group: 99, session: 99 },
        { session: 99 },
        { uid: 999 },
        { namespace: 'net:[99]' },
    ]) {
        phaseThrows(() => observe(cleanupReads(new Map([[worker.pid, { ...worker, ...change }]]))), 'cleanup');
    }
    assert.throws(
        () =>
            observe({
                ...cleanupReads(known),
                readStat() {
                    throw new Error('synthetic unreadable stat');
                },
            }),
        { message: 'synthetic unreadable stat' }
    );
    phaseThrows(() => observe({ ...cleanupReads(zombie), readUid: () => undefined }), 'cleanup');
    phaseThrows(() => observeCleanupMembers([worker.pid], root, new Map(), false, cleanupReads(known)), 'cleanup');
});

/** @param {Map<number, OwnedProcess>} entries @param {() => void} tick
 * @param {{ cohort?: () => number[], exited?: () => boolean, tcp?: () => Snapshot['tcp'] }} [options]
 */
function terminationFixture(entries, tick, options = {}) {
    const known = knownLaunch();
    /** @type {number[]} */
    const signals = [];
    let time = 0;
    /** @type {Parameters<typeof terminateOwnedLaunch>[2]} */
    const ports = {
        now: () => time,
        async pause(ms) {
            time += ms;
            tick();
        },
        exited: options.exited ?? (() => !entries.has(root.pid)),
        reads: () => cleanupReads(entries),
        cohort: options.cohort ?? (() => [...entries.keys()]),
        tcp: options.tcp ?? (() => []),
        signal(member) {
            signals.push(member.pid);
        },
    };
    return {
        run: (/** @type {ReturnType<typeof selectListeners>} */ listener) =>
            terminateOwnedLaunch(root, known, ports, listener),
        signals,
    };
}

test('proc cleanup: terminal observation requires root exit, reaping and clean wire endpoints', async () => {
    const entries = knownLaunch();
    entries.set(worker.pid, { ...worker, state: 'Z' });
    let ticks = 0;
    const result = terminationFixture(entries, () => {
        ticks++;
        if (ticks === 1) entries.delete(root.pid);
        if (ticks === 2) entries.delete(worker.pid);
    });
    await result.run(undefined);
    assert.deepEqual(result.signals, [root.pid]);
    assert.equal(ticks, 2);
    for (const lingering of [sampleListener, { ...accepted, local: '0100007F:0C84', inode: backend.inode }]) {
        const blocked = terminationFixture(new Map(), () => assert.fail('unnecessary polling'), {
            tcp: () => [lingering],
        });
        await assert.rejects(blocked.run(selectListeners(snapshot(), root, app, temp)), { message: 'cleanup' });
        assert.deepEqual(blocked.signals, []);
    }
});

test('proc cleanup: empty current cohort cannot hide a known detached or reused PID', async () => {
    for (const mutation of [{ group: 55, session: 55 }, { started: '451' }, null]) {
        /** @type {Map<number, OwnedProcess>} */
        const entries = new Map(mutation ? [[worker.pid, { ...worker, ...mutation }]] : []);
        const result = terminationFixture(entries, () => assert.fail('no retry on uncertainty'), {
            cohort: () => [],
            exited: () => true,
        });
        if (mutation) await assert.rejects(result.run(undefined), { message: 'cleanup' });
        else await result.run(undefined);
        assert.deepEqual(result.signals, []);
    }
    for (const mutation of [{ group: 55, session: 55 }, { started: '451' }, null]) {
        const entries = knownLaunch();
        const result = terminationFixture(
            entries,
            () => {
                entries.clear();
                if (mutation) entries.set(worker.pid, { ...worker, ...mutation });
            },
            { cohort: () => (entries.has(root.pid) ? [root.pid, worker.pid] : []) }
        );
        if (mutation) await assert.rejects(result.run(undefined), { message: 'cleanup' });
        else await result.run(undefined);
        assert.deepEqual(result.signals, [worker.pid, root.pid]);
    }
});

test('proc cleanup: live orphan cannot be signaled even when its identity still matches', async () => {
    const result = terminationFixture(new Map([[worker.pid, worker]]), () => assert.fail('no retry on uncertainty'));
    await assert.rejects(result.run(undefined), { message: 'cleanup' });
    assert.deepEqual(result.signals, []);
});

test('hosted health: failure releases exactly its returned local reference and retains uncertain fixture', async () => {
    for (const beforeRoot of [true, false]) {
        const launch = {};
        /** @type {object[]} */
        const released = [];
        const fake = fixture({
            spawn: () => launch,
            root() {
                if (beforeRoot) throw new Error('private-path-canary');
                return root;
            },
            async cleanup(target) {
                assert.strictEqual(target, launch);
                throw new Error('private-cause-canary');
            },
            release(target) {
                released.push(target);
            },
        });
        assert.equal(await runHostedSmoke(invocation(), fake.ports), false);
        assert.equal(fake.counts().removals, 0);
        assert.equal(fake.sends.length, beforeRoot ? 0 : 7);
        assert.deepEqual(released, [launch]);
        assert.strictEqual(released[0], launch);
        assert.deepEqual(fake.logs.slice(-3), [
            'health-wire-phase cleanup',
            'cleanup-failed',
            beforeRoot ? 'health-wire-fail launch' : 'health-wire-fail cleanup',
        ]);
        if (beforeRoot) assert.equal(fake.logs[1], 'health-wire-phase root-capture');
        assert.doesNotMatch(fake.logs.join(' '), /canary|health-wire-pass/u);
    }
});

test('hosted health: local finalizer errors are contained and success or failed spawn never releases', async () => {
    for (const release of [
        () => {
            throw new Error('private-canary');
        },
        () => Promise.reject(new Error('private-canary')),
        () => ({
            get then() {
                throw new Error('private-canary');
            },
        }),
    ]) {
        const fake = fixture({
            release,
            async cleanup() {
                throw new Error('private-canary');
            },
        });
        assert.equal(await runHostedSmoke(invocation(), fake.ports), false);
        assert.doesNotMatch(fake.logs.join(' '), /canary|health-wire-pass/u);
    }
    const release = () => assert.fail('no release expected');
    const passed = fixture({ release });
    assert.equal(await runHostedSmoke(invocation(), passed.ports), true);
    const notSpawned = fixture({
        release,
        spawn() {
            throw new Error('private-canary');
        },
    });
    assert.equal(await runHostedSmoke(invocation(), notSpawned.ports), false);
});

test('hosted health: fixed listener, snapshot and wire phases distinguish failures without payload leakage', async () => {
    /** @type {[string, Partial<Ports>][]} */
    const cases = [
        ['listener', { snapshot: () => snapshot({ tcp: [] }) }],
        [
            'snapshot',
            {
                snapshot() {
                    throw new Error('private-canary');
                },
            },
        ],
        [
            'wire',
            {
                async connect() {
                    throw new Error('private-canary');
                },
            },
        ],
    ];
    for (const [phase, overrides] of cases) {
        const fake = fixture(overrides);
        assert.equal(await runHostedSmoke(invocation(), fake.ports), false);
        assert.equal(fake.sends.length, 0);
        assert.equal(fake.logs.at(phase === 'snapshot' ? -3 : -2), 'health-wire-phase ' + phase);
        assert.doesNotMatch(fake.logs.join(' '), /canary|health-wire-pass/u);
    }
});

test('proc cleanup: a known PID that reappears after one absent stat remains uncertain', () => {
    const known = new Map([[worker.pid, worker]]);
    const observations = [worker, undefined, { ...worker, started: '451' }];
    let statReads = 0;
    const reads = {
        ...cleanupReads(known),
        readStat: () => observations[statReads++],
        readProcess: () => undefined,
    };
    phaseThrows(() => observeCleanupMembers([], root, known, false, reads), 'cleanup');
    assert.equal(statReads, observations.length);
});

test('proc cleanup: the final decision requires two absent stats after a hydration miss', async () => {
    for (const last of [undefined, { ...worker, started: '451' }]) {
        const known = knownLaunch();
        // Initial capture sees confirmed absence. The terminal scan sees a known
        // member again, then hydration misses. Only the second fresh stat decides.
        const observations = [undefined, undefined, worker, undefined, last];
        let statReads = 0;
        const reads = {
            ...cleanupReads(known),
            readStat: (/** @type {number} */ pid) => (pid === worker.pid ? observations[statReads++] : undefined),
            readProcess: () => undefined,
        };
        const outcome = terminateOwnedLaunch(root, known, {
            now: () => 0,
            pause: async () => assert.fail('unexpected cleanup poll'),
            exited: () => true,
            cohort: () => [],
            tcp: () => [],
            reads: () => reads,
            signal: () => assert.fail('unexpected signal'),
        });
        if (last) await assert.rejects(outcome, { message: 'cleanup' });
        else await outcome;
        assert.equal(statReads, observations.length);
    }
});

/** @param {Partial<Ports>} overrides @param {string} site */
async function assertInitialGuard(overrides, site) {
    const fake = fixture(overrides);
    assert.equal(await runHostedSmoke(invocation(), fake.ports), false);
    assert.deepEqual(fake.logs, [
        `health-wire-source pull_request ${revision} ${head} 104 1`,
        'health-wire-phase snapshot',
        'health-wire-guard ' + site,
        'health-wire-fail ownership',
    ]);
    assert.deepEqual(fake.counts(), { launches: 1, connects: 0, cleanups: 1, removals: 1 });
    assert.deepEqual(fake.sends, []);
}

test('initial guard: front and backend listener shape failures give distinct fixed labels', async () => {
    await assertInitialGuard(
        { snapshot: () => snapshot({ tcp: [{ ...sampleListener, local: '00000000:0BB8' }, backend] }) },
        'front-shape'
    );
    await assertInitialGuard(
        { snapshot: () => snapshot({ tcp: [sampleListener, { ...backend, local: '00000000:0C83' }] }) },
        'backend-shape'
    );
});

test('initial guard: owner count, lineage and role checks emit exact site labels', async () => {
    const selected = selectListeners(snapshot(), root, app, temp);
    assert.equal(selected?.front.owner.cwd, app);
    assert.equal(selected?.backend.owner.cwd, temp + '/meteor-local/build/programs/server');
    await assertInitialGuard({ snapshot: () => snapshot({ owners: [['128', [31, 32]]] }) }, 'listener-owner-count');
    await assertInitialGuard(
        { snapshot: () => snapshot({ processes: [root, { ...worker, namespace: 'net:[123]' }] }) },
        'listener-owner-tree'
    );
    await assertInitialGuard(
        {
            snapshot: () =>
                snapshot({
                    processes: [root, { ...worker, cwd: app }],
                    owners: [
                        ['128', [32]],
                        ['131', [31]],
                    ],
                }),
        },
        'front-role'
    );
    for (const cwd of [app, '/synthetic/foreign', temp + '/other/meteor-local/build/programs/server']) {
        await assertInitialGuard(
            { snapshot: () => snapshot({ processes: [root, { ...worker, cwd }] }) },
            'listener-owner-tree'
        );
    }
    await assertInitialGuard(
        { snapshot: () => snapshot({ processes: [root, { ...worker, bundleEntry: undefined }] }) },
        'backend-role'
    );
});

test('initial guard: parser format, row cap and process identity remain distinguishable', async () => {
    /** @type {[() => unknown, string][]} */
    const cases = [
        [() => readTcpTable(tcp4Header, 6), 'tcp-header'],
        [() => readTcpTable(tcp4Header + '\n'.repeat(1025) + '0', 4), 'tcp-row-cap'],
        [() => readTcpTable(tcp4Header + 'malformed', 4), 'tcp-row'],
        [() => readProcStat('bad stat'), 'proc-stat-format'],
        [() => readProcStat('0 (synthetic) S ' + Array(19).fill('0').join(' ')), 'proc-stat-identity'],
    ];
    for (const [run, site] of cases) {
        await assertInitialGuard(
            {
                snapshot() {
                    run();
                    return snapshot();
                },
            },
            site
        );
    }
});

test('initial guard: throwing lookalikes, getters and primitive values cannot forge a tag', async () => {
    for (const error of [
        Object.assign(new Error('ownership'), { site: 'tcp-header', guardSite: 'front-shape', code: 'ENOENT' }),
        Object.assign(new Error('private canary'), { tag: 'front-shape' }),
        {
            get site() {
                throw new Error('caller tag getter was read');
            },
            get guardSite() {
                throw new Error('caller guard getter was read');
            },
        },
        'health-wire-guard tcp-header\nprivate canary',
        null,
    ]) {
        await assertInitialGuard(
            {
                snapshot() {
                    throw error;
                },
            },
            'unknown'
        );
    }
});

test('initial guard: incomplete listener observations reach the existing deadline without a guard label', async () => {
    for (const state of [snapshot({ tcp: [sampleListener] }), snapshot({ owners: [['128', [31]]] })]) {
        const fake = fixture({ snapshot: () => state });
        assert.equal(await runHostedSmoke(invocation(), fake.ports), false);
        assert.equal(fake.ports.now(), 120_000);
        assert.deepEqual(fake.logs, [
            `health-wire-source pull_request ${revision} ${head} 104 1`,
            'health-wire-phase listener',
            'health-wire-fail deadline',
        ]);
        assert.equal(fake.counts().connects, 0);
    }
});

test('initial guard: already-attributed ownership failures and successful runs add no guard label', async () => {
    const passed = fixture();
    assert.equal(await runHostedSmoke(invocation(), passed.ports), true);
    assert.equal(passed.sends.length, wireCases.length);
    assert.ok(!passed.logs.some((line) => line.startsWith('health-wire-guard ')));
    let reads = 0;
    const afterOwnership = fixture({
        snapshot() {
            if (++reads === 1) return snapshot();
            return snapshot({ processes: [root, { ...worker, bundleEntry: undefined }] });
        },
    });
    assert.equal(await runHostedSmoke(invocation(), afterOwnership.ports), false);
    assert.deepEqual(afterOwnership.logs.slice(-3), [
        'listener-owned',
        'health-wire-phase snapshot',
        'health-wire-fail ownership',
    ]);
    assert.deepEqual(afterOwnership.sends, []);
});
