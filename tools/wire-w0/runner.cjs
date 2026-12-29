'use strict';
/** Preparation only: runtime mode is unconditionally held; there are no native adapters. */
const { PINS, BOUNDS, W0Error, fail, identity, digest, configFor, preflight, plans } = require('./config.cjs');
const { createAudit } = require('./audit.cjs');
const SAFE = new Set([
    'invalid_owner',
    'ownership_preflight',
    'endpoint_preflight',
    'network_preflight',
    'hash_drift',
    'version_preflight',
    'resource_preflight',
    'execution_gate_held',
    'invalid_ports',
    'invalid_options',
    'owner_reused',
    'stage_deadline',
    'ownership_unconfirmed',
    'capture_failed',
    'fixture_capability',
    'disk_budget',
    'baseline_failed',
    'operation_failed',
    'cleanup_failed',
    'scenario_cleanup',
    'witness_failed',
    'body_or_replay',
    'bypass_evidence',
    'bridge_capability',
    'log_capacity',
    'invalid_clock',
]);
const OPTIONS = new Set(['run', 'mode', 'owner']);
const closed = (v, keys) =>
    v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).every((k) => keys.includes(k));
const txNumber = (v) => typeof v === 'string' && /^(0|[1-9][0-9]{0,18})$/u.test(v) && BigInt(v) <= 9223372036854775807n;
const count = (v) => Number.isSafeInteger(v) && v >= 0;
const safeProof = (proof) => {
    if (
        !closed(proof, ['ok', 'bodyCount', 'replay', 'witness', 'bridge', 'faultsInjected', 'runtimeExecuted']) ||
        proof.ok !== true ||
        proof.bodyCount !== 1 ||
        proof.replay !== true ||
        proof.faultsInjected !== 0 ||
        proof.runtimeExecuted !== false
    )
        return false;
    const w = proof.witness,
        b = proof.bridge;
    if (
        !closed(w, [
            'ok',
            'collectionCount',
            'sessionHash',
            'transactionNumber',
            'barrierConfirmed',
            'terminalClaimsReleased',
            'receiptDigest',
        ]) ||
        w.ok !== true ||
        w.collectionCount !== 8 ||
        !digest(w.sessionHash) ||
        !txNumber(w.transactionNumber) ||
        w.barrierConfirmed !== true ||
        w.terminalClaimsReleased !== true ||
        !digest(w.receiptDigest)
    )
        return false;
    if (
        !closed(b, [
            'connections',
            'handshakes',
            'clientFrames',
            'serverFrames',
            'bytes',
            'faultsInjected',
            'drops',
            'protocolRejects',
            'failed',
            'activePairs',
            'transactions',
        ]) ||
        b.failed !== false ||
        b.faultsInjected !== 0 ||
        b.drops !== 0 ||
        b.protocolRejects !== 0 ||
        b.activePairs !== 0 ||
        !['connections', 'handshakes', 'clientFrames', 'serverFrames', 'bytes'].every((k) => count(b[k])) ||
        b.connections < 2 ||
        b.handshakes < 2 ||
        !Array.isArray(b.transactions) ||
        b.transactions.length === 0 ||
        b.transactions.length > 256
    )
        return false;
    return b.transactions.every(
        (t) =>
            closed(t, ['sessionHash', 'transactionNumber', 'requests', 'replies', 'ok']) &&
            digest(t.sessionHash) &&
            txNumber(t.transactionNumber) &&
            count(t.requests) &&
            t.requests >= 1 &&
            t.requests === t.replies &&
            t.replies === t.ok
    );
};
function createW0Preparation() {
    const used = new Set();
    return Object.freeze({
        async run(options = {}, ports) {
            if (options?.run !== true)
                return Object.freeze({ status: 'not-run', runtimeExecuted: false, ioStarted: false });
            if (Object.keys(options).some((k) => !OPTIONS.has(k))) fail('invalid_options');
            if (options.mode !== 'mock-only') fail('execution_gate_held');
            if (
                !ports ||
                ports.kind !== 'in-memory-only' ||
                ['docker', 'clock', 'process', 'mongo', 'workload', 'net', 'bson'].some((k) => !ports[k])
            )
                fail('invalid_ports');
            const config = configFor(options.owner),
                audit = createAudit(),
                resources = [],
                retained = [];
            if (used.has(config.owner)) fail('owner_reused');
            used.add(config.owner);
            let ambiguous = false,
                proof,
                failure;
            const start = ports.clock.now();
            if (!Number.isSafeInteger(start) || start < 0) fail('invalid_clock');
            const deadline = start + BOUNDS.stageMs;
            let lastTime = start;
            const guard = () => {
                const now = ports.clock.now();
                if (!Number.isSafeInteger(now) || now < lastTime || now > deadline) fail('stage_deadline');
                lastTime = now;
            };
            const step = async (fn) => {
                guard();
                const result = await ports.clock.bound(fn, BOUNDS.caseMs);
                guard();
                return result;
            };
            const record = async () => {
                const receipt = resources
                    .filter((r) => r.verified)
                    .map((r) => ({ id: r.id, kind: r.kind, role: r.role, mounts: r.mounts ?? [] }));
                try {
                    await step(() =>
                        ports.process.persistOwnership(
                            Object.freeze({
                                owner: config.owner,
                                namespace: config.namespace,
                                sourcePins: PINS,
                                resources: receipt,
                            })
                        )
                    );
                } catch {
                    fail('capture_failed');
                }
            };
            const validate = (r, info) => {
                if (!info || info.id !== r.id || info.owner !== config.owner || info.name !== r.name)
                    fail('ownership_unconfirmed');
                if (r.kind === 'volume') {
                    if (info.mountpointExposed !== false) fail('ownership_unconfirmed');
                    return;
                }
                const p = r.plan;
                if (
                    info.image !== p.image ||
                    info.network !== p.network ||
                    !Array.isArray(info.publishedPorts) ||
                    info.publishedPorts.length !== 0 ||
                    info.readOnly !== p.readOnly ||
                    !Array.isArray(info.mounts)
                )
                    fail('fixture_capability');
                const expected = p.volumes ?? [];
                if (info.mounts.length !== expected.length + (p.artifactMount ? 1 : 0)) fail('ownership_unconfirmed');
                for (const volume of expected)
                    if (
                        !info.mounts.some(
                            (m) =>
                                m.kind === 'volume' &&
                                m.id === volume.id &&
                                m.target === volume.target &&
                                m.owner === config.owner &&
                                m.readOnly === false
                        )
                    )
                        fail('ownership_unconfirmed');
                if (
                    p.artifactMount &&
                    !info.mounts.some(
                        (m) =>
                            m.kind === 'artifact' &&
                            m.target === '/fixture' &&
                            m.readOnly === true &&
                            m.state === 'mock-only-not-built'
                    )
                )
                    fail('fixture_capability');
            };
            const create = async (kind, role, plan) => {
                let id;
                try {
                    id = await step(() =>
                        kind === 'volume' ? ports.docker.createVolume(plan) : ports.docker.createContainer(plan)
                    );
                } catch {
                    ambiguous = true;
                    retained.push({ kind, role, code: 'identity_unconfirmed' });
                    fail('ownership_unconfirmed');
                }
                if ((kind === 'container' && !identity(id)) || (kind === 'volume' && id !== plan.name)) {
                    ambiguous = true;
                    retained.push({ kind, role, code: 'identity_unconfirmed' });
                    fail('ownership_unconfirmed');
                }
                const r = { id, kind, role, name: plan.name, plan, verified: false, started: false };
                resources.push(r);
                try {
                    const info = await step(() => ports.docker.inspect(kind, id));
                    validate(r, info);
                    r.mounts =
                        r.kind === 'container'
                            ? info.mounts.map((m) => ({
                                  kind: m.kind,
                                  id: m.id,
                                  target: m.target,
                                  readOnly: m.readOnly === true,
                              }))
                            : [];
                    r.verified = true;
                } catch {
                    ambiguous = true;
                    retained.push({ kind, role, id, code: 'ownership_unconfirmed' });
                    throw new W0Error('ownership_unconfirmed');
                }
                audit.record('ownership', { phase: 'captured', role, id });
                await record();
                return r;
            };
            const startContainer = async (r) => {
                await record();
                await step(() => ports.docker.start(r.id));
                r.started = true;
                audit.record('ownership', { phase: 'started', role: r.role, id: r.id });
            };
            try {
                const report = await step(() => ports.process.preflight(config));
                preflight(config, report);
                if (report.artifactState !== 'mock-only-not-built') fail('execution_gate_held');
                if ((await step(() => ports.docker.ownerExists(config.owner))) !== false) fail('ownership_preflight');
                audit.record('preflight', { phase: 'completed' });
                const anchor = await create('container', 'anchor', plans(config).anchor);
                await startContainer(anchor);
                const volumes = [];
                for (const [role, target] of [
                    ['data', '/data/db'],
                    ['config', '/data/configdb'],
                ]) {
                    const v = await create(
                        'volume',
                        'volume',
                        Object.freeze({ name: config.name + '-' + role, owner: config.owner })
                    );
                    volumes.push({ id: v.id, target });
                }
                const mongo = await create('container', 'mongo', plans(config, anchor.id, volumes).mongo);
                await startContainer(mongo);
                const runner = await create('container', 'runner', plans(config, anchor.id, volumes).runner);
                await startContainer(runner);
                await step(() =>
                    ports.process.initializeOwnedReplica({
                        runnerId: runner.id,
                        mongoId: mongo.id,
                        namespace: config.namespace,
                        setName: 'wirew0',
                        host: '127.0.0.1:27017',
                    })
                );
                // Only a mock adapter implements this call in this stage. Future native runner source,
                // artifact snapshot and runtime permit need separate review before any execution.
                proof = await step(() =>
                    ports.process.insideOwnedRunner(
                        runner.id,
                        {
                            action: 'W0_BASELINE',
                            owner: config.owner,
                            namespace: config.namespace,
                            sourcePins: PINS,
                        },
                        (kind, value) => audit.record(kind, value)
                    )
                );
                if (!safeProof(proof)) fail('baseline_failed');
                const measured = await step(() =>
                    ports.process.measureOwnedDisk(resources.filter((r) => r.verified).map((r) => r.id))
                );
                if (!Number.isSafeInteger(measured) || measured < 0 || measured > BOUNDS.maxDisk) fail('disk_budget');
            } catch (error) {
                failure = error instanceof W0Error && SAFE.has(error.code) ? error.code : 'operation_failed';
            } finally {
                let blocked = ambiguous;
                for (const r of [...resources].reverse()) {
                    if (!r.verified || blocked) {
                        retained.push({ kind: r.kind, role: r.role, id: r.id, code: 'ownership_unconfirmed' });
                        continue;
                    }
                    try {
                        const current = await ports.clock.bound(
                            () => ports.docker.inspect(r.kind, r.id),
                            BOUNDS.caseMs
                        );
                        validate(r, current);
                        if (r.kind === 'container') {
                            if (r.started || current.running === true)
                                await ports.clock.bound(() => ports.docker.stop(r.id), BOUNDS.caseMs);
                            await ports.clock.bound(() => ports.docker.removeContainer(r.id), BOUNDS.caseMs);
                        } else await ports.clock.bound(() => ports.docker.removeVolume(r.id), BOUNDS.caseMs);
                        if (
                            (await ports.clock.bound(() => ports.docker.existence(r.kind, r.id), BOUNDS.caseMs)) !==
                            'absent'
                        )
                            fail('cleanup_failed');
                        audit.record('cleanup', { phase: 'removed', role: r.role, id: r.id });
                    } catch {
                        blocked = true;
                        failure = 'cleanup_failed';
                        retained.push({ kind: r.kind, role: r.role, id: r.id, code: 'cleanup_failed' });
                    }
                }
            }
            return Object.freeze({
                status: failure ? 'blocked' : 'mock-preparation-passed',
                runtimeExecuted: false,
                reason: failure ?? null,
                proof: failure ? null : proof,
                retained: Object.freeze(retained),
                audit: audit.snapshot(),
                nativeAdaptersAvailable: false,
                sourcePins: PINS,
            });
        },
    });
}
module.exports = { createW0Preparation };
