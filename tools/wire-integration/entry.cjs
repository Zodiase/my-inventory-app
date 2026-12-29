'use strict';
const { nativeAuthority, assertNative } = require('./record.cjs');
const { NativeHeld } = require('../wire-native/gate.cjs');
function buildNativeReceipt(core, audit, snapshot, roles, context) {
    const proof = { ...core, runtimeExecuted: true };
    const value = {
        status: 'baseline',
        runtimeExecuted: true,
        proof,
        audit,
        native: {
            schema: 'w0-native/v1',
            owner: context.owner,
            namespace: context.namespace,
            requestId: 'wire-w0-' + context.owner,
            recordHash: context.recordHash,
            bundleManifest: context.bundleManifest,
            ownershipHash: context.ownershipHash,
            identity: context.identity,
            roles,
            snapshot,
            wireCommits: proof.bridge.transactions,
            faultsInjected: 0,
            bodyCount: proof.bodyCount,
            replayed: proof.replay,
        },
    };
    require('./proof.cjs').validateNativeReceipt(JSON.stringify(value), context);
    return value;
}
async function runNativeEntry(args = []) {
    if (args.length === 0) return { status: 'not-run', runtimeExecuted: false };
    const cap = nativeAuthority('entry');
    assertNative(cap);
    const identity = await require('./identity.cjs').observeIdentity(require('./probe-io.cjs').createProbeIO(cap));
    const action = args[0];
    if (
        !['probe-anchor', 'probe-check', 'usage', 'baseline'].includes(action) ||
        (args[1] !== undefined && args[1] !== cap.owner) ||
        (args[2] !== undefined && args[2] !== cap.bundleHash) ||
        (args[3] !== undefined && args[3] !== cap.contractId) ||
        args.length > 4
    )
        throw new NativeHeld('entry_arguments');
    const fs = require('node:fs/promises'),
        phase = action === 'baseline' ? 'baseline' : 'probe';
    const file = '/control/ownership-' + phase + '.json',
        stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 32768) throw new NativeHeld('ownership_invalid');
    const own = require('./ownership.cjs').validateOwnership(await fs.readFile(file, 'utf8'), cap.record, phase);
    const context = {
        owner: cap.owner,
        namespace: cap.record.namespace,
        recordHash: cap.record.recordHash,
        bundleManifest: cap.bundleHash,
        anchorId: own.anchorId,
        ownershipHash: own.ownershipHash,
        kind: 'native',
        identity,
    };
    if (action !== 'baseline') {
        const io = require('./probe-io.cjs').createProbeIO(cap),
            resources = require('./resources.cjs');
        if (action === 'usage') return resources.observeUsage(io, context);
        const result = await resources.observeProbe(io, context, { empty: action === 'probe-anchor' });
        if (action === 'probe-check') return result;
        process.stdout.write(JSON.stringify(result) + '\n');
        // Remain inert to preserve the owned network namespace through bounded cleanup.
        await new Promise((resolve) => {
            const timer = setInterval(() => {
                if (Date.now() > cap.record.cleanupEndsAt) {
                    clearInterval(timer);
                    resolve();
                }
            }, 250);
        });
        return { status: 'anchor-ended', runtimeExecuted: true };
    }
    const gate = cap,
        io = require('../wire-native/entry-io.cjs').createEntryIO(gate),
        network = require('../wire-native/network.cjs').createNetwork({ gate, io }),
        audit = require('../wire-w0/audit.cjs').createAudit();
    try {
        const compiled = { prototype: io.load('compiled/prototype'), scope: io.load('compiled/scope') },
            mongo = require('./mongo.cjs').createMongo({ gate, network, load: io.load }),
            workload = require('./mongo.cjs').createWorkload({ gate, compiled, owner: cap.owner });
        const core = await require('../wire-w0/scenario.cjs').runBaseline(
            require('../wire-w0/config.cjs').configFor(cap.owner),
            {
                net: network,
                bson: io.load('bson'),
                mongo,
                workload,
                process: {
                    routeEvidence: () =>
                        network.routeEvidence().filter((p) => ['F', 'F-reconnect', 'W'].includes(p.role)),
                },
            },
            audit
        );
        await network.flushClose();
        return buildNativeReceipt(core, audit.snapshot(), mongo.telemetry.evidence(), network.routeEvidence(), context);
    } finally {
        network.restore();
    }
}
async function cli(args = []) {
    try {
        return await runNativeEntry(args);
    } catch {
        return { status: 'held', runtimeExecuted: false };
    }
}
module.exports = { buildNativeReceipt, runNativeEntry, cli };
