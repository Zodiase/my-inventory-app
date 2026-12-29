'use strict';
const { digest, BOUNDS } = require('../wire-w0/config.cjs');
const { createAudit } = require('../wire-w0/audit.cjs');
const { NativeHeld } = require('../wire-native/gate.cjs');
const closed = (v, keys) =>
    v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).every((k) => keys.includes(k));
const txNumber = (v) => typeof v === 'string' && /^(0|[1-9][0-9]{0,18})$/u.test(v) && BigInt(v) <= 9223372036854775807n;
const count = (v) => Number.isSafeInteger(v) && v >= 0;
const safeProof = (proof) => {
    if (
        !closed(proof, ['ok', 'bodyCount', 'replay', 'witness', 'bridge', 'faultsInjected', 'runtimeExecuted']) ||
        proof.ok !== true ||
        proof.bodyCount !== 1 ||
        proof.replay !== true ||
        proof.faultsInjected !== 0 ||
        proof.runtimeExecuted !== false
    )
        return false;
    const w = proof.witness,
        b = proof.bridge;
    if (
        !closed(w, [
            'ok',
            'collectionCount',
            'sessionHash',
            'transactionNumber',
            'barrierConfirmed',
            'terminalClaimsReleased',
            'receiptDigest',
        ]) ||
        w.ok !== true ||
        w.collectionCount !== 8 ||
        !digest(w.sessionHash) ||
        !txNumber(w.transactionNumber) ||
        w.barrierConfirmed !== true ||
        w.terminalClaimsReleased !== true ||
        !digest(w.receiptDigest)
    )
        return false;
    if (
        !closed(b, [
            'connections',
            'handshakes',
            'clientFrames',
            'serverFrames',
            'bytes',
            'faultsInjected',
            'drops',
            'protocolRejects',
            'failed',
            'activePairs',
            'transactions',
        ]) ||
        b.failed !== false ||
        b.faultsInjected !== 0 ||
        b.drops !== 0 ||
        b.protocolRejects !== 0 ||
        b.activePairs !== 0 ||
        !['connections', 'handshakes', 'clientFrames', 'serverFrames', 'bytes'].every((k) => count(b[k])) ||
        b.connections < 2 ||
        b.handshakes < 2 ||
        !Array.isArray(b.transactions) ||
        b.transactions.length === 0 ||
        b.transactions.length > 256
    )
        return false;
    return b.transactions.every(
        (t) =>
            closed(t, ['sessionHash', 'transactionNumber', 'requests', 'replies', 'ok']) &&
            digest(t.sessionHash) &&
            txNumber(t.transactionNumber) &&
            count(t.requests) &&
            t.requests >= 1 &&
            t.requests === t.replies &&
            t.replies === t.ok
    );
};

function validateReceipt(raw) {
    if (typeof raw !== 'string' || Buffer.byteLength(raw) > 1048576) throw new NativeHeld('child_receipt_invalid');
    let value;
    try {
        value = JSON.parse(raw);
    } catch {
        throw new NativeHeld('child_receipt_invalid');
    }
    if (
        !closed(value, ['status', 'proof', 'audit', 'runtimeExecuted']) ||
        value.status !== 'baseline' ||
        value.runtimeExecuted !== false ||
        !safeProof(value.proof) ||
        !closed(value.audit, ['bytes', 'records']) ||
        !Array.isArray(value.audit.records) ||
        value.audit.records.length > 8192
    )
        throw new NativeHeld('child_receipt_invalid');
    const audit = createAudit();
    try {
        for (const record of value.audit.records) {
            if (!record || typeof record !== 'object') throw Error();
            const { kind, ...fields } = record;
            audit.record(kind, fields);
        }
    } catch {
        throw new NativeHeld('child_receipt_invalid');
    }
    if (audit.snapshot().bytes !== value.audit.bytes || value.audit.bytes > BOUNDS.logBytes)
        throw new NativeHeld('child_receipt_invalid');
    return Object.freeze({
        proof: value.proof,
        auditRecords: value.audit.records.length,
        auditBytes: value.audit.bytes,
    });
}
module.exports = { validateReceipt };
