'use strict';
const { nativeAuthority, validateRecord, phaseGuard, closed } = require('./record.cjs');
const { NativeHeld } = require('../wire-native/gate.cjs');
const { createIntegrationDocker } = require('./docker.cjs');
const { ownershipSnapshot } = require('./ownership.cjs');
const { positiveResources, positiveUsage } = require('./resources.cjs');
const { validateNativeReceipt } = require('./proof.cjs');
const { configFor, plans, BOUNDS, PINS } = require('../wire-w0/config.cjs');
function createController() {
    const used = new Set();
    const engine = async (cap, ports) => {
        cap.assertRun();
        if (used.has(cap.owner)) throw new NativeHeld('owner_reused');
        used.add(cap.owner);
        const step = async (fn) => {
            cap.assertRun();
            const result = await ports.clock.bound(fn, BOUNDS.caseMs);
            cap.assertRun();
            meter?.assert();
            return result;
        };
        const resources = [],
            retained = [],
            removed = [];
        let uncertain = false,
            proof = null,
            reason = null,
            meter = null,
            sequence = 0,
            lastResourceAt = null;
        const root = `/private/tmp/inventory-wire-w0-control-${cap.owner}`;
        const journal = {
            root,
            captured: (id) => cap.captured(id),
            async initialize() {
                await ports.io.mkdirExclusive(root, 0o700);
                await ports.io.mkdirExclusive(root + '/docker-config', 0o700);
                await ports.prepareControl();
            },
            async capture(meta) {
                const raw = JSON.stringify(meta) + '\n';
                await ports.io.durableExclusive(
                    root + '/ownership-' + String(++sequence).padStart(6, '0') + '.json',
                    Buffer.from(raw)
                );
                cap.capture(meta.id);
            },
        };
        const docker = createIntegrationDocker({
            gate: cap,
            io: ports.io,
            owner: cap.owner,
            bundleRoot: `/private/tmp/inventory-wire-w0-bundle-${cap.owner}`,
            journal,
        });
        const acquire = async (kind, role, plan) => {
            if (
                ['mongo', 'runner'].includes(role) &&
                (lastResourceAt === null || ports.clock.now() - lastResourceAt > 2000)
            )
                throw new NativeHeld('resource_unavailable');
            let id;
            try {
                id = await step(() => (kind === 'volume' ? docker.createVolume(plan) : docker.createContainer(plan)));
            } catch {
                uncertain = true;
                retained.push({ kind, role, code: 'late_creation_unknown' });
                throw new NativeHeld('creation_unknown');
            }
            const row = { kind, role, id, captured: false };
            resources.push(row);
            const info = await step(() => docker.inspect(kind, id));
            if (kind === 'container' && info.running !== false) throw new NativeHeld('ownership_invalid');
            const meta = {
                kind,
                role,
                id,
                name: info.name,
                owner: cap.owner,
                image: info.image ?? null,
                network: info.network ?? null,
                mounts: (info.mounts ?? []).map((m) => ({
                    kind: m.kind,
                    id: m.id ?? null,
                    target: m.target,
                    readOnly: m.readOnly,
                })),
            };
            await step(() => journal.capture(meta));
            row.captured = true;
            row.meta = meta;
            return id;
        };
        const seal = async (phase) => {
            const snap = ownershipSnapshot(
                resources.map((r) => r.meta),
                cap.record,
                phase
            );
            await step(() => ports.publishPhase(phase, snap.raw));
            await step(() => ports.assertPublished(phase));
            return snap;
        };
        let anchor,
            mongo,
            runner,
            probeContext,
            mongoIdentity = null;
        const checkResources = async (initial) => {
            const host = await step(() => ports.hostBacking());
            const probe = await step(() => ports.probe(anchor, initial));
            const result = positiveResources(probe, host, probeContext, ports.clock.now(), { requireEmpty: initial });
            lastResourceAt = result.measuredAt;
            return result;
        };
        const checkUsage = async () => {
            const volume = positiveUsage(await ports.usage(anchor), probeContext, ports.clock.now()),
                extra = await ports.accounting(resources);
            if (
                !closed(extra, ['kind', 'layersBytes', 'controlBytes', 'logReserveBytes', 'measuredAt']) ||
                ports.clock.now() - volume.measuredAt > 2000 ||
                extra.kind !== ports.kind ||
                !['layersBytes', 'controlBytes', 'logReserveBytes'].every(
                    (k) => typeof extra[k] === 'string' && /^(0|[1-9][0-9]{0,24})$/u.test(extra[k])
                ) ||
                extra.logReserveBytes !== '134217728' ||
                BigInt(extra.controlBytes) > 1048576n ||
                !Number.isSafeInteger(extra.measuredAt) ||
                extra.measuredAt > ports.clock.now() ||
                ports.clock.now() - extra.measuredAt > 2000 ||
                BigInt(volume.allocatedBytes) +
                    BigInt(extra.layersBytes) +
                    BigInt(extra.controlBytes) +
                    BigInt(extra.logReserveBytes) >
                    BigInt(BOUNDS.maxDisk)
            )
                throw new NativeHeld('resource_unavailable');
            return volume;
        };
        try {
            const artifact = await step(() =>
                ports.bundle.verify({ prepare: true, owner: cap.owner, manifestHash: cap.bundleHash })
            );
            if (
                !closed(artifact, ['status', 'root', 'manifestHash', 'fileCount', 'bytes', 'runtimeExecuted']) ||
                artifact.status !== 'verified-local-only' ||
                artifact.root !== `/private/tmp/inventory-wire-w0-bundle-${cap.owner}` ||
                artifact.manifestHash !== cap.bundleHash ||
                artifact.runtimeExecuted !== false ||
                !Number.isSafeInteger(artifact.fileCount) ||
                artifact.fileCount < 2 ||
                artifact.fileCount > 5001 ||
                !Number.isSafeInteger(artifact.bytes) ||
                artifact.bytes < 1 ||
                artifact.bytes > 104857600
            )
                throw new NativeHeld('payload_invalid');
            const profile = await step(() => ports.profile());
            if (
                !closed(profile, ['kind', 'pins']) ||
                profile.kind !== ports.kind ||
                Object.entries(PINS).some(([k, v]) => profile.pins?.[k] !== v)
            )
                throw new NativeHeld('capability_unavailable');
            await step(() => journal.initialize());
            for (const role of ['data', 'config'])
                await acquire('volume', role, { owner: cap.owner, name: `inventory-wire-w0-${cap.owner}-${role}` });
            const config = configFor(cap.owner);
            await step(() => ports.preparePhase('probe'));
            anchor = await acquire('container', 'anchor', plans(config).anchor);
            const probeSnap = await seal('probe');
            probeContext = {
                kind: ports.kind,
                owner: cap.owner,
                recordHash: cap.record.recordHash,
                bundleManifest: cap.bundleHash,
                anchorId: anchor,
                ownershipHash: probeSnap.hash,
            };
            await step(() => docker.start(anchor));
            await checkResources(true);
            await step(checkUsage);
            meter = await ports.beginMeter(checkUsage, async () => {
                cap.enterCleanup();
                for (const id of [runner, mongo]) if (id && cap.captured(id)) await docker.stop(id);
            });
            meter.assert();
            await checkResources(false);
            const refs = [
                    { id: `inventory-wire-w0-${cap.owner}-data`, target: '/data/db' },
                    { id: `inventory-wire-w0-${cap.owner}-config`, target: '/data/configdb' },
                ],
                topology = plans(config, anchor, refs);
            mongo = await acquire('container', 'mongo', { ...topology.mongo, anchorId: anchor });
            await step(() => docker.start(mongo));
            mongoIdentity = await step(() => ports.mongoIdentity(mongo));
            if (
                !closed(mongoIdentity, ['containerId', 'identity']) ||
                mongoIdentity.containerId !== mongo ||
                mongoIdentity.identity.runtimeVersion !== '4.4.29'
            )
                throw new NativeHeld('identity_unavailable');
            require('./identity.cjs').validateIdentity(mongoIdentity.identity, '/usr/bin/mongod');
            await step(checkUsage);
            await step(() => docker.initializeReplica(mongo));
            let ready = false;
            const end = ports.clock.now() + 20000;
            for (let n = 0; n < 10; n++) {
                const status = await step(() => docker.primaryStatus(mongo));
                if (ports.clock.now() > end) throw new NativeHeld('readiness_failed');
                if (status.primary) {
                    ready = true;
                    break;
                }
                await step(() => ports.clock.sleep(100));
            }
            if (!ready) throw new NativeHeld('readiness_failed');
            await checkResources(false);
            await step(checkUsage);
            await step(() => ports.preparePhase('baseline'));
            runner = await acquire('container', 'runner', { ...topology.runner, anchorId: anchor });
            const baseline = await seal('baseline');
            await step(() => docker.start(runner));
            proof = validateNativeReceipt(await step(() => ports.child(runner)), {
                owner: cap.owner,
                namespace: config.namespace,
                recordHash: cap.record.recordHash,
                bundleManifest: cap.bundleHash,
                ownershipHash: baseline.hash,
            });
            await step(checkUsage);
        } catch (error) {
            const safe = new Set([
                'creation_unknown',
                'resource_unavailable',
                'native_receipt_invalid',
                'readiness_failed',
                'lease_expired',
                'run_lease_expired',
                'usage_unknown_or_excess',
                'payload_invalid',
                'owner_not_fresh',
                'capability_unavailable',
            ]);
            reason = safe.has(error?.code) ? error.code : 'operation_failed';
        } finally {
            if (meter)
                try {
                    await meter.stop();
                } catch {
                    reason = reason ?? 'usage_unknown_or_excess';
                }
            let dependencies = uncertain;
            try {
                cap.enterCleanup();
            } catch {
                dependencies = true;
            }
            for (const r of [...resources].reverse()) {
                if (dependencies || !r.captured) {
                    retained.push({ kind: r.kind, role: r.role, id: r.id, code: 'ownership_or_dependency_unknown' });
                    dependencies = true;
                    continue;
                }
                try {
                    cap.assertCleanupTarget(r.id);
                    const exists = await ports.clock.bound(() => docker.existence(r.kind, r.id), 20000);
                    if (exists === 'unknown') throw new NativeHeld('cleanup_unknown');
                    if (exists === 'present') {
                        await docker.inspect(r.kind, r.id);
                        if (r.kind === 'container') {
                            await docker.stop(r.id);
                            await docker.removeContainer(r.id);
                        } else await docker.removeVolume(r.id);
                        if ((await docker.existence(r.kind, r.id)) !== 'absent')
                            throw new NativeHeld('cleanup_unknown');
                    }
                    removed.push({ kind: r.kind, role: r.role, id: r.id });
                } catch {
                    dependencies = true;
                    retained.push({ kind: r.kind, role: r.role, id: r.id, code: 'cleanup_unknown' });
                }
            }
        }
        return Object.freeze({
            status: reason ? 'failed' : retained.length ? 'retained' : 'completed',
            reason,
            runtimeExecuted: ports.kind === 'native',
            evidenceKind: ports.kind,
            owner: cap.owner,
            recordHash: cap.record.recordHash,
            proof: reason ? null : proof,
            mongoIdentity,
            removed,
            retained,
        });
    };
    return Object.freeze({
        async run(options = {}) {
            if (options.run !== true) return { status: 'not-run', runtimeExecuted: false };
            const cap = nativeAuthority('host');
            return engine(cap, require('./ports.cjs').createNativePorts(cap));
        },
        async runMock(input, ports) {
            if (
                !ports ||
                ports.kind !== 'guarded-mock' ||
                ['io', 'clock', 'bundle'].some((k) => ports[k]?.kind !== 'guarded-mock')
            )
                throw new NativeHeld('native_fallthrough');
            const record = validateRecord(input.raw, input.expected, ports.clock.now());
            const cap = Object.freeze({
                ...phaseGuard(record, ports.clock.now),
                mock: true,
                owner: record.owner,
                record,
                bundleHash: record.bundleManifest,
                contractId: record.recordHash,
            });
            return engine(cap, ports);
        },
    });
}
module.exports = { createController };
