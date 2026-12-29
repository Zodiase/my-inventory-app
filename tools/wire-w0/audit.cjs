'use strict';
const { BOUNDS, fail } = require('./config.cjs');
const TYPES = new Set(['ownership', 'preflight', 'wire', 'protocol_failure', 'result', 'cleanup', 'retained']);
const TEXT = new Set(['phase', 'role', 'code', 'command', 'direction', 'kind']);
const VALUES = new Set([
    'anchor',
    'mongo',
    'runner',
    'volume',
    'preflight',
    'created',
    'captured',
    'started',
    'completed',
    'removed',
    'retained',
    'codec_or_transport_rejected',
    'operation_failed',
    'cleanup_failed',
    'client',
    'server',
    'wire',
    'other',
    'hello',
    'ismaster',
    'isMaster',
    'ping',
    'find',
    'getMore',
    'killCursors',
    'insert',
    'update',
    'delete',
    'aggregate',
    'create',
    'createIndexes',
    'listCollections',
    'commitTransaction',
    'abortTransaction',
    'endSessions',
    'buildInfo',
    'replSetGetStatus',
]);
const COUNTS = new Set(['epoch', 'requestId', 'responseTo', 'opcode', 'documents', 'sequences', 'count', 'bytes']);
const FLAGS = new Set(['ok', 'writeConcernError', 'handshake']);
const HASH = new Set(['id', 'sessionHash']);
function createAudit() {
    const records = [];
    let size = 0;
    return Object.freeze({
        record(kind, value) {
            if (!TYPES.has(kind) || !value || typeof value !== 'object') fail('invalid_log');
            const safe = { kind };
            for (const [key, v] of Object.entries(value)) {
                if (TEXT.has(key)) {
                    if (typeof v !== 'string' || !VALUES.has(v)) fail('invalid_log');
                } else if (COUNTS.has(key)) {
                    if (!Number.isSafeInteger(v) || (!['requestId', 'responseTo'].includes(key) && v < 0))
                        fail('invalid_log');
                } else if (FLAGS.has(key)) {
                    if (typeof v !== 'boolean') fail('invalid_log');
                } else if (HASH.has(key)) {
                    if (
                        typeof v !== 'string' ||
                        (!/^[a-f0-9]{64}$/u.test(v) &&
                            !(
                                key === 'id' &&
                                /^inventory-wire-w0-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}-(data|config)$/u.test(
                                    v
                                )
                            ))
                    )
                        fail('invalid_log');
                } else if (key === 'transactionNumber') {
                    if (typeof v !== 'string' || !/^(0|[1-9][0-9]{0,18})$/u.test(v) || BigInt(v) > 9223372036854775807n)
                        fail('invalid_log');
                } else if (key === 'transactionKey') {
                    if (typeof v !== 'string' || !/^[a-f0-9]{64}:(0|[1-9][0-9]{0,18})$/u.test(v)) fail('invalid_log');
                } else fail('invalid_log');
                safe[key] = v;
            }
            if (
                (Object.hasOwn(safe, 'transactionNumber') || Object.hasOwn(safe, 'transactionKey')) &&
                (!safe.sessionHash ||
                    safe.transactionKey !== safe.sessionHash + ':' + safe.transactionNumber ||
                    BigInt(safe.transactionNumber) > 9223372036854775807n)
            )
                fail('invalid_log');
            const bytes = Buffer.byteLength(JSON.stringify(safe));
            if (size + bytes > BOUNDS.logBytes) fail('log_capacity');
            size += bytes;
            records.push(Object.freeze(safe));
        },
        snapshot: () => Object.freeze({ bytes: size, records: Object.freeze([...records]) }),
    });
}
module.exports = { createAudit };
