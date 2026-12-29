'use strict';
const { authority, NativeHeld } = require('./gate.cjs');
const { configFor } = require('../wire-w0/config.cjs');
const { createAudit } = require('../wire-w0/audit.cjs');
const { runBaseline } = require('../wire-w0/scenario.cjs');
const { createNetwork } = require('./network.cjs');
const { createMongo, createWorkload } = require('./mongo.cjs');
async function runEntry(request = {}, io) {
    if (request.run !== true) return { status: 'not-run', runtimeExecuted: false };
    const gate = authority(request, io);
    gate.assert();
    if (!['baseline', 'anchor'].includes(request.action)) throw new NativeHeld('invalid_action');
    if (request.action === 'anchor') {
        return io.inertAnchor(gate);
    }
    const config = configFor(request.owner),
        audit = createAudit(),
        network = createNetwork({ gate, io });
    try {
        const load = (name) => {
            gate.assert();
            return io.load(name);
        };
        const compiled = { prototype: load('compiled/prototype'), scope: load('compiled/scope') };
        const ports = {
            net: network,
            bson: load('bson'),
            mongo: createMongo({ gate, network, load }),
            workload: createWorkload({ gate, compiled, owner: request.owner }),
            process: {
                routeEvidence: () => network.routeEvidence().filter((p) => ['F', 'F-reconnect', 'W'].includes(p.role)),
            },
        };
        const proof = await runBaseline(config, ports, audit);
        await network.flushClose();
        return {
            status: 'baseline',
            proof: { ...proof, runtimeExecuted: !gate.mock },
            audit: audit.snapshot(),
            runtimeExecuted: !gate.mock,
        };
    } finally {
        network.restore();
    }
}
function cli(args = [], io) {
    if (args.length === 0) return { status: 'not-run', runtimeExecuted: false };
    try {
        const [action, owner, bundleHash, contractId] = args;
        const request = { run: true, mode: 'native', action, owner, bundleHash, contractId };
        const gate = authority(request); // null contract returns BEFORE native binding composition.
        return runEntry(request, io ?? require('./entry-io.cjs').createEntryIO(gate));
    } catch {
        return { status: 'held', runtimeExecuted: false };
    }
}
module.exports = { runEntry, cli };
