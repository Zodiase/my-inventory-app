'use strict';
/** Pure bounded synthetic-test codec. No I/O, listener, fault policy or production import. */
const { createHash } = require('node:crypto');
const { TextDecoder } = require('node:util');
const utf8 = new TextDecoder('utf-8', { fatal: true });
const DEFAULTS = Object.freeze({
    frameBytes: 16 * 1024 * 1024,
    bufferedBytes: 32 * 1024 * 1024,
    totalBufferedBytes: 64 * 1024 * 1024,
    outstanding: 32,
    activeEpochs: 8,
    lifetimeEpochs: 128,
    framesPerFeed: 32,
    sections: 16,
    documents: 256,
    elements: 8192,
    depth: 32,
});
const COMMANDS = new Set([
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
const HANDSHAKES = new Set(['hello', 'ismaster', 'isMaster']);
class WireCodecError extends Error {
    constructor(code) {
        super('Wire codec rejected input: ' + code);
        this.name = 'WireCodecError';
        this.code = code;
    }
}
const own = (object, key) => Object.hasOwn(object, key);
const sha = (buffer) => createHash('sha256').update(buffer).digest('hex');
function createWireCodec({ bson, limits = {} } = {}) {
    if (!bson || typeof bson.deserialize !== 'function' || typeof bson.Long?.isLong !== 'function')
        throw new WireCodecError('invalid_dependency');
    const cap = { ...DEFAULTS };
    for (const [key, value] of Object.entries(limits)) {
        if (!own(DEFAULTS, key) || !Number.isSafeInteger(value) || value < 1 || value > DEFAULTS[key])
            throw new WireCodecError('invalid_limits');
        cap[key] = value;
    }
    if (cap.frameBytes < 36 || cap.bufferedBytes < cap.frameBytes || cap.totalBufferedBytes < cap.bufferedBytes)
        throw new WireCodecError('invalid_limits');
    const epochs = new Map();
    let nextEpoch = 0,
        poisoned = false,
        totalBuffered = 0,
        outstanding = 0;
    const reject = (code) => {
        poisoned = true;
        // Discard all retained bytes and correlations on fatal input; no raw data in errors.
        epochs.clear();
        totalBuffered = 0;
        outstanding = 0;
        throw new WireCodecError(code);
    };
    const live = () => {
        if (poisoned) throw new WireCodecError('codec_closed');
    };
    const epochFor = (epoch) => {
        live();
        if (!Number.isSafeInteger(epoch) || !epochs.has(epoch)) reject('unknown_epoch');
        return epochs.get(epoch);
    };
    const need = (start, count, end) => {
        if (!Number.isSafeInteger(count) || count < 0 || start < 0 || start + count > end) reject('malformed_frame');
    };
    const cstring = (bytes, start, end, max = 256) => {
        need(start, 1, end);
        const stop = bytes.indexOf(0, start);
        if (stop < start || stop >= end || stop - start > max) reject('malformed_cstring');
        let value;
        try {
            value = utf8.decode(bytes.subarray(start, stop));
        } catch {
            reject('malformed_utf8');
        }
        return { value, end: stop + 1 };
    };
    // Structural scan precedes native BSON decoding: bounded nesting/elements and no duplicate
    // names, sparse arrays or hidden metadata keys. Native decoder then validates value encodings.
    const scanDocument = (bytes, start, end, budget, depth = 0, array = false) => {
        if (depth > cap.depth) reject('bson_depth_capacity');
        need(start, 5, end);
        const size = bytes.readInt32LE(start),
            stop = start + size;
        if (size < 5 || stop > end || bytes[stop - 1] !== 0) reject('malformed_bson');
        let at = start + 4,
            index = 0;
        const keys = new Set();
        const stringEnd = (position, boundary) => {
            need(position, 4, boundary);
            const n = bytes.readInt32LE(position);
            if (n < 1) reject('malformed_bson');
            need(position + 4, n, boundary);
            if (bytes[position + 4 + n - 1] !== 0) reject('malformed_bson');
            return position + 4 + n;
        };
        while (at < stop - 1) {
            if (++budget.elements > cap.elements) reject('bson_element_capacity');
            const type = bytes[at++],
                key = cstring(bytes, at, stop - 1);
            at = key.end;
            if (keys.has(key.value) || (array && key.value !== String(index++))) reject('ambiguous_bson');
            keys.add(key.value);
            if ([1, 9, 17, 18].includes(type)) {
                need(at, 8, stop - 1);
                at += 8;
            } else if ([2, 13, 14].includes(type)) at = stringEnd(at, stop - 1);
            else if (type === 3 || type === 4) at = scanDocument(bytes, at, stop - 1, budget, depth + 1, type === 4);
            else if (type === 5) {
                need(at, 5, stop - 1);
                const n = bytes.readInt32LE(at);
                need(at + 5, n, stop - 1);
                at += 5 + n;
            } else if ([6, 10, 127, 255].includes(type)) {
                /* no payload */
            } else if (type === 7) {
                need(at, 12, stop - 1);
                at += 12;
            } else if (type === 8) {
                need(at, 1, stop - 1);
                if (bytes[at] > 1) reject('malformed_bson');
                at++;
            } else if (type === 11) {
                at = cstring(bytes, at, stop - 1).end;
                at = cstring(bytes, at, stop - 1).end;
            } else if (type === 12) {
                at = stringEnd(at, stop - 1);
                need(at, 12, stop - 1);
                at += 12;
            } else if (type === 15) {
                need(at, 4, stop - 1);
                const size = bytes.readInt32LE(at),
                    scopeEnd = at + size;
                if (size < 14 || scopeEnd > stop - 1) reject('malformed_bson');
                at = stringEnd(at + 4, scopeEnd);
                at = scanDocument(bytes, at, scopeEnd, budget, depth + 1);
                if (at !== scopeEnd) reject('malformed_bson');
            } else if (type === 16) {
                need(at, 4, stop - 1);
                at += 4;
            } else if (type === 19) {
                need(at, 16, stop - 1);
                at += 16;
            } else reject('unsupported_bson_type');
        }
        if (at !== stop - 1) reject('malformed_bson');
        return stop;
    };
    const decodeDocument = (bytes, start, end, budget) => {
        if (++budget.documents > cap.documents) reject('document_capacity');
        const stop = scanDocument(bytes, start, end, budget);
        let document;
        try {
            document = bson.deserialize(bytes.subarray(start, stop), {
                promoteLongs: false,
                promoteBuffers: false,
                evalFunctions: false,
                bsonRegExp: true,
                validation: { utf8: true },
            });
        } catch {
            reject('malformed_bson');
        }
        return { document, end: stop };
    };
    const sessionMetadata = (document) => {
        const result = {};
        if (own(document, 'lsid')) {
            const lsid = document.lsid;
            if (
                !lsid ||
                Object.keys(lsid).length !== 1 ||
                !own(lsid, 'id') ||
                lsid.id?._bsontype !== 'Binary' ||
                lsid.id.sub_type !== 4 ||
                lsid.id.length() !== 16
            )
                reject('unsupported_session');
            result.sessionHash = sha(Buffer.concat([Buffer.from([4]), Buffer.from(lsid.id.value(true))]));
        }
        if (own(document, 'txnNumber')) {
            if (
                !result.sessionHash ||
                !bson.Long.isLong(document.txnNumber) ||
                document.txnNumber._bsontype !== 'Long' ||
                document.txnNumber.isNegative()
            )
                reject('invalid_transaction');
            result.transactionNumber = document.txnNumber.toString();
            result.transactionKey = result.sessionHash + ':' + result.transactionNumber;
        }
        return result;
    };
    const handshake = (document, reply = false) => {
        if (own(document, 'compression') && (!Array.isArray(document.compression) || document.compression.length !== 0))
            reject('unsupported_compression');
        if (!reply && own(document, 'compressors')) reject('unsupported_compression');
    };
    const parseMessage = (bytes, direction, epoch) => {
        const opcode = bytes.readInt32LE(12),
            budget = { documents: 0, elements: 0 };
        let document,
            sequences = 0;
        if (opcode === 2012) reject('unsupported_compression');
        if (opcode === 2013) {
            need(16, 4, bytes.length);
            const flags = bytes.readUInt32LE(16);
            if (flags & 1) reject('unsupported_checksum');
            if (flags & 2) reject('unsupported_more_to_come');
            if (flags & 65536) reject('unsupported_exhaust');
            if (flags !== 0) reject('unsupported_flags');
            let at = 20,
                sections = 0;
            const identifiers = new Set();
            while (at < bytes.length) {
                if (++sections > cap.sections) reject('section_capacity');
                const kind = bytes[at++];
                if (kind === 0) {
                    if (document !== undefined) reject('ambiguous_body');
                    const decoded = decodeDocument(bytes, at, bytes.length, budget);
                    document = decoded.document;
                    at = decoded.end;
                } else if (kind === 1) {
                    need(at, 4, bytes.length);
                    const size = bytes.readInt32LE(at),
                        stop = at + size;
                    if (size < 5 || stop > bytes.length) reject('malformed_sequence');
                    const name = cstring(bytes, at + 4, stop, 128);
                    if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(name.value)) reject('unsupported_sequence_path');
                    if (identifiers.has(name.value)) reject('ambiguous_sequence');
                    identifiers.add(name.value);
                    sequences++;
                    at = name.end;
                    while (at < stop) at = decodeDocument(bytes, at, stop, budget).end;
                    if (at !== stop) reject('malformed_sequence');
                } else reject('unsupported_section');
            }
            if (document === undefined) reject('missing_body');
            for (const identifier of identifiers) if (own(document, identifier)) reject('ambiguous_sequence');
        } else if (opcode === 2004 && direction === 'client') {
            need(16, 4, bytes.length);
            if (![0, 4].includes(bytes.readInt32LE(16))) reject('unsupported_legacy_flags');
            const ns = cstring(bytes, 20, bytes.length, 64);
            if (ns.value !== 'admin.$cmd') reject('unsupported_legacy_query');
            need(ns.end, 8, bytes.length);
            if (bytes.readInt32LE(ns.end) !== 0 || bytes.readInt32LE(ns.end + 4) !== -1)
                reject('unsupported_legacy_query');
            const decoded = decodeDocument(bytes, ns.end + 8, bytes.length, budget);
            if (decoded.end !== bytes.length) reject('unsupported_legacy_query');
            document = decoded.document;
            if (!HANDSHAKES.has(Object.keys(document)[0])) reject('unsupported_legacy_query');
        } else if (opcode === 1 && direction === 'server') {
            need(16, 20, bytes.length);
            if (
                bytes.readInt32LE(16) !== 0 ||
                bytes.readBigInt64LE(20) !== 0n ||
                bytes.readInt32LE(28) !== 0 ||
                bytes.readInt32LE(32) !== 1
            )
                reject('unsupported_legacy_reply');
            const decoded = decodeDocument(bytes, 36, bytes.length, budget);
            if (decoded.end !== bytes.length) reject('malformed_legacy_reply');
            document = decoded.document;
        } else reject('unsupported_opcode');
        const requestId = bytes.readInt32LE(4),
            responseTo = bytes.readInt32LE(8);
        const base = {
            epoch: epoch.id,
            direction,
            requestId,
            responseTo,
            opcode,
            documents: budget.documents,
            sequences,
        };
        if (direction === 'client') {
            if (responseTo !== 0) reject('invalid_request_header');
            const first = Object.keys(document)[0];
            if (!first) reject('missing_command');
            const isHandshake = HANDSHAKES.has(first);
            if (isHandshake) handshake(document);
            else if (!epoch.handshakeConfirmed) reject('handshake_required');
            if (epoch.pending.has(requestId)) reject('duplicate_request_id');
            if (outstanding >= cap.outstanding) reject('outstanding_capacity');
            const metadata = Object.freeze({
                ...base,
                command: COMMANDS.has(first) ? first : 'other',
                handshake: isHandshake,
                ...sessionMetadata(document),
            });
            epoch.pending.set(requestId, metadata);
            outstanding++;
            return metadata;
        }
        const request = epoch.pending.get(responseTo);
        if (!request) reject('uncorrelated_reply');
        if ((opcode === 1) !== (request.opcode === 2004)) reject('reply_protocol_mismatch');
        if (document.ok !== 0 && document.ok !== 1 && document.ok !== false && document.ok !== true)
            reject('malformed_reply');
        const ok = document.ok === 1 || document.ok === true;
        if (request.handshake) {
            handshake(document, true);
            if (!ok) reject('handshake_failed');
            epoch.handshakeConfirmed = true;
        }
        epoch.pending.delete(responseTo);
        outstanding--;
        return Object.freeze({
            ...base,
            command: request.command,
            handshake: request.handshake,
            ...(request.sessionHash ? { sessionHash: request.sessionHash } : {}),
            ...(request.transactionNumber
                ? { transactionNumber: request.transactionNumber, transactionKey: request.transactionKey }
                : {}),
            ok,
            writeConcernError: own(document, 'writeConcernError'),
        });
    };
    const openEpoch = () => {
        live();
        if (epochs.size >= cap.activeEpochs || nextEpoch >= cap.lifetimeEpochs) reject('epoch_capacity');
        const id = ++nextEpoch;
        epochs.set(id, {
            id,
            handshakeConfirmed: false,
            pending: new Map(),
            client: Buffer.alloc(0),
            server: Buffer.alloc(0),
        });
        return id;
    };
    const feed = (id, direction, chunk) => {
        const epoch = epochFor(id);
        if (!['client', 'server'].includes(direction) || !Buffer.isBuffer(chunk)) reject('invalid_input');
        const previous = epoch[direction];
        if (previous.length + chunk.length > cap.bufferedBytes || totalBuffered + chunk.length > cap.totalBufferedBytes)
            reject('buffer_capacity');
        const bytes = Buffer.concat([previous, chunk]);
        totalBuffered += chunk.length;
        let at = 0;
        const frames = [];
        try {
            while (bytes.length - at >= 4) {
                const size = bytes.readInt32LE(at);
                if (size < 16 || size > cap.frameBytes) reject('frame_capacity');
                if (bytes.length - at < size) break;
                if (frames.length >= cap.framesPerFeed) reject('feed_capacity');
                const frame = Buffer.from(bytes.subarray(at, at + size));
                const metadata = parseMessage(frame, direction, epoch);
                frames.push(Object.freeze({ bytes: frame, metadata }));
                at += size;
            }
            epoch[direction] = Buffer.from(bytes.subarray(at));
            totalBuffered -= at;
            return frames;
        } catch (error) {
            if (error instanceof WireCodecError) throw error;
            reject('malformed_frame');
        }
    };
    const finish = (id, direction) => {
        const epoch = epochFor(id);
        if (!['client', 'server'].includes(direction)) reject('invalid_input');
        if (epoch[direction].length !== 0) reject('truncated_frame');
    };
    const closeEpoch = (id) => {
        const epoch = epochFor(id);
        const result = Object.freeze({
            epoch: id,
            abandonedRequests: epoch.pending.size,
            discardedBufferedBytes: epoch.client.length + epoch.server.length,
        });
        outstanding -= epoch.pending.size;
        totalBuffered -= result.discardedBufferedBytes;
        epochs.delete(id);
        return result;
    };
    const status = () => {
        live();
        return Object.freeze({
            activeEpochs: epochs.size,
            lifetimeEpochs: nextEpoch,
            outstanding,
            bufferedBytes: totalBuffered,
            canAcceptClient: outstanding < cap.outstanding && totalBuffered < cap.totalBufferedBytes,
        });
    };
    return Object.freeze({ openEpoch, feed, finish, closeEpoch, status, limits: Object.freeze(cap) });
}
module.exports = { createWireCodec, WireCodecError, DEFAULTS };
