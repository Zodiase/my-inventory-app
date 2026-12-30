import { Buffer } from 'node:buffer';
import { execFileSync, spawn } from 'node:child_process';
import {
    closeSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    openSync,
    readlinkSync,
    readdirSync,
    readSync,
    realpathSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import { createConnection } from 'node:net';
import { basename, dirname, join, relative } from 'node:path';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { pathToFileURL } from 'node:url';

/**
 * @typedef {Record<string, string | undefined>} Environment
 * @typedef {{ env: Environment, platform: string, arch: string, argv: string[] }} Invocation
 * @typedef {{ revision: string, head: string, base: string | undefined, event: string, run: string, attempt: string }} InvocationIdentity
 * @typedef {{ working: string, root: string, revision: string, parents: string[], tracked: string, other: string, release: string }} Checkout
 * @typedef {{ family: number, local: string, remote: string, state: string, uid: number, inode: string }} TcpRow
 * @typedef {{ pid: number, ppid: number, group: number, session: number, started: string, state: string }} KernelIdentity
 * @typedef {KernelIdentity & { uid: number, cwd: string, namespace: string, bundleEntry?: string }} OwnedProcess
 * @typedef {'pid' | 'started' | 'uid' | 'group' | 'session' | 'namespace'} ProcessKey
 * @typedef {{ tcp: TcpRow[], processes: Map<number, OwnedProcess>, owners: Map<string, number[]> }} Snapshot
 * @typedef {{ inode: string, owner: OwnedProcess }} Listener
 * @typedef {{ front: Listener, backend: Listener }} Listeners
 * @typedef {{ localAddress?: string, localPort?: number, remoteAddress?: string, remotePort?: number }} SocketAddress
 * @typedef {{ label: string, method: string, target: string, status: number, body: string }} WireCase
 * @typedef {{ add: (chunk: Buffer) => void, finish: () => void }} WireReader
 * @typedef {SocketAddress & { close: () => void, exchange: (request: string, reader: WireReader, deadline: number) => Promise<void> }} WireSocket
 * @typedef {{ root?: OwnedProcess }} Launch
 * @typedef {Launch & { child: import('node:child_process').ChildProcess, exited: boolean, failed: boolean,
 *     temp: string, known: Map<number, OwnedProcess> }} RuntimeLaunch
 * @typedef {{ readStat: (pid: number) => KernelIdentity | undefined, readUid: (pid: number) => number | undefined,
 *     readProcess: (pid: number) => OwnedProcess | undefined, checkTime: () => void }} CleanupReads
 * @typedef {{ now: () => number, pause: (ms: number) => Promise<void>, exited: () => boolean,
 *     cohort: () => number[], tcp: () => TcpRow[], reads: (limit: number) => CleanupReads,
 *     signal: (member: OwnedProcess) => void }} CleanupPorts
 */

/**
 * @template {Launch} L
 * @typedef {{ now: () => number, pause: (ms: number) => Promise<void>, checkout: () => Checkout, reserve: () => string,
 *     tcp: () => TcpRow[], spawn: (temp: string, cwd: string) => L, root: (launch: L) => OwnedProcess | undefined,
 *     record: (temp: string, identity: InvocationIdentity, owner: OwnedProcess) => void, snapshot: (launch: L) => Snapshot,
 *     connect: (limit: number) => Promise<WireSocket>, cleanup: (launch: L, listener?: Listeners) => Promise<void>,
 *     release: (launch: L) => unknown, remove: (temp: string) => void, log: (label: string) => void }} Ports
 */

const repository = 'Zodiase/my-inventory-app';
const workspace = '/home/runner/work/my-inventory-app/my-inventory-app';
const runnerTemp = '/home/runner/work/_temp';
const home = '/home/runner';
const host = '127.0.0.1';
const port = 3000;
const backendPort = 3203;
const searchUrl = 'http://127.0.0.1:7700';
const searchKey = 'inventory-search-ci-key-at-least-32-characters';
const searchIndex = 'inventory_health_wire_smoke';
const launchBudget = 120_000;
const wireBudget = 15_000;
const exchangeBudget = 3000;
const scanBudget = 600;
const maxTable = 256 * 1024;
const maxProcesses = 512;
const maxDescriptors = 4096;
const maxHeader = 8192;
const maxBody = 64;

// Attach diagnostic labels only to exact internally observed thrown values.
const guardSites = Object.freeze({
    tcpFamily: 'tcp-family',
    tcpRowCap: 'tcp-row-cap',
    tcpHeader: 'tcp-header',
    tcpRow: 'tcp-row',
    tcp4Read: 'tcp4-read',
    tcp6Read: 'tcp6-read',
    inputByteCap: 'input-byte-cap',
    procStatFormat: 'proc-stat-format',
    procStatIdentity: 'proc-stat-identity',
    cohortRead: 'cohort-read',
    cohortCap: 'cohort-cap',
    cohortStat: 'cohort-stat',
    cohortUid: 'cohort-uid',
    cohortMemberIdentity: 'cohort-member-identity',
    cohortMemberChanged: 'cohort-member-changed',
    hydrationRead: 'hydration-read',
    hydrationIdentity: 'hydration-identity',
    entryRead: 'entry-read',
    entryBinding: 'entry-binding',
    scanDeadline: 'scan-deadline',
    descriptorCap: 'descriptor-cap',
    descriptorRead: 'descriptor-read',
    descriptorDrift: 'descriptor-drift',
    attributedProcessVanished: 'attributed-process-vanished',
    rootIdentity: 'root-identity',
    knownIdentity: 'known-identity',
    knownCap: 'known-cap',
    frontShape: 'front-shape',
    backendShape: 'backend-shape',
    listenerOwnerCount: 'listener-owner-count',
    listenerOwnerTree: 'listener-owner-tree',
    frontRole: 'front-role',
    backendRole: 'backend-role',
    listenerPair: 'listener-pair',
});
/** @typedef {(typeof guardSites)[keyof typeof guardSites]} GuardSite */
/** @type {WeakMap<object, GuardSite>} */
const observedGuardSites = new WeakMap();

/** @template T @param {GuardSite} site @param {() => T} read @returns {T} */
function guardRead(site, read) {
    try {
        return read();
    } catch (error) {
        if (typeof error === 'object' && error !== null && !observedGuardSites.has(error))
            observedGuardSites.set(error, site);
        throw error;
    }
}

const failures = new Set(['invocation', 'checkout', 'launch', 'listener', 'ownership', 'deadline', 'wire', 'cleanup']);
/**
 * @param {string} phase
 * @param {GuardSite} [site]
 * @returns {never}
 */
function fail(phase, site) {
    const error = new Error(phase);
    if (site !== undefined) observedGuardSites.set(error, site);
    throw error;
}

/** @param {Environment} env @param {string} platform @param {string} arch @param {string[]} argv @returns {InvocationIdentity} */
export function validateInvocation(env, platform, arch, argv) {
    if (
        platform !== 'linux' ||
        arch !== 'x64' ||
        argv.length !== 0 ||
        env.CI !== 'true' ||
        env.GITHUB_ACTIONS !== 'true' ||
        env.RUNNER_ENVIRONMENT !== 'github-hosted' ||
        env.RUNNER_OS !== 'Linux' ||
        env.GITHUB_REPOSITORY !== repository ||
        env.GITHUB_WORKFLOW !== 'App Tests' ||
        env.GITHUB_JOB !== 'health-wire-smoke' ||
        env.GITHUB_WORKSPACE !== workspace ||
        env.RUNNER_TEMP !== runnerTemp ||
        env.HOME !== home ||
        env.HEALTH_SMOKE_LANE !== 'owned-health-wire-v1' ||
        env.METEOR_VERSION !== '3.4.1'
    ) {
        fail('invocation');
    }
    const blocked =
        /^(?:MONGO|NAS_MONGO|OPLOG|METEOR_(?!VERSION$)|INVENTORY_|PLAYWRIGHT_|NODE_OPTIONS$|NODE_PATH$|ROOT_URL$|PORT$|BIND_IP$|DATABASE_URL$|DDP_DEFAULT_CONNECTION_URL$|MOBILE_ROOT_URL$|MOBILE_DDP_URL$|HTTP_PROXY$|HTTPS_PROXY$|ALL_PROXY$|NO_PROXY$|E2E_RESET_DATABASE$)/iu;
    const allowedMarkers = new Set([
        'HEALTH_SMOKE_LANE',
        'HEALTH_SMOKE_HEAD',
        'HEALTH_SMOKE_BASE',
        'HEALTH_SMOKE_REVISION',
    ]);
    if (
        Object.keys(env).some(
            (key) => blocked.test(key) || (key.startsWith('HEALTH_SMOKE_') && !allowedMarkers.has(key))
        )
    ) {
        fail('invocation');
    }
    const revision = env.GITHUB_SHA;
    const head = env.HEALTH_SMOKE_HEAD;
    const base = env.HEALTH_SMOKE_BASE;
    /** @param {unknown} value @returns {value is string} */
    const commit = (value) => typeof value === 'string' && /^[0-9a-f]{40}$/u.test(value);
    /** @param {unknown} value @returns {value is string} */
    const decimal = (value) => typeof value === 'string' && /^[1-9][0-9]{0,19}$/u.test(value);
    if (
        !commit(revision) ||
        !commit(head) ||
        env.HEALTH_SMOKE_REVISION !== revision ||
        !decimal(env.GITHUB_RUN_ID) ||
        !decimal(env.GITHUB_RUN_ATTEMPT)
    )
        fail('invocation');
    if (env.GITHUB_EVENT_NAME === 'pull_request') {
        if (!/^refs\/pull\/[1-9][0-9]*\/merge$/u.test(env.GITHUB_REF ?? '') || !commit(base) || head === base)
            fail('invocation');
    } else if (
        env.GITHUB_EVENT_NAME !== 'push' ||
        env.GITHUB_REF !== 'refs/heads/master' ||
        base !== '' ||
        head !== revision
    ) {
        fail('invocation');
    }
    return {
        revision,
        head,
        base,
        event: env.GITHUB_EVENT_NAME,
        run: env.GITHUB_RUN_ID,
        attempt: env.GITHUB_RUN_ATTEMPT,
    };
}

/** @param {InvocationIdentity} identity @param {Checkout} checkout */
export function verifyCheckout(identity, checkout) {
    if (
        checkout.working !== workspace ||
        checkout.root !== workspace ||
        checkout.revision !== identity.revision ||
        checkout.tracked !== '' ||
        checkout.other !== '' ||
        checkout.release !== 'METEOR@3.4.1\n'
    )
        fail('checkout');
    if (
        identity.event === 'pull_request' &&
        (checkout.parents.length !== 2 ||
            checkout.parents[0] !== identity.base ||
            checkout.parents[1] !== identity.head)
    )
        fail('checkout');
}

/** @param {string} temp */
export function fixedChildEnvironment(temp) {
    return {
        HOME: home,
        PATH: '/usr/local/bin:/usr/bin:/bin',
        LANG: 'C.UTF-8',
        TMPDIR: temp,
        METEOR_LOCAL_DIR: join(temp, 'meteor-local'),
        INVENTORY_SEARCH_URL: searchUrl,
        INVENTORY_SEARCH_API_KEY: searchKey,
        INVENTORY_SEARCH_INDEX: searchIndex,
    };
}

/** @param {string} text @param {number} family @returns {TcpRow[]} */
export function readTcpTable(text, family) {
    const [header, ...lines] = text.trim().split('\n');
    if (family !== 4 && family !== 6) fail('ownership', guardSites.tcpFamily);
    if (lines.length > maxProcesses * 2) fail('ownership', guardSites.tcpRowCap);
    const shape =
        family === 4 ? /^sl\s+local_address\s+rem_address\s+st\s/u : /^sl\s+local_address\s+remote_address\s+st\s/u;
    if (!shape.test(header.trim())) fail('ownership', guardSites.tcpHeader);
    const address = family === 4 ? /^[0-9A-F]{8}:[0-9A-F]{4}$/u : /^[0-9A-F]{32}:[0-9A-F]{4}$/u;
    return lines.map((line) => {
        const fields = line.trim().split(/\s+/u);
        const [, local, remote, state, , , , uid, , inode] = fields;
        if (
            fields.length < 10 ||
            !address.test(local) ||
            !address.test(remote) ||
            !/^[0-9A-F]{2}$/u.test(state) ||
            !/^\d+$/u.test(uid) ||
            !/^\d+$/u.test(inode)
        )
            fail('ownership', guardSites.tcpRow);
        return { family, local, remote, state, uid: Number(uid), inode };
    });
}

/** @param {string} text @returns {KernelIdentity} */
export function readProcStat(text) {
    const fields = /^(\d+) \([\s\S]*\) ([A-Z]) (.+)$/u.exec(text.trim());
    if (!fields) fail('ownership', guardSites.procStatFormat);
    const parts = fields[3].split(' ');
    if (parts.length < 19 || ![fields[1], parts[0], parts[1], parts[2], parts[18]].every((x) => /^\d+$/u.test(x)))
        fail('ownership', guardSites.procStatFormat);
    const [pid, ppid, group, session] = [fields[1], ...parts.slice(0, 3)].map(Number);
    if (![pid, ppid, group, session].every(Number.isSafeInteger) || pid < 1)
        fail('ownership', guardSites.procStatIdentity);
    return { pid, ppid, group, session, started: parts[18], state: fields[2] };
}

/** @type {ProcessKey[]} */
const identityFields = ['pid', 'started', 'uid', 'group', 'session', 'namespace'];
/** @param {Partial<OwnedProcess>} left @param {OwnedProcess} right */
const sameProcess = (left, right) => identityFields.every((key) => left[key] === right[key]);

/** @param {OwnedProcess} process @param {OwnedProcess} root @param {Map<number, OwnedProcess>} processes */
function inOwnedTree(process, root, processes) {
    const visited = new Set();
    for (
        let current = /** @type {OwnedProcess | undefined} */ (process);
        current && !visited.has(current.pid);
        current = processes.get(current.ppid)
    ) {
        if (
            current.uid !== root.uid ||
            current.group !== root.group ||
            current.session !== root.session ||
            current.namespace !== root.namespace ||
            current.state === 'Z' ||
            BigInt(current.started) < BigInt(root.started)
        )
            return false;
        if (current.pid === root.pid) return sameProcess(current, root);
        visited.add(current.pid);
    }
    return false;
}

const portHex = '0BB8';
const backendHex = '0C83';
const boundAddress = '0100007F:' + portHex;
const backendAddress = '0100007F:' + backendHex;
/** @param {TcpRow} row */
const isLaunchListener = (row) =>
    row.state === '0A' && (row.local.endsWith(':' + portHex) || row.local.endsWith(':' + backendHex));

/** @param {Snapshot} snapshot @param {OwnedProcess} root @param {string} app @param {string} temp @param {'front' | 'backend'} role @param {Listener} [prior] */
function selectListener(snapshot, root, app, temp, role, prior) {
    const hexPort = role === 'front' ? portHex : backendHex;
    const address = role === 'front' ? boundAddress : backendAddress;
    const listeners = snapshot.tcp.filter((row) => row.state === '0A' && row.local.endsWith(':' + hexPort));
    if (!listeners.length) {
        if (prior) fail('ownership');
        return undefined;
    }
    if (
        listeners.length !== 1 ||
        listeners[0].family !== 4 ||
        listeners[0].local !== address ||
        listeners[0].remote !== '00000000:0000' ||
        listeners[0].uid !== root.uid ||
        listeners[0].inode === '0'
    )
        fail('ownership', role === 'front' ? guardSites.frontShape : guardSites.backendShape);
    const listener = listeners[0];
    const owners = snapshot.owners.get(listener.inode) ?? [];
    if (owners.length !== 1) {
        if (!owners.length && !prior) return undefined;
        fail('ownership', guardSites.listenerOwnerCount);
    }
    const owner = snapshot.processes.get(owners[0]);
    const expectedCwd = role === 'front' ? app : join(temp, 'meteor-local', 'build', 'programs', 'server');
    if (!owner || owner.cwd !== expectedCwd || !inOwnedTree(owner, root, snapshot.processes))
        fail('ownership', guardSites.listenerOwnerTree);
    if (role === 'front' && owner.pid !== root.pid) fail('ownership', guardSites.frontRole);
    if (
        role === 'backend' &&
        (owner.pid === root.pid ||
            owner.ppid !== root.pid ||
            owner.bundleEntry !== join(temp, 'meteor-local', 'build', 'main.js'))
    )
        fail('ownership', guardSites.backendRole);
    if (prior && (prior.inode !== listener.inode || !sameProcess(prior.owner, owner))) fail('ownership');
    return { inode: listener.inode, owner };
}

/** @param {Snapshot} snapshot @param {OwnedProcess} root @param {string} app @param {string} temp @param {Listeners} [prior] @returns {Listeners | undefined} */
export function selectListeners(snapshot, root, app, temp, prior) {
    const front = selectListener(snapshot, root, app, temp, 'front', prior?.front);
    const backend = selectListener(snapshot, root, app, temp, 'backend', prior?.backend);
    if (!front || !backend) return undefined;
    if (front.owner.pid === backend.owner.pid || front.inode === backend.inode)
        fail('ownership', guardSites.listenerPair);
    return { front, backend };
}

/** @param {Snapshot} snapshot @param {Listener} listener @param {SocketAddress} socket */
export function verifyConnected(snapshot, listener, socket) {
    if (
        socket.remoteAddress !== host ||
        socket.localAddress !== host ||
        socket.remotePort !== port ||
        socket.localPort === undefined ||
        !Number.isInteger(socket.localPort) ||
        socket.localPort < 1 ||
        socket.localPort > 65535
    )
        fail('ownership');
    const peer = '0100007F:' + socket.localPort.toString(16).toUpperCase().padStart(4, '0');
    const accepted = snapshot.tcp.filter(
        (row) => row.family === 4 && row.state === '01' && row.local === boundAddress && row.remote === peer
    );
    if (!accepted.length) return undefined;
    if (accepted.length !== 1 || accepted[0].uid !== listener.owner.uid || accepted[0].inode === '0') fail('ownership');
    const owners = snapshot.owners.get(accepted[0].inode) ?? [];
    if (!owners.length) return undefined;
    if (owners.length !== 1 || owners[0] !== listener.owner.pid) fail('ownership');
    const owner = snapshot.processes.get(owners[0]);
    if (!owner || !sameProcess(owner, listener.owner)) fail('ownership');
    return accepted[0].inode;
}

/** @type {readonly Readonly<WireCase>[]} */
export const wireCases = Object.freeze([
    Object.freeze({ label: 'live-get', method: 'GET', target: '/livez', status: 200, body: 'ok\n' }),
    Object.freeze({ label: 'live-head', method: 'HEAD', target: '/livez', status: 200, body: 'ok\n' }),
    Object.freeze({ label: 'ready-get', method: 'GET', target: '/readyz', status: 200, body: 'ok\n' }),
    Object.freeze({ label: 'ready-head', method: 'HEAD', target: '/readyz', status: 200, body: 'ok\n' }),
    Object.freeze({
        label: 'ready-method',
        method: 'POST',
        target: '/readyz',
        status: 405,
        body: 'method not allowed\n',
    }),
    Object.freeze({
        label: 'alias-method',
        method: 'POST',
        target: '/readyz?probe=1',
        status: 404,
        body: 'not found\n',
    }),
    Object.freeze({ label: 'alias-head', method: 'HEAD', target: '/livez/', status: 404, body: 'not found\n' }),
]);

/** @param {WireCase} test */
export function rawRequest(test) {
    if (!wireCases.includes(test)) fail('wire');
    const length = test.method === 'POST' ? 'Content-Length: 0\r\n' : '';
    return (
        test.method +
        ' ' +
        test.target +
        ' HTTP/1.1\r\nHost: ' +
        host +
        ':' +
        port +
        '\r\nConnection: close\r\n' +
        length +
        '\r\n'
    );
}

/** @param {WireCase} test @returns {WireReader} */
export function createWireReader(test) {
    if (!wireCases.includes(test)) fail('wire');
    let wire = Buffer.alloc(0);
    let headerEnd = -1;
    return {
        add(chunk) {
            if (wire.length + chunk.length > maxHeader + maxBody + 4) fail('wire');
            wire = Buffer.concat([wire, chunk]);
            headerEnd = wire.indexOf('\r\n\r\n');
            if (
                headerEnd > maxHeader ||
                (headerEnd === -1 && wire.length > maxHeader + 3) ||
                (headerEnd !== -1 && wire.length - headerEnd - 4 > maxBody)
            )
                fail('wire');
        },
        finish() {
            if (headerEnd < 0) fail('wire');
            const [statusLine, ...lines] = wire.subarray(0, headerEnd).toString('latin1').split('\r\n');
            const status = /^HTTP\/1\.1 (\d{3}) [\x20-\x7e]+$/u.exec(statusLine);
            if (!status || Number(status[1]) !== test.status) fail('wire');
            const expected = new Map([
                ['content-type', 'text/plain; charset=utf-8'],
                ['cache-control', 'no-store'],
                ['content-length', String(Buffer.byteLength(test.body))],
            ]);
            if (test.status === 405) expected.set('allow', 'GET, HEAD');
            for (const line of lines) {
                const field = /^([!#$%&'*+.^_`|~0-9A-Za-z-]+):([\t -~]*)$/u.exec(line);
                if (!field) fail('wire');
                const name = field[1].toLowerCase();
                if (['location', 'content-encoding', 'transfer-encoding'].includes(name)) fail('wire');
                if (['content-type', 'cache-control', 'content-length', 'allow'].includes(name)) {
                    if (expected.get(name) !== field[2].trim()) fail('wire');
                    expected.delete(name);
                }
            }
            const wanted = Buffer.from(test.method === 'HEAD' ? '' : test.body);
            if (expected.size || !wire.subarray(headerEnd + 4).equals(wanted)) fail('wire');
        },
    };
}

/** @param {{ now: () => number }} ports @param {number} limit */
function requireTime(ports, limit) {
    if (ports.now() >= limit) fail('deadline');
}

/** @template T @param {{ now: () => number, pause: (ms: number) => Promise<void> }} ports @param {number} limit @param {() => (T | undefined)} read @returns {Promise<T>} */
async function observe(ports, limit, read) {
    while (ports.now() < limit) {
        const value = read();
        requireTime(ports, limit);
        if (value !== undefined) return value;
        await ports.pause(Math.min(20, limit - ports.now()));
    }
    return fail('deadline');
}

/** @template {Launch} L @param {Invocation} input @param {Ports<L>} ports */
export async function runHostedSmoke(input, ports) {
    let phase = 'invocation';
    /** @type {L | undefined} */
    let launch;
    /** @type {Listeners | undefined} */
    let listener;
    /** @type {string | undefined} */
    let temp;
    let failure;
    try {
        const identity = validateInvocation(input.env, input.platform, input.arch, input.argv);
        phase = 'checkout';
        const checkout = ports.checkout();
        verifyCheckout(identity, checkout);
        ports.log(
            `health-wire-source ${identity.event} ${identity.revision} ${identity.head} ${identity.run} ${identity.attempt}`
        );
        const app = join(checkout.root, 'meteor-app');
        phase = 'launch';
        temp = ports.reserve();
        if (ports.tcp().some(isLaunchListener)) fail('listener');
        const limit = ports.now() + launchBudget;
        // Keep the returned handle before capture or record can fail.
        const launched = ports.spawn(temp, app);
        launch = launched;
        phase = 'root-capture';
        const root = await observe(ports, limit, () => ports.root(launched));
        launched.root = root;
        ports.record(temp, identity, root);
        phase = 'listener';
        const ownTemp = temp;
        /** @param {Listeners} [prior] @param {WireSocket} [socket] */
        const readOwnership = (prior, socket) => {
            phase = 'snapshot';
            const snapshot = ports.snapshot(launched);
            const pair = selectListeners(snapshot, root, app, ownTemp, prior);
            const inode = socket && prior ? verifyConnected(snapshot, prior.front, socket) : undefined;
            phase = prior ? 'wire' : 'listener';
            return { pair, inode };
        };
        const listeners = await observe(ports, limit, () => readOwnership().pair);
        listener = listeners;
        ports.log('listener-owned');
        const wireLimit = ports.now() + wireBudget;
        phase = 'wire';
        for (const test of wireCases) {
            const exchangeLimit = Math.min(wireLimit, ports.now() + exchangeBudget);
            requireTime(ports, exchangeLimit);
            readOwnership(listeners);
            const socket = await ports.connect(exchangeLimit);
            try {
                const accepted = await observe(ports, exchangeLimit, () => readOwnership(listeners, socket).inode);
                if (readOwnership(listeners, socket).inode !== accepted) {
                    phase = 'snapshot';
                    fail('ownership');
                }
                requireTime(ports, exchangeLimit);
                const reader = createWireReader(test);
                await socket.exchange(rawRequest(test), reader, exchangeLimit);
                requireTime(ports, exchangeLimit);
                ports.log(test.label + ' ' + test.status);
            } finally {
                socket.close();
            }
            if (test === wireCases[2]) {
                const next = ports.now() + 1000;
                if (next >= wireLimit) fail('deadline');
                while (ports.now() < next) await ports.pause(next - ports.now());
            }
        }
    } catch (error) {
        const fallback = phase === 'root-capture' ? 'launch' : phase === 'snapshot' ? 'ownership' : phase;
        failure = error instanceof Error && failures.has(error.message) ? error.message : fallback;
        if (phase === 'root-capture' || phase === 'listener' || phase === 'snapshot' || phase === 'wire')
            ports.log('health-wire-phase ' + phase);
        if (phase === 'snapshot' && listener === undefined) {
            const site = typeof error === 'object' && error !== null ? observedGuardSites.get(error) : undefined;
            ports.log('health-wire-guard ' + (site ?? 'unknown'));
        }
    } finally {
        if (temp !== undefined) {
            try {
                if (launch !== undefined) await ports.cleanup(launch, listener);
                ports.remove(temp);
            } catch {
                failure = failure ?? 'cleanup';
                ports.log('health-wire-phase cleanup');
                ports.log('cleanup-failed');
            }
        }
        if (failure !== undefined && launch !== undefined) {
            try {
                void Promise.resolve(ports.release(launch)).catch(() => {});
            } catch {
                // The failure is already recorded. Do not replace it with a callback error.
            }
        }
    }
    ports.log(failure === undefined ? 'health-wire-pass' : 'health-wire-fail ' + failure);
    return failure === undefined;
}

/** @param {string} path */
function readBounded(path, maximum = maxTable) {
    const fd = openSync(path, 'r');
    try {
        const storage = Buffer.alloc(maximum + 1);
        let size = 0;
        while (size < storage.length) {
            const read = readSync(fd, storage, size, storage.length - size, null);
            if (!read) break;
            size += read;
        }
        if (size > maximum) fail('ownership', guardSites.inputByteCap);
        return storage.subarray(0, size).toString('utf8');
    } finally {
        closeSync(fd);
    }
}

/** @param {number} ms @returns {Promise<void>} */
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const now = () => performance.now();
const tcp = () => [
    ...readTcpTable(
        guardRead(guardSites.tcp4Read, () => readBounded('/proc/net/tcp')),
        4
    ),
    ...readTcpTable(
        guardRead(guardSites.tcp6Read, () => readBounded('/proc/net/tcp6')),
        6
    ),
];

/** @param {unknown} error */
const vanished = (error) =>
    error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ESRCH');

/** @param {number} pid @returns {OwnedProcess | undefined} */
function processInfo(pid) {
    try {
        const path = '/proc/' + pid;
        const first = readProcStat(readBounded(path + '/stat', 8192));
        if (first.pid !== pid) fail('ownership', guardSites.hydrationIdentity);
        const status = /^Uid:\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)$/mu.exec(readBounded(path + '/status', 32768));
        if (!status || !status.slice(1).every((id) => id === status[1]))
            fail('ownership', guardSites.hydrationIdentity);
        const info = {
            ...first,
            uid: Number(status[1]),
            cwd: readlinkSync(path + '/cwd'),
            namespace: readlinkSync(path + '/ns/net'),
        };
        const last = readProcStat(readBounded(path + '/stat', 8192));
        if (!sameProcess(info, { ...info, ...last }) || last.ppid !== first.ppid)
            fail('ownership', guardSites.hydrationIdentity);
        return { ...info, state: last.state };
    } catch (error) {
        if (vanished(error)) return undefined;
        throw error;
    }
}

/** @param {RuntimeLaunch} launch @returns {Snapshot} */
function makeSnapshot(launch) {
    const root = launch.root;
    if (!root) fail('ownership', guardSites.rootIdentity);
    const limit = now() + scanBudget;
    const entries = guardRead(guardSites.cohortRead, () => readdirSync('/proc')).filter((name) =>
        /^[1-9][0-9]*$/u.test(name)
    );
    if (entries.length > maxProcesses) fail('ownership', guardSites.cohortCap);
    const rows = tcp();
    const candidateInodes = new Set(
        rows.filter((row) => row.local === boundAddress || row.local === backendAddress).map((row) => row.inode)
    );
    const processes = new Map();
    const owners = new Map();
    /** @type {Map<string, string>} */
    const ownedFdLinks = new Map();
    let descriptors = 0;
    for (const name of entries) {
        if (now() >= limit) fail('ownership', guardSites.scanDeadline);
        const path = '/proc/' + name;
        try {
            // Group membership is read before cwd/netns/FDs. Those can be inaccessible on
            // unrelated or exiting processes, and are required only for this launch's proof.
            const listed = readProcStat(guardRead(guardSites.cohortStat, () => readBounded(path + '/stat', 8192)));
            const sameUid = guardRead(guardSites.cohortUid, () => statSync(path)).uid === root.uid;
            if (listed.group === root.group) {
                if (!sameUid || listed.state === 'Z') fail('ownership', guardSites.cohortMemberIdentity);
                const process = guardRead(guardSites.hydrationRead, () => processInfo(Number(name)));
                if (!process || process.state === 'Z' || process.started !== listed.started)
                    fail('ownership', guardSites.cohortMemberChanged);
                const args = guardRead(guardSites.entryRead, () => readBounded(path + '/cmdline', 32768)).split('\0');
                const expectedEntry = join(launch.temp, 'meteor-local', 'build', 'main.js');
                if (args.filter((arg) => arg === expectedEntry).length === 1 && args.at(-2) === expectedEntry) {
                    if (
                        guardRead(guardSites.entryRead, () => realpathSync(expectedEntry)) !== expectedEntry ||
                        !guardRead(guardSites.entryRead, () => statSync(expectedEntry)).isFile()
                    )
                        fail('ownership', guardSites.entryBinding);
                    process.bundleEntry = expectedEntry;
                }
                processes.set(process.pid, process);
            }
            if (sameUid && candidateInodes.size > 0 && listed.state !== 'Z') {
                for (const fd of guardRead(guardSites.descriptorRead, () => readdirSync(path + '/fd'))) {
                    if (++descriptors > maxDescriptors) fail('ownership', guardSites.descriptorCap);
                    if (now() >= limit) fail('ownership', guardSites.scanDeadline);
                    const fdPath = path + '/fd/' + fd;
                    let link;
                    try {
                        link = guardRead(guardSites.descriptorRead, () => readlinkSync(fdPath));
                    } catch (error) {
                        if (vanished(error)) continue;
                        throw error;
                    }
                    const match = /^socket:\[(\d+)\]$/u.exec(link);
                    if (match && candidateInodes.has(match[1])) {
                        const ids = owners.get(match[1]) ?? [];
                        if (!ids.includes(Number(name))) ids.push(Number(name));
                        owners.set(match[1], ids);
                        ownedFdLinks.set(`${match[1]}:${name}`, fdPath);
                    }
                }
                const checked = readProcStat(
                    guardRead(guardSites.descriptorRead, () => readBounded(path + '/stat', 8192))
                );
                if (checked.started !== listed.started) fail('ownership', guardSites.descriptorDrift);
            }
        } catch (error) {
            if (!vanished(error)) throw error;
            if (processes.has(Number(name)) || [...owners.values()].some((ids) => ids.includes(Number(name))))
                fail('ownership', guardSites.attributedProcessVanished);
        }
    }
    const current = processes.get(root.pid);
    if (current && !sameProcess(current, root)) fail('ownership', guardSites.rootIdentity);
    if (!current || launch.exited || launch.failed) fail('ownership', guardSites.rootIdentity);
    // Confirm each matching FD still points at the same inode at publication time.
    for (const [inode, ids] of owners) {
        for (const pid of ids) {
            const witness = ownedFdLinks.get(`${inode}:${pid}`);
            if (!witness || guardRead(guardSites.descriptorRead, () => readlinkSync(witness)) !== `socket:[${inode}]`)
                fail('ownership', guardSites.descriptorDrift);
        }
    }
    if (now() >= limit) fail('ownership', guardSites.scanDeadline);
    for (const process of processes.values()) {
        if (now() >= limit) fail('ownership', guardSites.scanDeadline);
        if (!inOwnedTree(process, root, processes)) continue;
        const known = launch.known.get(process.pid);
        if (known && !sameProcess(known, process)) fail('ownership', guardSites.knownIdentity);
        if (!known && launch.known.size >= maxProcesses) fail('ownership', guardSites.knownCap);
        launch.known.set(process.pid, process);
    }
    return { tcp: rows, processes, owners };
}

/** @param {string} parent @param {string} child */
function below(parent, child) {
    const portion = relative(parent, child);
    return portion !== '' && portion !== '..' && !portion.startsWith('../') && !portion.startsWith('/');
}

function checkoutFacts() {
    /** @param {...string} args */
    const git = (...args) =>
        execFileSync('/usr/bin/git', args, {
            cwd: workspace,
            env: { HOME: home, PATH: '/usr/bin:/bin', LANG: 'C', GIT_OPTIONAL_LOCKS: '0', GIT_CONFIG_NOSYSTEM: '1' },
            encoding: 'utf8',
            timeout: 3000,
            maxBuffer: maxTable,
            stdio: ['ignore', 'pipe', 'ignore'],
        });
    const root = git('rev-parse', '--show-toplevel').trim();
    const revision = git('rev-parse', 'HEAD').trim();
    const header = git('cat-file', 'commit', 'HEAD').split('\n\n', 1)[0];
    const parents = [...header.matchAll(/^parent ([0-9a-f]{40})$/gmu)].map((match) => match[1]);
    const tracked = git('status', '--porcelain=v1', '--untracked-files=no', '--ignore-submodules=none');
    const other = git('ls-files', '--others', '--exclude-standard');
    if (
        git('ls-files', '-v')
            .split('\n')
            .some((line) => line !== '' && !line.startsWith('H '))
    )
        fail('checkout');
    const allowedIgnored = new Set(['node_modules/', 'meteor-app/node_modules/', 'meteor-app/.meteor/local/']);
    for (const row of git('status', '--porcelain=v1', '--ignored=matching', '--untracked-files=normal').split('\n')) {
        if (!row.startsWith('!! ')) continue;
        const path = row.slice(3);
        if (!allowedIgnored.has(path) || realpathSync(join(workspace, path)) !== join(workspace, path.slice(0, -1))) {
            fail('checkout');
        }
    }
    if (
        realpathSync(workspace) !== workspace ||
        realpathSync(join(workspace, 'meteor-app')) !== join(workspace, 'meteor-app')
    ) {
        fail('checkout');
    }
    return {
        working: realpathSync(process.cwd()),
        root,
        revision,
        parents,
        tracked,
        other,
        release: readBounded(join(workspace, 'meteor-app/.meteor/release'), 128),
    };
}

/** @param {string} temp @param {string} app @returns {RuntimeLaunch} */
function startMeteor(temp, app) {
    const executable = realpathSync(home + '/.meteor/meteor');
    if (
        !below(home + '/.meteor/packages/meteor-tool', executable) ||
        basename(executable) !== 'meteor' ||
        !statSync(executable).isFile()
    )
        fail('launch');
    const child = spawn(executable, ['run', '--port', host + ':' + port, '--app-port', host + ':' + backendPort], {
        detached: true,
        cwd: app,
        env: fixedChildEnvironment(temp),
        stdio: 'ignore',
    });
    /** @type {RuntimeLaunch} */
    const launch = { child, root: undefined, exited: false, failed: false, temp, known: new Map() };
    child.once('exit', () => {
        launch.exited = true;
    });
    child.on('error', () => {
        launch.failed = true;
    });
    return launch;
}

/** @param {RuntimeLaunch} launch */
function captureRoot(launch) {
    if (launch.exited || launch.failed) fail('launch');
    const pid = launch.child.pid;
    if (pid === undefined) return undefined;
    const info = processInfo(pid);
    if (!info) return undefined;
    if (
        info.ppid !== process.pid ||
        info.group !== pid ||
        info.session !== pid ||
        info.uid !== process.getuid?.() ||
        info.cwd !== join(workspace, 'meteor-app') ||
        info.namespace !== readlinkSync('/proc/self/ns/net') ||
        info.state === 'Z'
    )
        fail('launch');
    launch.known.set(info.pid, info);
    return info;
}

/** @param {Snapshot} snapshot @param {OwnedProcess} root */
export function cleanupMembers(snapshot, root) {
    // Absence of the root cannot authorize an orphan, even if its group matches.
    for (const process of snapshot.processes.values()) {
        if (!inOwnedTree(process, root, snapshot.processes)) fail('cleanup');
    }
    return [...snapshot.processes.values()].sort((a, b) => Number(a.pid === root.pid) - Number(b.pid === root.pid));
}

/** @param {OwnedProcess} member @param {OwnedProcess} root @param {(pid: number) => OwnedProcess | undefined} read */
export function revalidateCleanupMember(member, root, read) {
    const record = read(member.pid);
    if (!record) return false;
    if (!sameProcess(record, member)) fail('cleanup');
    const chain = new Map([[record.pid, record]]);
    let cursor = record;
    while (cursor.pid !== root.pid) {
        const parent = read(cursor.ppid);
        if (!parent || chain.has(parent.pid) || chain.size >= maxProcesses) fail('cleanup');
        chain.set(parent.pid, parent);
        cursor = parent;
    }
    if (!inOwnedTree(record, root, chain)) fail('cleanup');
    return true;
}

/** @param {KernelIdentity} stat @param {KernelIdentity} expected */
const sameKernelIdentity = (stat, expected) =>
    stat.pid === expected.pid &&
    stat.started === expected.started &&
    stat.group === expected.group &&
    stat.session === expected.session;

/** @param {number} pid @param {CleanupReads} reads */
function confirmAbsence(pid, reads) {
    reads.checkTime();
    if (reads.readStat(pid) !== undefined) fail('cleanup');
}

/** @param {number[]} cohort @param {OwnedProcess} root @param {Map<number, OwnedProcess>} known
 * @param {boolean} allowNew @param {CleanupReads} reads
 */
export function observeCleanupMembers(cohort, root, known, allowNew, reads) {
    /** @type {Map<number, OwnedProcess>} */
    const pending = new Map();
    /** @type {Map<number, OwnedProcess>} */
    const live = new Map();
    const candidates = new Set([...cohort, ...known.keys()]);
    if (candidates.size > maxProcesses) fail('cleanup');
    for (const pid of candidates) {
        reads.checkTime();
        const expected = known.get(pid);
        const stat = reads.readStat(pid);
        if (!stat) {
            if (expected) confirmAbsence(pid, reads);
            continue;
        }
        if (stat.pid !== pid || (expected && !sameKernelIdentity(stat, expected))) fail('cleanup');
        if (!expected && stat.group !== root.group) continue;
        if (stat.session !== root.session) fail('cleanup');

        const uid = reads.readUid(pid);
        if (stat.state === 'Z' || uid === undefined) {
            if (!expected) fail('cleanup');
            reads.checkTime();
            const last = reads.readStat(pid);
            if (!last) {
                confirmAbsence(pid, reads);
                continue;
            }
            if (uid !== expected.uid || !sameKernelIdentity(last, expected) || last.state !== 'Z') fail('cleanup');
            pending.set(pid, expected);
            continue;
        }

        if (uid !== root.uid || (!expected && !allowNew)) fail('cleanup');
        reads.checkTime();
        const process = reads.readProcess(pid);
        if (!process) {
            if (!expected) fail('cleanup');
            reads.checkTime();
            const last = reads.readStat(pid);
            if (last) {
                if (!sameKernelIdentity(last, expected) || last.state !== 'Z') fail('cleanup');
                pending.set(pid, expected);
            } else confirmAbsence(pid, reads);
            continue;
        }
        if (!sameKernelIdentity(process, stat) || process.uid !== uid || (expected && !sameProcess(process, expected)))
            fail('cleanup');
        if (process.state === 'Z') {
            if (!expected) fail('cleanup');
        } else {
            live.set(pid, process);
        }
        pending.set(pid, process);
    }
    reads.checkTime();
    return { pending, live };
}

/** @param {OwnedProcess} root @param {Map<number, OwnedProcess>} known @param {CleanupPorts} ports @param {Listeners} [listener] */
export async function terminateOwnedLaunch(root, known, ports, listener) {
    const captured = known.get(root.pid);
    if (!captured || !sameProcess(captured, root)) fail('cleanup');
    /** @param {boolean} allowNew @param {number} deadline */
    const observe = (allowNew, deadline) => {
        const reads = ports.reads(Math.min(deadline, ports.now() + scanBudget));
        const cohort = ports.cohort();
        if (cohort.length > maxProcesses) fail('cleanup');
        const { pending, live } = observeCleanupMembers(cohort, root, known, allowNew, reads);
        const rows = ports.tcp();
        reads.checkTime();
        const members = cleanupMembers({ tcp: rows, owners: new Map(), processes: live }, root);
        reads.checkTime();
        return { pending, members, rows };
    };
    const { members } = observe(true, Infinity);
    for (const member of members) known.set(member.pid, member);
    const limit = ports.now() + exchangeBudget;
    const reads = ports.reads(limit);
    for (const member of members) {
        const expected = new Map([[member.pid, member]]);
        if (
            !revalidateCleanupMember(member, root, (pid) => {
                reads.checkTime();
                return pid === member.pid
                    ? observeCleanupMembers([], root, expected, false, reads).live.get(pid)
                    : reads.readProcess(pid);
            })
        )
            continue;
        reads.checkTime();
        ports.signal(member);
    }
    do {
        const state = observe(false, limit);
        if (ports.exited() && state.pending.size === 0) {
            if (
                state.rows.some(isLaunchListener) ||
                (listener &&
                    state.rows.some(
                        (row) => row.inode === listener.front.inode || row.inode === listener.backend.inode
                    ))
            )
                fail('cleanup');
            return;
        }
        await ports.pause(20);
    } while (ports.now() < limit);
    fail('cleanup');
}

/** @template T @param {() => T} read */
function readIfPresent(read) {
    try {
        return read();
    } catch (error) {
        if (vanished(error)) return undefined;
        throw error;
    }
}

/** @param {number} limit @returns {CleanupReads} */
function cleanupReads(limit) {
    return {
        readStat: (pid) => readIfPresent(() => readProcStat(readBounded('/proc/' + pid + '/stat', 8192))),
        readUid: (pid) => readIfPresent(() => statSync('/proc/' + pid).uid),
        readProcess: processInfo,
        checkTime() {
            if (now() >= limit) fail('cleanup');
        },
    };
}

/** @param {RuntimeLaunch} launch @param {Listeners} [listener] */
async function cleanup(launch, listener) {
    const root = launch.root;
    if (!root) fail('cleanup');
    await terminateOwnedLaunch(
        root,
        launch.known,
        {
            now,
            pause,
            exited: () => launch.exited,
            reads: cleanupReads,
            cohort: () =>
                readdirSync('/proc')
                    .filter((name) => /^[1-9][0-9]*$/u.test(name))
                    .map(Number),
            tcp,
            signal(member) {
                if (member.pid === root.pid) {
                    if (!launch.child.kill('SIGTERM') && !launch.exited) fail('cleanup');
                } else {
                    process.kill(member.pid, 'SIGTERM');
                }
            },
        },
        listener
    );
}

/** @param {number} limit @returns {Promise<WireSocket>} */
function connect(limit) {
    return new Promise((resolve, reject) => {
        const socket = createConnection({ host, port, family: 4 });
        const rejectSocket = () => {
            socket.destroy();
            reject(new Error('wire'));
        };
        const timer = setTimeout(rejectSocket, Math.max(0, limit - now()));
        // This listener continues to guard the socket during accepted-FD attribution.
        let broken = false;
        socket.on('error', () => {
            broken = true;
            clearTimeout(timer);
            rejectSocket();
        });
        socket.once('connect', () => {
            clearTimeout(timer);
            resolve({
                localAddress: socket.localAddress,
                localPort: socket.localPort,
                remoteAddress: socket.remoteAddress,
                remotePort: socket.remotePort,
                close: () => socket.destroy(),
                exchange(request, reader, deadline) {
                    return new Promise((done, bad) => {
                        const failure = () => {
                            socket.destroy();
                            bad(new Error('wire'));
                        };
                        if (
                            broken ||
                            socket.destroyed ||
                            socket.readableEnded ||
                            socket.readableLength !== 0 ||
                            now() >= deadline
                        ) {
                            failure();
                            return;
                        }
                        let ended = false;
                        const deadlineTimer = setTimeout(failure, Math.max(0, deadline - now()));
                        socket.once('close', () => {
                            clearTimeout(deadlineTimer);
                            if (!ended) bad(new Error('wire'));
                        });
                        socket.on('data', (chunk) => {
                            try {
                                if (now() >= deadline) fail('deadline');
                                reader.add(chunk);
                            } catch {
                                failure();
                            }
                        });
                        socket.once('end', () => {
                            clearTimeout(deadlineTimer);
                            try {
                                if (now() >= deadline) fail('deadline');
                                reader.finish();
                                ended = true;
                                done(undefined);
                            } catch {
                                failure();
                            }
                        });
                        socket.write(request, 'ascii');
                    });
                },
            });
        });
    });
}

/** @returns {Ports<RuntimeLaunch>} */
function runtimePorts() {
    const owned = new Map();
    return {
        now,
        pause,
        tcp,
        connect,
        cleanup,
        release(launch) {
            launch.child.unref();
        },
        checkout: checkoutFacts,
        reserve() {
            if (realpathSync(runnerTemp) !== runnerTemp || statSync(runnerTemp).uid !== process.getuid?.())
                fail('launch');
            const temp = mkdtempSync(join(runnerTemp, 'inventory-health-wire-'));
            const info = lstatSync(temp);
            if (
                !info.isDirectory() ||
                (info.mode & 0o777) !== 0o700 ||
                info.uid !== process.getuid?.() ||
                realpathSync(temp) !== temp ||
                readdirSync(temp).length
            )
                fail('launch');
            owned.set(temp, info);
            mkdirSync(join(temp, 'meteor-local'), { mode: 0o700 });
            writeFileSync(join(temp, 'launch.json'), JSON.stringify({ stage: 'reserved' }) + '\n', {
                mode: 0o600,
                flag: 'wx',
            });
            return temp;
        },
        spawn: startMeteor,
        root: captureRoot,
        snapshot: makeSnapshot,
        record(temp, identity, root) {
            writeFileSync(join(temp, 'launch.json'), JSON.stringify({ stage: 'attributed', identity, root }) + '\n', {
                flag: 'a',
            });
        },
        remove(temp) {
            const initial = owned.get(temp);
            if (!initial || dirname(temp) !== runnerTemp || realpathSync(temp) !== temp) fail('cleanup');
            const current = lstatSync(temp);
            if (
                current.ino !== initial.ino ||
                current.dev !== initial.dev ||
                current.uid !== initial.uid ||
                !current.isDirectory() ||
                (current.mode & 0o777) !== 0o700
            )
                fail('cleanup');
            rmSync(temp, { recursive: true });
            owned.delete(temp);
        },
        log(message) {
            process.stdout.write(message + '\n');
        },
    };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const passed = await runHostedSmoke(
        { env: process.env, platform: process.platform, arch: process.arch, argv: process.argv.slice(2) },
        runtimePorts()
    );
    process.exitCode = passed ? 0 : 1;
}
