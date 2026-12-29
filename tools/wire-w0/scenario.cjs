'use strict';
const { createBridge } = require('./bridge.cjs');
const { ENDPOINTS, BOUNDS, fail } = require('./config.cjs');
const { coherentWitness, requestFor } = require('./witness.cjs');
async function runBaseline(config, ports, audit) {
    const bridge = createBridge({ net: ports.net, bson: ports.bson, audit });
    const clients = [];
    let result;
    try {
        await bridge.start();
        const options = Object.freeze({
            directConnection: true,
            compressors: [],
            connectTimeoutMS: BOUNDS.connectMs,
            socketTimeoutMS: BOUNDS.socketMs,
            serverSelectionTimeoutMS: BOUNDS.selectMs,
            waitQueueTimeoutMS: 2000,
        });
        const first = await ports.mongo.connect({ role: 'F', endpoint: ENDPOINTS.bridge, options });
        clients.push(first);
        const request = requestFor(config),
            executed = await ports.workload.executeOnce(first, config.namespace, request);
        await first.close();
        const second = await ports.mongo.connect({ role: 'F-reconnect', endpoint: ENDPOINTS.bridge, options });
        clients.push(second);
        const replay = await ports.workload.replay(second, config.namespace, request);
        if (replay.replayed !== true || replay.itemId !== executed.itemId || ports.workload.bodyCount() !== 1)
            fail('body_or_replay');
        const witnessClient = await ports.mongo.connect({ role: 'W', endpoint: ENDPOINTS.mongo, options });
        clients.push(witnessClient);
        const witness = await coherentWitness(witnessClient, config, executed, ports.mongo.telemetry);
        const paths = ports.process.routeEvidence();
        if (
            !Array.isArray(paths) ||
            !paths.some((p) => p.role === 'F') ||
            !paths.some((p) => p.role === 'F-reconnect') ||
            !paths.every(
                (p) =>
                    ['F', 'F-reconnect', 'W'].includes(p.role) &&
                    p.host === '127.0.0.1' &&
                    p.port === (p.role === 'W' ? 27017 : 28017)
            )
        )
            fail('bypass_evidence');
        const summary = bridge.summary();
        if (
            summary.failed ||
            summary.faultsInjected !== 0 ||
            summary.drops !== 0 ||
            summary.handshakes < 2 ||
            summary.connections < 2 ||
            summary.transactions.length === 0 ||
            !summary.transactions.every((t) => t.requests >= 1 && t.requests === t.replies && t.replies === t.ok)
        )
            fail('bridge_capability');
        result = { ok: true, bodyCount: 1, replay: true, witness, faultsInjected: 0, runtimeExecuted: false };
    } finally {
        let cleanupFailed = false;
        for (const client of clients)
            try {
                await client.close();
            } catch {
                cleanupFailed = true;
            }
        bridge.stop();
        if (cleanupFailed || bridge.summary().failed) fail('scenario_cleanup');
    }
    return Object.freeze({ ...result, bridge: bridge.summary() });
}
module.exports = { runBaseline };
