'use strict';
const PINS = Object.freeze({
    candidate: '22872cbaf71c08c2b215c7a7c66260b2a42c8e0a',
    writer: 'f46238ff2eca223e4351a3f3ccc5aa788b3d8c4b',
    codec: '882b7ad255f0b7d5faf53b91f678da2111b8e2dc48657658d5159c4bd48efec0',
    writerSource: 'f7e368a5e2140666ac24cea00e38c2e0ace9ddf24d56a13c669f98b3d7b9d3a6',
    driver: '6b5dfb4d21e5bdacef7c02da527385a4f9dd02d0b0c6d5b4fc30758465be56ec',
    bson: '59cc3a6afea0baff9a70a16a58f87cf12a315406c5c3ffda6d07c1842981f216',
    mongoImage: 'sha256:52c42cbab240b3c5b1748582cc13ef46d521ddacae002bbbda645cebed270ec0',
    runnerImage: 'sha256:1898d4a5faea00281665b4292384302bde068ebbb1cd953148dadcf09b24f56d',
});
const ENDPOINTS = Object.freeze({
    bridge: Object.freeze({ host: '127.0.0.1', port: 28017 }),
    mongo: Object.freeze({ host: '127.0.0.1', port: 27017 }),
});
const BOUNDS = Object.freeze({
    stageMs: 600000,
    caseMs: 20000,
    selectMs: 3000,
    socketMs: 1500,
    connectMs: 1000,
    logBytes: 4 * 1024 * 1024,
    pipeBytes: 32 * 1024 * 1024,
    minMemory: 6 * 1024 ** 3,
    minDisk: 10 * 1024 ** 3,
    maxDisk: 2 * 1024 ** 3,
});
class W0Error extends Error {
    constructor(code) {
        super('W0 preparation stopped: ' + code);
        this.name = 'W0Error';
        this.code = code;
    }
}
const fail = (code) => {
    throw new W0Error(code);
};
const digest = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const identity = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const ownerValid = (value) =>
    typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(value);
const endpointValid = (value, expected) =>
    value !== null &&
    typeof value === 'object' &&
    value.host === expected.host &&
    value.port === expected.port &&
    Object.keys(value).length === 2;
const NAMESPACE_PREFIX = 'inventory_prepared_prototype_';
const MAX_DATABASE_BYTES = 64;
const namespaceValid = (namespace, owner) =>
    ownerValid(owner) &&
    typeof namespace === 'string' &&
    /^inventory_prepared_prototype_[a-f0-9]{32}$/u.test(namespace) &&
    Buffer.byteLength(namespace, 'utf8') < MAX_DATABASE_BYTES &&
    namespace === NAMESPACE_PREFIX + owner.replaceAll('-', '');
function configFor(owner) {
    if (!ownerValid(owner)) fail('invalid_owner');
    const namespace = NAMESPACE_PREFIX + owner.replaceAll('-', '');
    if (!namespaceValid(namespace, owner)) fail('ownership_preflight');
    return Object.freeze({
        owner,
        namespace,
        name: 'inventory-wire-w0-' + owner,
        endpoints: ENDPOINTS,
        pins: PINS,
        bounds: BOUNDS,
    });
}
function preflight(config, report) {
    if (
        !namespaceValid(config.namespace, config.owner) ||
        !report ||
        !namespaceValid(report.namespace, config.owner) ||
        report.namespace !== config.namespace ||
        report.freshOwner !== true
    )
        fail('ownership_preflight');
    if (!endpointValid(report.bridge, ENDPOINTS.bridge) || !endpointValid(report.mongo, ENDPOINTS.mongo))
        fail('endpoint_preflight');
    if (!Array.isArray(report.publishedPorts) || report.publishedPorts.length !== 0 || report.network !== 'none')
        fail('network_preflight');
    for (const [key, value] of Object.entries(PINS)) if (report.pins?.[key] !== value) fail('hash_drift');
    if (report.driverVersion !== '4.17.2' || report.bsonVersion !== '4.7.2' || report.mongoVersion !== '4.4.29')
        fail('version_preflight');
    if (
        !Number.isSafeInteger(report.memoryAvailable) ||
        report.memoryAvailable < BOUNDS.minMemory ||
        !Number.isSafeInteger(report.diskAvailable) ||
        report.diskAvailable < BOUNDS.minDisk
    )
        fail('resource_preflight');
    if (report.runtimeEnabled !== false || report.nativeAdapters !== false) fail('execution_gate_held');
}
function deepFreeze(value) {
    if (value && typeof value === 'object') {
        for (const v of Object.values(value)) deepFreeze(v);
        Object.freeze(value);
    }
    return value;
}
function plans(config, anchorId, volumes = []) {
    const base = {
        owner: config.owner,
        publishedPorts: [],
        readOnly: true,
        memoryBytes: 256 * 1024 * 1024,
        cpu: 0.5,
        pids: 128,
    };
    return deepFreeze({
        anchor: {
            ...base,
            role: 'anchor',
            name: config.name + '-anchor',
            image: PINS.runnerImage,
            network: 'none',
            volumes: [],
            entrypoint: 'node',
            command: ['/fixture/inert-anchor.cjs'],
        },
        mongo: {
            ...base,
            role: 'mongo',
            name: config.name + '-mongo',
            image: PINS.mongoImage,
            network: 'container:' + anchorId,
            readOnly: false,
            memoryBytes: 1024 ** 3,
            cpu: 1,
            volumes,
            entrypoint: 'mongod',
            command: [
                '--replSet',
                'wirew0',
                '--bind_ip',
                '127.0.0.1',
                '--port',
                '27017',
                '--wiredTigerCacheSizeGB',
                '0.25',
                '--oplogSize',
                '64',
            ],
        },
        runner: {
            ...base,
            role: 'runner',
            name: config.name + '-runner',
            image: PINS.runnerImage,
            network: 'container:' + anchorId,
            volumes: [],
            entrypoint: 'node',
            command: ['/fixture/w0-entry.cjs'],
            artifactMount: { path: '/fixture', readOnly: true },
            mode: 'MOCK_PREPARATION_ONLY',
        },
    });
}
module.exports = {
    namespaceValid,
    NAMESPACE_PREFIX,
    PINS,
    ENDPOINTS,
    BOUNDS,
    W0Error,
    fail,
    digest,
    identity,
    configFor,
    preflight,
    plans,
};
