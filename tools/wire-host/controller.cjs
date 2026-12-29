'use strict';
// SOURCE/MOCK ONLY. No native runtime composition or active authorization is exported.
const { authority, NativeHeld } = require('../wire-native/gate.cjs');
const { createDocker, SOCKET, sterileEnv } = require('../wire-native/docker.cjs');
const { createJournal } = require('../wire-native/journal.cjs');
const { PINS, BOUNDS, configFor, plans } = require('../wire-w0/config.cjs');
const { validateReceipt } = require('./receipt.cjs');
const SOURCE_BASE = '380be52c34821eabfa03228f74fb688f9974627f';
const CONTRACT_KEYS = ['owner', 'bundleHash', 'sourceBase', 'startsAt', 'endsAt', 'cleanupEndsAt'];
const closed = (v, keys) =>
    v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).every((k) => keys.includes(k));
function createHostController() {
    const used = new Set();
    return Object.freeze({
        async run(options = {}, ports) {
            if (options.run !== true)
                return Object.freeze({ status: 'not-run', runtimeExecuted: false, ioStarted: false });
            if (!closed(options, ['run', 'mode', 'owner', 'bundleHash'])) throw new NativeHeld('invalid_options');
            const authorityGate = authority(options, ports); // null native contract rejects before any port operation.
            if (
                !authorityGate.mock ||
                ports.kind !== 'guarded-mock' ||
                ['io', 'bundle', 'preflight', 'clock'].some((k) => ports[k]?.kind !== 'guarded-mock')
            )
                throw new NativeHeld();
            const owner = authorityGate.owner,
                contract = ports.contract,
                root = `/private/tmp/inventory-wire-w0-bundle-${owner}`;
            if (
                !closed(contract, CONTRACT_KEYS) ||
                contract.owner !== owner ||
                contract.bundleHash !== options.bundleHash ||
                contract.sourceBase !== SOURCE_BASE ||
                !['startsAt', 'endsAt', 'cleanupEndsAt'].every((k) => Number.isSafeInteger(contract[k])) ||
                contract.startsAt < 0 ||
                contract.endsAt <= contract.startsAt ||
                contract.endsAt - contract.startsAt > BOUNDS.stageMs ||
                contract.cleanupEndsAt <= contract.endsAt ||
                contract.cleanupEndsAt - contract.endsAt > 120000
            )
                throw new NativeHeld('invalid_contract');
            let phase = 'run',
                last = contract.startsAt;
            const check = () => {
                authorityGate.assert();
                const now = ports.clock.now();
                if (
                    !Number.isSafeInteger(now) ||
                    now < last ||
                    now < contract.startsAt ||
                    now > (phase === 'cleanup' ? contract.cleanupEndsAt : contract.endsAt)
                )
                    throw new NativeHeld('lease_expired');
                last = now;
            };
            check();
            if (used.has(owner)) throw new NativeHeld('owner_reused');
            used.add(owner);
            const gate = Object.freeze({ ...authorityGate, assert: check });
            const step = async (fn) => {
                check();
                const value = await ports.clock.bound(fn, BOUNDS.caseMs);
                check();
                return value;
            };
            const resources = [],
                retained = [],
                removed = [],
                events = [];
            let ambiguous = false,
                reason = null,
                proof = null,
                ioStarted = false;
            const note = (code, role) => {
                if (events.length >= 128) throw new NativeHeld('receipt_capacity');
                events.push(Object.freeze({ code, role }));
            };
            const journal = createJournal({ gate, io: ports.io, owner, bundleHash: options.bundleHash });
            const docker = createDocker({ gate, io: ports.io, owner, bundleRoot: root, journal });
            const acquire = async (kind, role, plan) => {
                let id;
                try {
                    id = await step(() =>
                        kind === 'volume' ? docker.createVolume(plan) : docker.createContainer(plan)
                    );
                } catch {
                    ambiguous = true;
                    retained.push({ kind, role, code: 'late_creation_unknown' });
                    throw new NativeHeld('creation_unknown');
                }
                const r = { kind, role, id, captured: false };
                resources.push(r);
                const info = await step(() => docker.inspect(kind, id));
                await step(() => journal.capture({ ...info, kind, role, mounts: info.mounts ?? [] }));
                r.captured = true;
                note('captured', role);
                return id;
            };
            const fixedCommand = async (args) => {
                const value = await step(() =>
                    ports.io.execFixed(
                        '/usr/local/bin/docker',
                        ['--host', SOCKET, '--config', journal.root + '/docker-config', ...args],
                        { shell: false, env: sterileEnv(), timeoutMs: BOUNDS.caseMs, maxBytes: 1048576 }
                    )
                );
                if (!value || value.status !== 0 || typeof value.stdout !== 'string')
                    throw new NativeHeld('entry_unknown');
                return value.stdout;
            };
            try {
                ioStarted = true;
                const artifact = await step(() =>
                    ports.bundle.verify({ prepare: true, owner, manifestHash: options.bundleHash })
                );
                if (
                    !closed(artifact, ['status', 'root', 'manifestHash', 'fileCount', 'bytes', 'runtimeExecuted']) ||
                    artifact.status !== 'verified-local-only' ||
                    artifact.root !== root ||
                    artifact.manifestHash !== options.bundleHash ||
                    artifact.runtimeExecuted !== false ||
                    !Number.isSafeInteger(artifact.fileCount) ||
                    artifact.fileCount < 2 ||
                    artifact.fileCount > 5001 ||
                    !Number.isSafeInteger(artifact.bytes) ||
                    artifact.bytes < 1 ||
                    artifact.bytes > 100 * 1024 * 1024
                )
                    throw new NativeHeld('bundle_preflight');
                const config = configFor(owner),
                    pre = await step(() =>
                        ports.preflight.inspect({
                            owner,
                            namespace: config.namespace,
                            sourceBase: SOURCE_BASE,
                            pins: PINS,
                        })
                    );
                if (
                    !pre ||
                    pre.kind !== 'MOCK_RESOURCE_CAPABILITY' ||
                    pre.owner !== owner ||
                    pre.namespace !== config.namespace ||
                    pre.sourceBase !== SOURCE_BASE ||
                    pre.freshOwner !== true ||
                    pre.socket !== SOCKET ||
                    pre.socketVerified !== true ||
                    pre.network !== 'none' ||
                    !Array.isArray(pre.publishedPorts) ||
                    pre.publishedPorts.length !== 0 ||
                    pre.driverVersion !== '4.17.2' ||
                    pre.bsonVersion !== '4.7.2' ||
                    pre.mongoVersion !== '4.4.29'
                )
                    throw new NativeHeld('capability_preflight');
                if (
                    !Number.isSafeInteger(pre.memoryAvailable) ||
                    pre.memoryAvailable < BOUNDS.minMemory ||
                    !Number.isSafeInteger(pre.diskAvailable) ||
                    pre.diskAvailable < BOUNDS.minDisk
                )
                    throw new NativeHeld('resource_preflight');
                if (
                    Object.entries(PINS).some(([k, v]) => pre.pins?.[k] !== v) ||
                    !Array.isArray(pre.images) ||
                    pre.images.length !== 2 ||
                    ![PINS.mongoImage, PINS.runnerImage].every((d) =>
                        pre.images.some((x) => closed(x, ['digest', 'present']) && x.digest === d && x.present === true)
                    )
                )
                    throw new NativeHeld('image_or_hash_preflight');
                await step(() => journal.initialize());
                for (const role of ['data', 'config'])
                    await acquire('volume', role, { owner, name: `inventory-wire-w0-${owner}-${role}` });
                const anchor = await acquire('container', 'anchor', plans(config).anchor);
                await step(() => docker.start(anchor));
                const volumeRefs = [
                    { id: `inventory-wire-w0-${owner}-data`, target: '/data/db' },
                    { id: `inventory-wire-w0-${owner}-config`, target: '/data/configdb' },
                ];
                const topology = plans(config, anchor, volumeRefs);
                const mongo = await acquire('container', 'mongo', { ...topology.mongo, anchorId: anchor });
                await step(() => docker.start(mongo));
                await step(() => docker.initializeReplica(mongo));
                let primary = false;
                const readinessEnd = ports.clock.now() + BOUNDS.caseMs;
                for (let n = 0; n < 10; n++) {
                    const status = await step(() => docker.primaryStatus(mongo));
                    if (ports.clock.now() > readinessEnd) throw new NativeHeld('readiness_failed');
                    if (status.primary) {
                        primary = true;
                        break;
                    }
                    await step(() => ports.clock.sleep(100));
                }
                if (!primary) throw new NativeHeld('readiness_failed');
                const runner = await acquire('container', 'runner', { ...topology.runner, anchorId: anchor });
                await step(() => docker.start(runner));
                // Starting the runner executes its fixed entry once. Never docker-exec a second body.
                if ((await fixedCommand(['wait', runner])).trim() !== '0') throw new NativeHeld('entry_unknown');
                await step(() => docker.inspect('container', runner));
                proof = validateReceipt(await fixedCommand(['logs', '--tail', '1', runner]));
                note('completed', 'runner');
            } catch (error) {
                const safe = new Set([
                    'bundle_preflight',
                    'capability_preflight',
                    'resource_preflight',
                    'image_or_hash_preflight',
                    'lease_expired',
                    'creation_unknown',
                    'readiness_failed',
                    'child_receipt_invalid',
                    'entry_unknown',
                ]);
                reason = safe.has(error?.code) ? error.code : 'operation_failed';
            } finally {
                phase = 'cleanup';
                let retainDependencies = ambiguous;
                for (const r of [...resources].reverse()) {
                    if (retainDependencies || !r.captured) {
                        retained.push({
                            kind: r.kind,
                            role: r.role,
                            id: r.id,
                            code: 'ownership_or_dependency_unknown',
                        });
                        retainDependencies = true;
                        continue;
                    }
                    try {
                        check();
                        const exists = await step(() => docker.existence(r.kind, r.id));
                        if (exists === 'unknown') throw new NativeHeld('existence_unknown');
                        if (exists === 'present') {
                            await step(() => docker.inspect(r.kind, r.id));
                            if (r.kind === 'container') {
                                await step(() => docker.stop(r.id));
                                await step(() => docker.removeContainer(r.id));
                            } else await step(() => docker.removeVolume(r.id));
                            if ((await step(() => docker.existence(r.kind, r.id))) !== 'absent')
                                throw new NativeHeld('cleanup_unknown');
                        }
                        removed.push({ kind: r.kind, role: r.role, id: r.id });
                        note('removed', r.role);
                    } catch {
                        retainDependencies = true;
                        retained.push({ kind: r.kind, role: r.role, id: r.id, code: 'cleanup_unknown' });
                    }
                }
            }
            return Object.freeze({
                status: reason
                    ? 'source-mock-failed'
                    : retained.length
                      ? 'source-mock-retained'
                      : 'source-mock-completed',
                reason,
                runtimeExecuted: false,
                ioStarted,
                owner,
                sourceBase: SOURCE_BASE,
                bundleHash: options.bundleHash,
                proof: reason ? null : proof,
                removed,
                retained,
                events,
            });
        },
    });
}
module.exports = { createHostController, SOURCE_BASE };
