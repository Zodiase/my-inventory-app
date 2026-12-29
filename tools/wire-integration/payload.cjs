'use strict';
const { createHash } = require('node:crypto');
const { NativeHeld } = require('../wire-native/gate.cjs');
const { PINS } = require('../wire-w0/config.cjs');
const hash = (b) => createHash('sha256').update(b).digest('hex');
function verifyPayload(raw, io, expected) {
    const fail = () => {
        throw new NativeHeld('payload_invalid');
    };
    if (
        typeof raw !== 'string' ||
        Buffer.byteLength(raw) > 1048576 ||
        hash(Buffer.from(raw)) !== expected.bundleManifest
    )
        fail();
    let m;
    try {
        m = JSON.parse(raw);
    } catch {
        fail();
    }
    if (
        m.owner !== expected.owner ||
        !m.files ||
        typeof m.files !== 'object' ||
        Object.entries(PINS).some(([k, v]) => m.pins?.[k] !== v) ||
        Object.keys(m.files).length < 2 ||
        Object.keys(m.files).length > 5000
    )
        fail();
    let size = 0;
    const sources = {};
    for (const [name, meta] of Object.entries(m.files)) {
        if (
            typeof name !== 'string' ||
            name.startsWith('/') ||
            name.split('/').some((x) => !x || x === '.' || x === '..') ||
            !Number.isSafeInteger(meta.bytes) ||
            meta.bytes < 0 ||
            meta.bytes > 16777216 ||
            !/^[a-f0-9]{64}$/u.test(meta.sha256)
        )
            fail();
        size += meta.bytes;
        if (size > 104857600) fail();
        const bytes = io.read(name, meta.bytes + 1),
            stat = io.stat(name);
        if (!stat.file || stat.symlink || stat.writable || bytes.length !== meta.bytes || hash(bytes) !== meta.sha256)
            fail();
        if (/^tools\/wire-(?:integration|native|host|w0|codec)\/[A-Za-z0-9.-]+\.cjs$/u.test(name))
            sources[name] = meta.sha256;
    }
    if (
        ![
            'record',
            'ports',
            'controller',
            'entry',
            'resources',
            'proof',
            'probe-io',
            'ownership',
            'mongo',
            'docker',
            'payload',
            'identity',
            'export',
            'meter',
            'fixed-process',
        ].every((name) => Object.hasOwn(sources, 'tools/wire-integration/' + name + '.cjs'))
    )
        fail();
    return Object.freeze({
        sources,
        fileCount: Object.keys(m.files).length,
        bytes: size,
        manifestHash: expected.bundleManifest,
    });
}
module.exports = { verifyPayload };
