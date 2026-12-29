'use strict';
const { closed, validateRecord } = require('./record.cjs');
const { validateOwnership } = require('./ownership.cjs');
const { NativeHeld } = require('../wire-native/gate.cjs');
function validateExport(name, raw, record) {
    const fail = () => {
        throw new NativeHeld('export_invalid');
    };
    if (typeof raw !== 'string' || Buffer.byteLength(raw) > 32768) fail();
    let value;
    try {
        value = JSON.parse(raw);
    } catch {
        fail();
    }
    if (name === 'record.json') {
        try {
            validateRecord(
                raw,
                { owner: record.owner, bundleManifest: record.bundleManifest, hostFiles: record.hostFiles },
                record.startsAt
            );
        } catch {
            fail();
        }
        if (raw !== record.rawRecord && require('./record.cjs').digest(Buffer.from(raw)) !== record.recordHash) fail();
    } else if (name === 'approval.json') {
        if (
            !closed(value, [
                'schema',
                'approvedBy',
                'approvalReference',
                'recordHash',
                'owner',
                'bundleManifest',
                'hostFiles',
            ]) ||
            value.schema !== 'w0-coordinator-permit/v1' ||
            value.approvedBy !== '01a0e625-deaa-7792-8930-c8649c432096' ||
            typeof value.approvalReference !== 'string' ||
            !/^[a-f0-9-]{36}$/u.test(value.approvalReference) ||
            !['owner', 'recordHash', 'bundleManifest'].every((k) => value[k] === record[k]) ||
            JSON.stringify(value.hostFiles) !== JSON.stringify(record.hostFiles)
        )
            fail();
    } else if (['ownership-probe.json', 'ownership-baseline.json'].includes(name)) {
        try {
            validateOwnership(raw, record, name === 'ownership-probe.json' ? 'probe' : 'baseline');
        } catch {
            fail();
        }
    } else fail();
    return Buffer.from(raw);
}

async function validateFrozenExport(io, record, phase) {
    const fail = () => {
        throw new NativeHeld('export_invalid');
    };
    const dir = await io.directory();
    if (dir.symlink || dir.mode !== 0o555) fail();
    const names = await io.names(),
        expected = ['approval.json', 'record.json', 'ownership-' + phase + '.json', 'ready.json'];
    if (names.length !== 4 || !expected.every((x) => names.includes(x))) fail();
    const read = async (name) => {
        const stat = await io.stat(name);
        if (!stat.file || stat.symlink || stat.mode !== 0o444 || stat.bytes > 32768) fail();
        return io.read(name);
    };
    let ready;
    try {
        ready = JSON.parse(await read('ready.json'));
    } catch {
        fail();
    }
    if (
        !closed(ready, ['schema', 'owner', 'recordHash', 'bundleManifest', 'phase', 'files']) ||
        ready.schema !== 'w0-export/v1' ||
        ready.owner !== record.owner ||
        ready.recordHash !== record.recordHash ||
        ready.bundleManifest !== record.bundleManifest ||
        ready.phase !== phase ||
        !closed(
            ready.files,
            expected.filter((n) => n !== 'ready.json')
        )
    )
        fail();
    for (const name of expected.filter((n) => n !== 'ready.json')) {
        const raw = await read(name);
        validateExport(name, raw, record);
        if (require('./record.cjs').digest(Buffer.from(raw)) !== ready.files[name]) fail();
    }
    return ready;
}
async function freezeExport(io, { record, phase, approval, rawRecord, ownership }) {
    const files = { 'approval.json': approval, 'record.json': rawRecord, ['ownership-' + phase + '.json']: ownership };
    for (const [name, raw] of Object.entries(files)) validateExport(name, raw, record);
    const stat = await io.directory();
    if (stat.symlink || stat.mode !== 0o700 || (await io.names()).length !== 0) throw new NativeHeld('export_invalid');
    const hashes = {};
    for (const [name, raw] of Object.entries(files)) {
        await io.writeExclusive(name, Buffer.from(raw), 0o444);
        hashes[name] = require('./record.cjs').digest(Buffer.from(raw));
    }
    const ready = {
        schema: 'w0-export/v1',
        owner: record.owner,
        recordHash: record.recordHash,
        bundleManifest: record.bundleManifest,
        phase,
        files: hashes,
    };
    await io.writeExclusive('ready.json', Buffer.from(JSON.stringify(ready) + '\n'), 0o444);
    await io.sync();
    await io.freeze(0o555);
    await io.sync();
    await validateFrozenExport(io, record, phase);
    return ready;
}
module.exports = { validateExport, freezeExport, validateFrozenExport };
