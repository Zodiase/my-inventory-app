'use strict';
const { createHash } = require('node:crypto');
const { NativeHeld, ownerValid, shaValid } = require('../wire-native/gate.cjs');
const { PINS, BOUNDS, configFor } = require('../wire-w0/config.cjs');
// No approved installation or coordinator approval is embedded/supplied by this slice.
const ACTIVE_APPROVAL = Object.freeze({
    schema: 'reviewed-w0-policy/v1',
    issuer: '01a0e625-deaa-7792-8930-c8649c432096',
});
const capabilities = new WeakSet();
const SOURCE_BASE = '9ea56d51c70834d9617eefaedd8f3cf56ce250ce';
const closed = (v, keys) =>
    v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).sort().join('|') === [...keys].sort().join('|');
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
function validateRecord(raw, expected, now, phase = 'run') {
    if (typeof raw !== 'string' || Buffer.byteLength(raw) > 32768) throw new NativeHeld('record_invalid');
    let r;
    try {
        r = JSON.parse(raw);
    } catch {
        throw new NativeHeld('record_invalid');
    }
    const keys = [
        'schema',
        'owner',
        'sourceBase',
        'hostFiles',
        'bundleManifest',
        'pins',
        'startsAt',
        'endsAt',
        'cleanupEndsAt',
        'purpose',
    ];
    if (
        !closed(r, keys) ||
        r.schema !== 'w0-external/v1' ||
        !ownerValid(r.owner) ||
        r.owner !== expected.owner ||
        r.sourceBase !== SOURCE_BASE ||
        r.purpose !== 'W0_NO_FAULT_ONLY' ||
        !shaValid(r.bundleManifest) ||
        r.bundleManifest !== expected.bundleManifest ||
        !closed(r.pins, Object.keys(PINS)) ||
        Object.entries(PINS).some(([k, v]) => r.pins[k] !== v)
    )
        throw new NativeHeld('record_mismatch');
    if (
        !r.hostFiles ||
        !expected.hostFiles ||
        !closed(r.hostFiles, Object.keys(expected.hostFiles)) ||
        Object.entries(expected.hostFiles).some(
            ([k, v]) =>
                !/^tools\/(wire-(?:integration|native|host|w0|codec))\/[a-zA-Z0-9.-]+\.cjs$/u.test(k) ||
                !shaValid(v) ||
                r.hostFiles[k] !== v
        ) ||
        Object.keys(r.hostFiles).length === 0
    )
        throw new NativeHeld('record_source_mismatch');
    if (
        !['run', 'cleanup'].includes(phase) ||
        !['startsAt', 'endsAt', 'cleanupEndsAt'].every((k) => Number.isSafeInteger(r[k])) ||
        r.startsAt < 0 ||
        r.endsAt <= r.startsAt ||
        r.endsAt - r.startsAt > BOUNDS.stageMs ||
        r.cleanupEndsAt <= r.endsAt ||
        r.cleanupEndsAt - r.endsAt > 120000 ||
        !Number.isSafeInteger(now) ||
        now < r.startsAt ||
        now > (phase === 'run' ? r.endsAt : r.cleanupEndsAt)
    )
        throw new NativeHeld('record_lease');
    return Object.freeze({ ...r, recordHash: digest(Buffer.from(raw)), namespace: configFor(r.owner).namespace });
}

function nativeAuthority(surface = 'host') {
    if (ACTIVE_APPROVAL === null) throw new NativeHeld();
    if (
        ACTIVE_APPROVAL.schema !== 'reviewed-w0-policy/v1' ||
        ACTIVE_APPROVAL.issuer !== '01a0e625-deaa-7792-8930-c8649c432096'
    )
        throw new NativeHeld('approval_invalid');
    if (!['host', 'entry'].includes(surface)) throw new NativeHeld('approval_invalid');
    // A future explicit coordinator-installed policy enables only this fixed registry route.
    // Neither CLI/env nor the untrusted record is an approval source. No registry exists in this slice.
    const fs = require('node:fs'),
        path = require('node:path');
    const control = surface === 'host' ? '/private/tmp/inventory-wire-w0-approval' : '/control';
    const controlStat = fs.lstatSync(control);
    if (
        !controlStat.isDirectory() ||
        controlStat.isSymbolicLink() ||
        (controlStat.mode & 0o777) !== (surface === 'host' ? 0o700 : 0o555)
    )
        throw new NativeHeld('approval_invalid');
    const read = (name, max) => {
        const full = control + '/' + name,
            s = fs.lstatSync(full);
        if (!s.isFile() || s.isSymbolicLink() || s.size > max || (s.mode & 0o022) !== 0)
            throw new NativeHeld('approval_invalid');
        return fs.readFileSync(full, 'utf8');
    };
    let permit, raw;
    try {
        permit = JSON.parse(read('approval.json', 32768));
        raw = read('record.json', 32768);
    } catch {
        throw new NativeHeld('approval_invalid');
    }
    if (
        !closed(permit, [
            'schema',
            'approvedBy',
            'approvalReference',
            'recordHash',
            'owner',
            'bundleManifest',
            'hostFiles',
        ]) ||
        permit.schema !== 'w0-coordinator-permit/v1' ||
        permit.approvedBy !== '01a0e625-deaa-7792-8930-c8649c432096' ||
        !(
            typeof permit.approvalReference === 'string' &&
            /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(permit.approvalReference)
        ) ||
        !shaValid(permit.recordHash) ||
        digest(Buffer.from(raw)) !== permit.recordHash
    )
        throw new NativeHeld('approval_invalid');
    const record = validateRecord(raw, permit, Date.now());
    if (surface === 'entry') {
        let ready;
        try {
            ready = JSON.parse(read('ready.json', 32768));
        } catch {
            throw new NativeHeld('export_invalid');
        }
        const names = ['approval.json', 'record.json', 'ownership-' + ready.phase + '.json', 'ready.json'];
        if (
            !closed(ready, ['schema', 'owner', 'recordHash', 'bundleManifest', 'phase', 'files']) ||
            ready.schema !== 'w0-export/v1' ||
            !['probe', 'baseline'].includes(ready.phase) ||
            ready.owner !== record.owner ||
            ready.recordHash !== record.recordHash ||
            ready.bundleManifest !== record.bundleManifest ||
            !closed(
                ready.files,
                names.filter((n) => n !== 'ready.json')
            ) ||
            fs.readdirSync(control).length !== 4
        )
            throw new NativeHeld('export_invalid');
        for (const name of names.filter((n) => n !== 'ready.json'))
            if (digest(Buffer.from(read(name, 32768))) !== ready.files[name]) throw new NativeHeld('export_invalid');
    }

    const root = path.resolve(__dirname, '../..');
    const bundle = surface === 'entry' ? '/fixture' : `/private/tmp/inventory-wire-w0-bundle-${record.owner}`;
    const manifest = fs.readFileSync(bundle + '/manifest.json', 'utf8');
    const payload = require('./payload.cjs').verifyPayload(
        manifest,
        {
            read(name, max) {
                const stat = fs.lstatSync(bundle + '/' + name);
                if (stat.size > max) throw new NativeHeld('payload_invalid');
                return fs.readFileSync(bundle + '/' + name);
            },
            stat(name) {
                const stat = fs.lstatSync(bundle + '/' + name);
                return { file: stat.isFile(), symlink: stat.isSymbolicLink(), writable: (stat.mode & 0o222) !== 0 };
            },
        },
        record
    );
    if (
        Object.keys(payload.sources).length !== Object.keys(record.hostFiles).length ||
        Object.entries(payload.sources).some(([name, value]) => record.hostFiles[name] !== value)
    )
        throw new NativeHeld('approval_source_drift');

    for (const [name, want] of Object.entries(record.hostFiles)) {
        const p = path.join(root, name),
            s = fs.lstatSync(p);
        if (!s.isFile() || s.isSymbolicLink() || digest(fs.readFileSync(p)) !== want)
            throw new NativeHeld('approval_source_drift');
    }
    const cap = Object.freeze({
        ...phaseGuard(record, () => Date.now()),
        mock: false,
        surface,
        owner: record.owner,
        bundleHash: record.bundleManifest,
        contractId: record.recordHash,
        record,
        rawRecord: raw,
        rawApproval: JSON.stringify(permit),
    });
    capabilities.add(cap);
    return cap;
}
function phaseGuard(record, now) {
    let phase = 'run',
        last = record.startsAt;
    const captured = new Set();
    const assert = () => {
        const t = now();
        if (
            !Number.isSafeInteger(t) ||
            t < last ||
            t < record.startsAt ||
            t > (phase === 'run' ? record.endsAt : record.cleanupEndsAt)
        )
            throw new NativeHeld('lease_expired');
        last = t;
    };
    return Object.freeze({
        assert,
        assertRun() {
            assert();
            if (phase !== 'run') throw new NativeHeld('run_lease_expired');
        },
        phase: () => phase,
        enterCleanup() {
            phase = 'cleanup';
            assert();
        },
        capture(id) {
            assert();
            if (
                phase !== 'run' ||
                !(
                    shaValid(id) ||
                    id === `inventory-wire-w0-${record.owner}-data` ||
                    id === `inventory-wire-w0-${record.owner}-config`
                )
            )
                throw new NativeHeld('capture_invalid');
            captured.add(id);
        },
        assertCleanupTarget(id) {
            assert();
            if (phase !== 'cleanup' || !captured.has(id)) throw new NativeHeld('cleanup_target_invalid');
        },
        captured: (id) => captured.has(id),
    });
}
function assertNative(cap) {
    if (!capabilities.has(cap) || cap.mock !== false) throw new NativeHeld('native_fallthrough');
    cap.assert();
}
module.exports = {
    ACTIVE_APPROVAL,
    SOURCE_BASE,
    closed,
    digest,
    validateRecord,
    nativeAuthority,
    assertNative,
    phaseGuard,
};
