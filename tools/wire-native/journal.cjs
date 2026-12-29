'use strict';
const { createHash } = require('node:crypto');
const { ownerValid, shaValid, NativeHeld } = require('./gate.cjs');
function createJournal({ gate, io, owner, bundleHash }) {
    if (!ownerValid(owner) || !shaValid(bundleHash)) throw new NativeHeld('invalid_journal');
    const root = `/private/tmp/inventory-wire-w0-control-${owner}`,
        captured = new Map();
    let initialized = false,
        sequence = 0;
    return Object.freeze({
        root,
        async initialize() {
            gate.assert();
            if (initialized) throw new NativeHeld('journal_reuse');
            await io.mkdirExclusive(root, 0o700);
            await io.mkdirExclusive(root + '/docker-config', 0o700);
            initialized = true;
        },
        async capture(meta) {
            gate.assert();
            if (
                !initialized ||
                !meta ||
                !['volume', 'container'].includes(meta.kind) ||
                typeof meta.id !== 'string' ||
                meta.owner !== owner ||
                !Array.isArray(meta.mounts)
            )
                throw new NativeHeld('invalid_capture');
            const prefix = `inventory-wire-w0-${owner}-`;
            if (
                meta.kind === 'container'
                    ? !shaValid(meta.id) ||
                      !['anchor', 'mongo', 'runner'].includes(meta.role) ||
                      meta.name !== prefix + meta.role
                    : !['data', 'config'].some((suffix) => meta.id === prefix + suffix && meta.name === meta.id)
            )
                throw new NativeHeld('invalid_capture');
            for (const m of meta.mounts)
                if (
                    m.kind === 'volume'
                        ? !['data', 'config'].some((suffix) => m.id === prefix + suffix) ||
                          !['/data/db', '/data/configdb'].includes(m.target) ||
                          m.readOnly !== false
                        : m.kind !== 'artifact' || m.target !== '/fixture' || m.readOnly !== true
                )
                    throw new NativeHeld('invalid_capture');
            const record = {
                owner,
                bundleHash,
                sequence: ++sequence,
                kind: meta.kind,
                id: meta.id,
                name: meta.name,
                role: meta.role,
                mounts: meta.mounts.map((m) => ({ kind: m.kind, id: m.id, target: m.target, readOnly: m.readOnly })),
            };
            const bytes = Buffer.from(JSON.stringify(record) + '\n');
            await io.durableExclusive(root + '/ownership-' + String(sequence).padStart(6, '0') + '.json', bytes);
            captured.set(meta.id, createHash('sha256').update(bytes).digest('hex'));
        },
        captured: (id) => captured.has(id),
    });
}
module.exports = { createJournal };
