'use strict';
const { createHash } = require('node:crypto');
const { fail, digest } = require('./config.cjs');
const timeKey = (t) => {
    if (!t || typeof t.getHighBitsUnsigned !== 'function' || typeof t.getLowBitsUnsigned !== 'function')
        fail('causal_barrier');
    const hi = t.getHighBitsUnsigned(),
        lo = t.getLowBitsUnsigned();
    if (!Number.isInteger(hi) || !Number.isInteger(lo) || hi < 0 || lo < 0 || hi > 4294967295 || lo > 4294967295)
        fail('causal_barrier');
    return (BigInt(hi) << 32n) + BigInt(lo);
};
const requestFor = (config) =>
    Object.freeze({
        op: 'create',
        requestId: 'wire-w0-' + config.owner,
        source: { system: 'synthetic', reference: 'wire-w0' },
        item: { name: 'W0 synthetic fixture', isContainer: false },
    });
const ROWS = Object.freeze([
    'prepared_intents',
    'prepared_requests',
    'prepared_items',
    'prepared_outbox',
    'prepared_claims',
    'prepared_evidence',
    'prepared_identities',
    'prepared_tags',
]);
async function coherentWitness(client, config, expected, telemetry) {
    if (
        !expected ||
        expected.requestId !== requestFor(config).requestId ||
        !digest(expected.fingerprint) ||
        typeof expected.itemId !== 'string'
    )
        fail('workload_identity');
    const db = client.db(config.namespace),
        session = client.startSession({ causalConsistency: true });
    try {
        await db
            .collection('wire_w0_control')
            .insertOne(
                { _id: expected.requestId, purpose: 'causal-start-barrier' },
                { session, writeConcern: { w: 'majority', wtimeout: 5000 } }
            );
        const barrier = timeKey(session.operationTime);
        if (barrier <= 0n) fail('causal_barrier');
        session.startTransaction({
            readConcern: { level: 'snapshot' },
            writeConcern: { w: 'majority' },
            readPreference: 'primary',
        });
        const opts = { session },
            id = expected.requestId;
        const intent = await db.collection(ROWS[0]).findOne({ _id: id }, opts);
        const ledger = await db.collection(ROWS[1]).findOne({ _id: id }, opts);
        const item = await db.collection(ROWS[2]).findOne({ _id: expected.itemId }, opts);
        const outbox = await db.collection(ROWS[3]).findOne({ _id: id }, opts);
        const claims = await db.collection(ROWS[4]).find({ 'owners.requestId': id }, opts).toArray();
        const history = await db.collection(ROWS[5]).find({ requestId: id }, opts).toArray();
        const identities = await db.collection(ROWS[6]).find({ itemId: expected.itemId }, opts).toArray();
        const tags = await db.collection(ROWS[7]).find({}, opts).toArray();
        if (
            intent?.state !== 'completed' ||
            intent.generation !== 1 ||
            intent.fingerprint !== expected.fingerprint ||
            ledger?.status !== 'completed' ||
            ledger.generation !== 1 ||
            ledger.protocolVersion !== 2 ||
            intent.protocolVersion !== 2 ||
            ledger.admissionFingerprint !== expected.fingerprint ||
            item?._id !== expected.itemId ||
            item.name !== 'W0 synthetic fixture' ||
            outbox?.state !== 'pending' ||
            outbox.protocolVersion !== 2 ||
            outbox.itemId !== expected.itemId ||
            claims.some((c) => c.owners.some((o) => o.requestId === id)) ||
            identities.length !== 0 ||
            tags.length !== 0
        )
            fail('snapshot_invariant');
        for (const [kind, phase, corr] of [
            ['prepared', 'prepare', 'prepared'],
            ['begin_reserved', 'begin', 'begin'],
            ['completed', 'domain', 'completed'],
        ]) {
            const row = history.find((h) => h.kind === kind);
            if (
                row?.phase !== phase ||
                row.correlation !== corr ||
                row.requestId !== id ||
                row.generation !== 1 ||
                row.fingerprint !== expected.fingerprint ||
                row.scopeDigest !== intent.scopeDigest ||
                row.evidenceSchema !== 1 ||
                row.protocolVersion !== 2
            )
                fail('snapshot_history');
        }
        if (JSON.stringify(ledger.receipt) !== JSON.stringify(intent.receipt)) fail('snapshot_receipt');
        if (history.some((h) => h.kind === 'outcome_unknown')) fail('unexpected_uncertainty');
        // The paired snapshot is returned only after its majority commit. No body callback retry.
        await session.commitTransaction();
        const trace = telemetry.snapshot(session);
        if (
            trace.reads.length !== ROWS.length ||
            new Set(trace.reads.map((r) => r.collection)).size !== ROWS.length ||
            !ROWS.every((name) => trace.reads.some((r) => r.collection === name)) ||
            !digest(trace.sessionHash) ||
            typeof trace.transactionNumber !== 'string' ||
            !/^(0|[1-9][0-9]{0,18})$/u.test(trace.transactionNumber) ||
            BigInt(trace.transactionNumber) > 9223372036854775807n ||
            !trace.reads.every(
                (r) => r.sessionHash === trace.sessionHash && r.transactionNumber === trace.transactionNumber
            ) ||
            timeKey(trace.firstReadAfterClusterTime) < barrier ||
            trace.majorityCommit !== true ||
            trace.readConcern !== 'snapshot' ||
            trace.commitWriteConcern !== 'majority'
        )
            fail('snapshot_telemetry');
        return Object.freeze({
            ok: true,
            collectionCount: ROWS.length,
            sessionHash: trace.sessionHash,
            transactionNumber: trace.transactionNumber,
            barrierConfirmed: true,
            terminalClaimsReleased: true,
            receiptDigest: createHash('sha256').update(JSON.stringify(ledger.receipt)).digest('hex'),
        });
    } catch {
        throw new (require('./config.cjs').W0Error)('witness_failed');
    } finally {
        try {
            if (session.inTransaction()) await session.abortTransaction();
            await session.endSession();
        } catch {
            throw new (require('./config.cjs').W0Error)('witness_failed');
        }
    }
}
module.exports = { coherentWitness, requestFor, ROWS, timeKey };
