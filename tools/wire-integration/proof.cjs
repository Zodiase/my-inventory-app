'use strict';
const { NativeHeld, shaValid } = require('../wire-native/gate.cjs');
const { validateReceipt } = require('../wire-host/receipt.cjs');
const { ROWS } = require('../wire-w0/witness.cjs');
const { closed } = require('./record.cjs');
const tx = (v) => typeof v === 'string' && /^(0|[1-9][0-9]{0,18})$/u.test(v) && BigInt(v) <= 9223372036854775807n;
const timestamp = (v) =>
    typeof v === 'string' && /^(0|[1-9][0-9]{0,19})$/u.test(v) && BigInt(v) <= 18446744073709551615n;
function validateNativeReceipt(raw, expected) {
    const fail = () => {
        throw new NativeHeld('native_receipt_invalid');
    };
    if (typeof raw !== 'string' || Buffer.byteLength(raw) > 1048576) fail();
    let r;
    try {
        r = JSON.parse(raw);
    } catch {
        fail();
    }
    if (
        !closed(r, ['status', 'runtimeExecuted', 'proof', 'audit', 'native']) ||
        r.status !== 'baseline' ||
        r.runtimeExecuted !== true ||
        r.proof?.runtimeExecuted !== true
    )
        fail();
    const mockShape = {
        status: r.status,
        runtimeExecuted: false,
        proof: { ...r.proof, runtimeExecuted: false },
        audit: r.audit,
    };
    let basic;
    try {
        basic = validateReceipt(JSON.stringify(mockShape));
    } catch {
        fail();
    }
    const n = r.native;
    if (
        !closed(n, [
            'schema',
            'owner',
            'namespace',
            'requestId',
            'recordHash',
            'bundleManifest',
            'ownershipHash',
            'identity',
            'roles',
            'snapshot',
            'wireCommits',
            'faultsInjected',
            'bodyCount',
            'replayed',
        ]) ||
        n.schema !== 'w0-native/v1' ||
        n.owner !== expected.owner ||
        n.namespace !== expected.namespace ||
        n.requestId !== 'wire-w0-' + expected.owner ||
        !['recordHash', 'bundleManifest', 'ownershipHash'].every(
            (k) => shaValid(expected[k]) && n[k] === expected[k]
        ) ||
        n.faultsInjected !== 0 ||
        n.bodyCount !== 1 ||
        n.replayed !== true
    )
        fail();
    if (
        !Array.isArray(n.roles) ||
        n.roles.length < 3 ||
        n.roles.length > 1024 ||
        !n.roles.every(
            (p) =>
                closed(p, ['role', 'host', 'port']) &&
                ['F', 'F-reconnect', 'W', 'bridge-upstream'].includes(p.role) &&
                p.host === '127.0.0.1' &&
                p.port === (['F', 'F-reconnect'].includes(p.role) ? 28017 : 27017)
        ) ||
        !['F', 'F-reconnect', 'W', 'bridge-upstream'].every((role) => n.roles.some((p) => p.role === role))
    )
        fail();
    try {
        require('./identity.cjs').validateIdentity(n.identity, '/usr/local/bin/node');
    } catch {
        fail();
    }
    const s = n.snapshot,
        w = r.proof.witness;
    if (
        !closed(s, [
            'sessionHash',
            'transactionNumber',
            'readConcern',
            'afterClusterTime',
            'barrierTime',
            'reads',
            'commitWriteConcern',
            'majorityCommit',
        ]) ||
        s.sessionHash !== w.sessionHash ||
        s.transactionNumber !== w.transactionNumber ||
        !tx(s.transactionNumber) ||
        s.readConcern !== 'snapshot' ||
        !timestamp(s.afterClusterTime) ||
        !timestamp(s.barrierTime) ||
        BigInt(s.barrierTime) <= 0n ||
        BigInt(s.afterClusterTime) < BigInt(s.barrierTime) ||
        s.commitWriteConcern !== 'majority' ||
        s.majorityCommit !== true ||
        !Array.isArray(s.reads) ||
        s.reads.length !== 8 ||
        new Set(s.reads.map((x) => x.collection)).size !== 8 ||
        !s.reads.every(
            (x) =>
                closed(x, ['collection', 'sessionHash', 'transactionNumber']) &&
                ROWS.includes(x.collection) &&
                x.sessionHash === s.sessionHash &&
                x.transactionNumber === s.transactionNumber
        )
    )
        fail();
    if (
        !Array.isArray(n.wireCommits) ||
        n.wireCommits.length < 1 ||
        n.wireCommits.length > 256 ||
        !n.wireCommits.every(
            (t) =>
                closed(t, ['sessionHash', 'transactionNumber', 'requests', 'replies', 'ok']) &&
                shaValid(t.sessionHash) &&
                tx(t.transactionNumber) &&
                Number.isSafeInteger(t.requests) &&
                t.requests >= 1 &&
                t.requests === t.replies &&
                t.replies === t.ok
        ) ||
        JSON.stringify(n.wireCommits) !== JSON.stringify(r.proof.bridge.transactions)
    )
        fail();
    return Object.freeze({
        proof: basic.proof,
        ownershipHash: n.ownershipHash,
        recordHash: n.recordHash,
        snapshot: s,
        roleCount: n.roles.length,
        wireCommits: n.wireCommits,
        auditRecords: basic.auditRecords,
        auditBytes: basic.auditBytes,
        runtimeExecuted: true,
    });
}
module.exports = { validateNativeReceipt };
