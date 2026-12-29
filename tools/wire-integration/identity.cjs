'use strict';
const { NativeHeld, shaValid } = require('../wire-native/gate.cjs');
const { closed, digest } = require('./record.cjs');
const fail = () => {
    throw new NativeHeld('identity_unavailable');
};
function parseIdentity(status, uidMap, gidMap, executable, version) {
    if (
        typeof status !== 'string' ||
        Buffer.byteLength(status) > 65536 ||
        ![uidMap, gidMap].every((s) => typeof s === 'string' && Buffer.byteLength(s) <= 4096)
    )
        fail();
    const field = (name) => {
        const lines = status.split('\n').filter((x) => x.startsWith(name + ':'));
        if (lines.length !== 1) fail();
        return lines[0].slice(name.length + 1).trim();
    };
    if (
        !/^0\s+0\s+0\s+0$/u.test(field('Uid')) ||
        !/^0\s+0\s+0\s+0$/u.test(field('Gid')) ||
        !/^0*(?:\s+0)*$/u.test(field('Groups')) ||
        field('NoNewPrivs') !== '1' ||
        !['CapEff', 'CapPrm', 'CapBnd'].every((k) => /^0{16}$/u.test(field(k)))
    )
        fail();
    for (const text of [uidMap, gidMap]) {
        const rows = text.trim().split('\n');
        if (
            rows.length < 1 ||
            rows.length > 5 ||
            !rows.every((r) => /^\s*[0-9]+\s+[0-9]+\s+[1-9][0-9]*\s*$/u.test(r)) ||
            !/^\s*0\s/u.test(rows[0])
        )
            fail();
    }
    if (
        !['/usr/local/bin/node', '/usr/bin/mongod'].includes(executable) ||
        typeof version !== 'string' ||
        version.length > 64
    )
        fail();
    return {
        uid: 0,
        gid: 0,
        groups: field('Groups').split(/\s+/u).filter(Boolean).map(Number),
        capEff: field('CapEff'),
        capPrm: field('CapPrm'),
        capBnd: field('CapBnd'),
        noNewPrivs: 1,
        uidMapHash: digest(Buffer.from(uidMap)),
        gidMapHash: digest(Buffer.from(gidMap)),
        executableHash: digest(Buffer.from(executable)),
        runtimeVersion: version,
    };
}
function validateIdentity(value, executable) {
    if (
        !closed(value, [
            'uid',
            'gid',
            'groups',
            'capEff',
            'capPrm',
            'capBnd',
            'noNewPrivs',
            'uidMapHash',
            'gidMapHash',
            'executableHash',
            'runtimeVersion',
        ]) ||
        value.uid !== 0 ||
        value.gid !== 0 ||
        !Array.isArray(value.groups) ||
        value.groups.length > 16 ||
        !value.groups.every((x) => x === 0) ||
        !['capEff', 'capPrm', 'capBnd'].every((k) => value[k] === '0000000000000000') ||
        value.noNewPrivs !== 1 ||
        !shaValid(value.uidMapHash) ||
        !shaValid(value.gidMapHash) ||
        value.executableHash !== digest(Buffer.from(executable)) ||
        typeof value.runtimeVersion !== 'string' ||
        value.runtimeVersion.length < 1 ||
        value.runtimeVersion.length > 64
    )
        fail();
    return value;
}
async function observeIdentity(io) {
    try {
        const actual = io.identity();
        if (actual.uid !== 0 || actual.gid !== 0 || actual.executable !== '/usr/local/bin/node') fail();
        return parseIdentity(
            await io.readText('/proc/self/status', 65536),
            await io.readText('/proc/self/uid_map', 4096),
            await io.readText('/proc/self/gid_map', 4096),
            actual.executable,
            actual.version
        );
    } catch {
        fail();
    }
}
module.exports = { parseIdentity, validateIdentity, observeIdentity };
