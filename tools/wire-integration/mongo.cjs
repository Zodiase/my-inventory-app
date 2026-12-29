'use strict';
const { createHash } = require('node:crypto');
const { NativeHeld } = require('../wire-native/gate.cjs');
const { ENDPOINTS, namespaceValid } = require('../wire-w0/config.cjs');
const { ROWS } = require('../wire-w0/witness.cjs');
const hashSession = (lsid) => {
    if (lsid?.id?._bsontype !== 'Binary' || lsid.id.sub_type !== 4 || lsid.id.length() !== 16)
        throw new NativeHeld('session_unavailable');
    return createHash('sha256')
        .update(Buffer.concat([Buffer.from([4]), Buffer.from(lsid.id.value(true))]))
        .digest('hex');
};
function createMongo({ gate, network, load }) {
    const targets = new WeakMap(),
        wrapped = new WeakMap(),
        groups = new Map(),
        pending = new Map(),
        barriers = new Map();
    let witnessEvidence = null;
    const stamp = (t) => {
        if (!t || typeof t.getHighBitsUnsigned !== 'function' || typeof t.getLowBitsUnsigned !== 'function')
            throw new NativeHeld('barrier_unavailable');
        return ((BigInt(t.getHighBitsUnsigned()) << 32n) + BigInt(t.getLowBitsUnsigned())).toString();
    };
    const unwrap = (v) => targets.get(v) ?? v;
    const argument = (v) => {
        if (targets.has(v)) return unwrap(v);
        if (v && Object.getPrototypeOf(v) === Object.prototype && Object.hasOwn(v, 'session'))
            return { ...v, session: unwrap(v.session) };
        return v;
    };
    const wrap = (value, role) => {
        if (
            !value ||
            typeof value !== 'object' ||
            ![
                'MongoClient',
                'Db',
                'Collection',
                'ClientSession',
                'FindCursor',
                'AggregationCursor',
                'ListCollectionsCursor',
                'ListIndexesCursor',
            ].includes(value.constructor?.name)
        )
            return value;
        if (wrapped.has(value)) return wrapped.get(value);
        const proxy = new Proxy(value, {
            get(target, key) {
                const v = Reflect.get(target, key, target);
                if (typeof v !== 'function') return v;
                return (...args) =>
                    network.run(role, () => {
                        if (role === 'W' && target.constructor?.name === 'ClientSession' && key === 'startTransaction')
                            barriers.set(hashSession(target.id), stamp(target.operationTime));
                        const r = v.apply(target, args.map(argument));
                        return r && typeof r.then === 'function' ? r.then((x) => wrap(x, role)) : wrap(r, role);
                    });
            },
        });
        wrapped.set(value, proxy);
        targets.set(proxy, value);
        return proxy;
    };
    const attach = (client) => {
        client.on('commandStarted', (event) => {
            const command = event.command;
            if (command.autocommit !== false) return;
            const sid = hashSession(command.lsid),
                txn = command.txnNumber;
            if (txn?._bsontype !== 'Long' || txn.isNegative()) throw new NativeHeld('transaction_unavailable');
            const key = sid + ':' + txn.toString();
            if (!groups.has(key)) {
                if (groups.size >= 256) throw new NativeHeld('telemetry_capacity');
                groups.set(key, {
                    sessionHash: sid,
                    transactionNumber: txn.toString(),
                    reads: [],
                    majorityCommit: false,
                });
            }
            const g = groups.get(key);
            if (command.find && ROWS.includes(command.find)) {
                if (g.reads.length === 0) {
                    g.firstReadAfterClusterTime = command.readConcern?.afterClusterTime;
                    g.readConcern = command.readConcern?.level;
                }
                g.reads.push({ collection: command.find, sessionHash: sid, transactionNumber: txn.toString() });
                if (g.reads.length > 16) throw new NativeHeld('telemetry_capacity');
            }
            if (event.commandName === 'commitTransaction') {
                g.commitWriteConcern = command.writeConcern?.w;
                if (pending.size >= 128) throw new NativeHeld('telemetry_capacity');
                pending.set(clientKey(client, event.requestId), g);
            }
        });
        client.on('commandSucceeded', (event) => {
            if (event.commandName === 'commitTransaction') {
                const key = clientKey(client, event.requestId),
                    g = pending.get(key);
                pending.delete(key);
                if (g) g.majorityCommit = event.reply?.ok === 1 && !Object.hasOwn(event.reply, 'writeConcernError');
            }
        });
        client.on('commandFailed', (event) => pending.delete(clientKey(client, event.requestId)));
    };
    const clientIds = new WeakMap();
    let sequence = 0;
    const clientKey = (client, id) => {
        if (!clientIds.has(client)) clientIds.set(client, ++sequence);
        return clientIds.get(client) + ':' + id;
    };
    return Object.freeze({
        async connect({ role, endpoint, options }) {
            gate.assert();
            const expected = role === 'W' ? ENDPOINTS.mongo : ENDPOINTS.bridge;
            if (
                !['F', 'F-reconnect', 'W'].includes(role) ||
                endpoint.host !== expected.host ||
                endpoint.port !== expected.port ||
                options.directConnection !== true ||
                options.compressors?.length !== 0
            )
                throw new NativeHeld('invalid_endpoint');
            const { MongoClient } = load('mongodb');
            const fixed = {
                directConnection: true,
                replicaSet: 'wirew0',
                compressors: [],
                connectTimeoutMS: 1000,
                socketTimeoutMS: 1500,
                serverSelectionTimeoutMS: 3000,
                waitQueueTimeoutMS: 2000,
                monitorCommands: true,
            };
            const client = new MongoClient(`mongodb://127.0.0.1:${expected.port}/`, fixed);
            attach(client);
            await network.run(role, () => client.connect());
            return wrap(client, role);
        },
        telemetry: {
            evidence() {
                if (!witnessEvidence) throw new NativeHeld('witness_unavailable');
                return witnessEvidence;
            },
            snapshot(session) {
                const sid = hashSession(unwrap(session).id);
                const candidates = [...groups.values()].filter((g) => g.sessionHash === sid);
                candidates.sort((a, b) => (BigInt(a.transactionNumber) < BigInt(b.transactionNumber) ? 1 : -1));
                if (!candidates[0]) throw new NativeHeld('telemetry_unavailable');
                const g = candidates[0];
                if (barriers.has(sid))
                    witnessEvidence = {
                        sessionHash: g.sessionHash,
                        transactionNumber: g.transactionNumber,
                        readConcern: g.readConcern,
                        afterClusterTime: stamp(g.firstReadAfterClusterTime),
                        barrierTime: barriers.get(sid),
                        reads: g.reads,
                        commitWriteConcern: g.commitWriteConcern,
                        majorityCommit: g.majorityCommit,
                    };
                return g;
            },
        },
    });
}
function createWorkload({ gate, compiled, owner }) {
    const apis = new WeakMap();
    let bodies = 0;
    const apiFor = async (client, namespace) => {
        gate.assert();
        if (!namespaceValid(namespace, owner)) throw new NativeHeld('invalid_namespace');
        if (!apis.has(client)) {
            const api = compiled.prototype.createPreparedMutationPrototype(client, client.db(namespace), {
                isolatedParticipants: true,
                hooks: {
                    bodyEntered: async () => {
                        bodies++;
                    },
                },
            });
            await api.initialize();
            apis.set(client, api);
        }
        return apis.get(client);
    };
    return Object.freeze({
        bodyCount: () => bodies,
        async executeOnce(client, namespace, request) {
            const api = await apiFor(client, namespace);
            const response = await api.execute(request);
            return {
                requestId: request.requestId,
                fingerprint: compiled.scope.parseScopedMutation(request).fingerprint,
                itemId: response.result.item._id,
                response,
            };
        },
        async replay(client, namespace, request) {
            const response = await (await apiFor(client, namespace)).execute(request);
            return { replayed: response.replayed === true, itemId: response.result.item._id };
        },
    });
}
module.exports = { createMongo, createWorkload, hashSession };
