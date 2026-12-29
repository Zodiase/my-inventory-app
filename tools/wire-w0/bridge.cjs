'use strict';
const { createWireCodec } = require('../wire-codec/codec.cjs');
const { ENDPOINTS, BOUNDS, fail } = require('./config.cjs');
/** Dormant pass-through source: only injected mock sockets in this stage. */
function createBridge({ net, bson, audit }) {
    const codec = createWireCodec({ bson });
    const pairs = new Set();
    const transactions = new Map();
    let listener,
        closed = false,
        failure = false;
    const counters = {
        connections: 0,
        handshakes: 0,
        clientFrames: 0,
        serverFrames: 0,
        bytes: 0,
        faultsInjected: 0,
        drops: 0,
        protocolRejects: 0,
    };
    const pendingBytes = () =>
        [...pairs].reduce(
            (sum, p) =>
                sum + p.clientQueueBytes + p.serverQueueBytes + p.client.writableLength + p.server.writableLength,
            codec.status().bufferedBytes
        );
    const safeDestroy = (socket) => {
        try {
            socket.destroy();
        } catch {
            /* never echo adapter errors */
        }
    };
    const closePair = (p) => {
        if (!pairs.delete(p)) return;
        p.clientQueue = [];
        p.serverQueue = [];
        try {
            if (!p.epochClosed) codec.closeEpoch(p.epoch);
        } catch {
            /* codec may already be poisoned */
        }
        safeDestroy(p.client);
        safeDestroy(p.server);
    };
    const stop = () => {
        if (closed) return;
        closed = true;
        for (const pair of [...pairs]) closePair(pair);
        try {
            listener?.close();
        } catch {
            failure = true;
        }
    };
    const reject = () => {
        failure = true;
        counters.protocolRejects++;
        try {
            audit.record('protocol_failure', { code: 'codec_or_transport_rejected' });
        } catch {
        } finally {
            stop();
        }
    };
    const pressure = () => {
        const accepting = codec.status().canAcceptClient;
        for (const p of pairs) {
            if (!accepting || p.serverBlocked) p.client.pause();
            else p.client.resume();
            if (p.clientBlocked) p.server.pause();
            else p.server.resume();
        }
    };
    const flush = (p, direction) => {
        if (closed || !pairs.has(p)) return;
        const to = direction === 'client' ? p.server : p.client;
        const queue = direction === 'client' ? 'serverQueue' : 'clientQueue';
        const size = queue + 'Bytes',
            blocked = direction === 'client' ? 'serverBlocked' : 'clientBlocked';
        while (p[queue].length && !p[blocked]) {
            const bytes = p[queue].shift();
            p[size] -= bytes.length;
            if (to.write(bytes) === false) p[blocked] = true;
            if (!Number.isSafeInteger(to.writableLength) || to.writableLength < 0 || pendingBytes() > BOUNDS.pipeBytes)
                fail('pipe_capacity');
        }
        pressure();
    };
    const receive = (p, direction, bytes) => {
        if (closed || !pairs.has(p)) return;
        try {
            const frames = codec.feed(p.epoch, direction, bytes);
            const added = frames.reduce((n, f) => n + f.bytes.length, 0);
            if (pendingBytes() + added > BOUNDS.pipeBytes) fail('pipe_capacity');
            for (const frame of frames) {
                audit.record('wire', frame.metadata);
                if (frame.metadata.command === 'commitTransaction') {
                    const key = frame.metadata.transactionKey;
                    if (!key) fail('transaction_telemetry');
                    if (!transactions.has(key)) {
                        if (transactions.size >= 256) fail('transaction_capacity');
                        transactions.set(key, {
                            sessionHash: frame.metadata.sessionHash,
                            transactionNumber: frame.metadata.transactionNumber,
                            requests: 0,
                            replies: 0,
                            ok: 0,
                        });
                    }
                    const t = transactions.get(key);
                    if (direction === 'client') t.requests++;
                    else {
                        t.replies++;
                        if (frame.metadata.ok && !frame.metadata.writeConcernError) t.ok++;
                    }
                }
                if (frame.metadata.handshake && direction === 'server') counters.handshakes++;
                counters[direction === 'client' ? 'clientFrames' : 'serverFrames']++;
                counters.bytes += frame.bytes.length;
                const queue = direction === 'client' ? 'serverQueue' : 'clientQueue';
                p[queue].push(frame.bytes);
                p[queue + 'Bytes'] += frame.bytes.length;
            }
            flush(p, direction);
        } catch {
            reject();
        }
    };
    const accept = (client) => {
        if (closed) {
            safeDestroy(client);
            return;
        }
        let server, p;
        try {
            server = net.connect(ENDPOINTS.mongo);
            p = {
                client,
                server,
                epoch: codec.openEpoch(),
                clientQueue: [],
                serverQueue: [],
                clientQueueBytes: 0,
                serverQueueBytes: 0,
                clientBlocked: false,
                serverBlocked: false,
            };
            pairs.add(p);
            counters.connections++;
            for (const socket of [client, server])
                if (!Number.isSafeInteger(socket.writableLength) || socket.writableLength < 0) fail('pipe_capacity');
            client.on('data', (bytes) => receive(p, 'client', bytes));
            server.on('data', (bytes) => receive(p, 'server', bytes));
            client.on('drain', () => {
                try {
                    p.clientBlocked = false;
                    flush(p, 'server');
                } catch {
                    reject();
                }
            });
            server.on('drain', () => {
                try {
                    p.serverBlocked = false;
                    flush(p, 'client');
                } catch {
                    reject();
                }
            });
            for (const [socket, direction] of [
                [client, 'client'],
                [server, 'server'],
            ]) {
                socket.on('error', reject);
                socket.on('end', () => {
                    if (!pairs.has(p)) return;
                    try {
                        codec.finish(p.epoch, direction);
                        const summary = codec.closeEpoch(p.epoch);
                        p.epochClosed = true;
                        if (summary.abandonedRequests !== 0 || summary.discardedBufferedBytes !== 0) failure = true;
                        closePair(p);
                    } catch {
                        reject();
                    }
                });
                socket.on('close', () => {
                    if (pairs.has(p)) {
                        failure = true;
                        closePair(p);
                    }
                });
            }
        } catch {
            if (p) closePair(p);
            else {
                safeDestroy(client);
                if (server) safeDestroy(server);
            }
            reject();
        }
    };
    return Object.freeze({
        async start() {
            if (listener || closed) fail('bridge_state');
            listener = net.listen(ENDPOINTS.bridge, accept);
            await listener.ready();
            const binding = listener.binding();
            if (binding.host !== ENDPOINTS.bridge.host || binding.port !== ENDPOINTS.bridge.port) {
                stop();
                fail('endpoint_preflight');
            }
            return listener;
        },
        stop,
        summary() {
            return Object.freeze({
                ...counters,
                failed: failure,
                activePairs: pairs.size,
                transactions: Object.freeze([...transactions.values()].map((t) => Object.freeze({ ...t }))),
            });
        },
    });
}
module.exports = { createBridge };
