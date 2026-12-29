'use strict';
const { NativeHeld, ownerValid, shaValid } = require('../wire-native/gate.cjs');
const { PINS } = require('../wire-w0/config.cjs');
const { closed, digest } = require('./record.cjs');
function ownershipSnapshot(resources, record, phase) {
    if (!['probe', 'baseline'].includes(phase)) throw new NativeHeld('ownership_invalid');
    const r = {
        schema: 'w0-ownership/v1',
        owner: record.owner,
        recordHash: record.recordHash,
        bundleManifest: record.bundleManifest,
        phase,
        resources,
    };
    const raw = JSON.stringify(r) + '\n';
    validateOwnership(raw, record, phase);
    return { raw, hash: digest(Buffer.from(raw)) };
}
function validateOwnership(raw, record, phase) {
    const fail = () => {
        throw new NativeHeld('ownership_invalid');
    };
    if (typeof raw !== 'string' || Buffer.byteLength(raw) > 32768) fail();
    let r;
    try {
        r = JSON.parse(raw);
    } catch {
        fail();
    }
    if (
        !closed(r, ['schema', 'owner', 'recordHash', 'bundleManifest', 'phase', 'resources']) ||
        r.schema !== 'w0-ownership/v1' ||
        !ownerValid(r.owner) ||
        r.owner !== record.owner ||
        r.recordHash !== record.recordHash ||
        r.bundleManifest !== record.bundleManifest ||
        r.phase !== phase ||
        !Array.isArray(r.resources) ||
        r.resources.length !== (phase === 'probe' ? 3 : 5)
    )
        fail();
    const roles = phase === 'probe' ? ['data', 'config', 'anchor'] : ['data', 'config', 'anchor', 'mongo', 'runner'];
    for (const role of roles) {
        const group = r.resources.filter((x) => x.role === role);
        if (group.length !== 1) fail();
        const x = group[0],
            volume = ['data', 'config'].includes(role);
        if (
            !closed(x, ['kind', 'role', 'id', 'name', 'owner', 'image', 'network', 'mounts']) ||
            x.kind !== (volume ? 'volume' : 'container') ||
            x.name !== `inventory-wire-w0-${r.owner}-${role}` ||
            x.owner !== r.owner ||
            (volume ? x.id !== x.name : !shaValid(x.id)) ||
            !Array.isArray(x.mounts)
        )
            fail();
        if (volume) {
            if (x.image !== null || x.network !== null || x.mounts.length !== 0) fail();
        } else {
            const anchor = r.resources.find((x) => x.role === 'anchor');
            const expectedMounts =
                role === 'mongo'
                    ? [
                          {
                              kind: 'volume',
                              id: `inventory-wire-w0-${r.owner}-data`,
                              target: '/data/db',
                              readOnly: false,
                          },
                          {
                              kind: 'volume',
                              id: `inventory-wire-w0-${r.owner}-config`,
                              target: '/data/configdb',
                              readOnly: false,
                          },
                      ]
                    : [
                          { kind: 'artifact', id: null, target: '/fixture', readOnly: true },
                          { kind: 'control', id: null, target: '/control', readOnly: true },
                          ...(role === 'anchor'
                              ? [
                                    {
                                        kind: 'volume',
                                        id: `inventory-wire-w0-${r.owner}-data`,
                                        target: '/probe-data',
                                        readOnly: true,
                                    },
                                    {
                                        kind: 'volume',
                                        id: `inventory-wire-w0-${r.owner}-config`,
                                        target: '/probe-config',
                                        readOnly: true,
                                    },
                                ]
                              : []),
                      ];
            if (
                x.mounts.some((m) => !closed(m, ['kind', 'id', 'target', 'readOnly'])) ||
                JSON.stringify([...x.mounts].sort((a, b) => a.target.localeCompare(b.target))) !==
                    JSON.stringify(expectedMounts.sort((a, b) => a.target.localeCompare(b.target)))
            )
                fail();
            if (
                x.image !== (role === 'mongo' ? PINS.mongoImage : PINS.runnerImage) ||
                x.network !== (role === 'anchor' ? 'none' : 'container:' + anchor?.id)
            )
                fail();
        }
    }
    return { ...r, ownershipHash: digest(Buffer.from(raw)), anchorId: r.resources.find((x) => x.role === 'anchor').id };
}
module.exports = { ownershipSnapshot, validateOwnership };
