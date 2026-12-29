'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const bsonPath = '/Volumes/Expansion/workspace/my-inventory-app/meteor-app/node_modules/bson';
const bson = require(bsonPath);
assert.equal(require(bsonPath + '/package.json').version, '4.7.2');
const { createWireCodec, WireCodecError } = require('./codec.cjs');
const CANARY = 'SECRET-CANARY-DO-NOT-EXPOSE';
const serial = (d) => bson.serialize(d);
const int = (n) => {
    const b = Buffer.alloc(4);
    b.writeInt32LE(n);
    return b;
};
const frame = (opcode, payload, requestId = 1, responseTo = 0) =>
    Buffer.concat([int(16 + payload.length), int(requestId), int(responseTo), int(opcode), payload]);
const msg = (doc, id = 1, responseTo = 0, extras = [], flags = 0) =>
    frame(2013, Buffer.concat([int(flags), Buffer.from([0]), serial(doc), ...extras]), id, responseTo);
const sequence = (identifier, documents) => {
    const payload = Buffer.concat([Buffer.from(identifier + '\0'), ...documents.map(serial)]);
    return Buffer.concat([Buffer.from([1]), int(4 + payload.length), payload]);
};
const query = (doc = { ismaster: 1, compression: [] }, id = 1) =>
    frame(2004, Buffer.concat([int(0), Buffer.from('admin.$cmd\0'), int(0), int(-1), serial(doc)]), id);
const reply = (doc = { ok: 1, maxWireVersion: 9, compression: [] }, to = 1, id = 20) =>
    frame(1, Buffer.concat([int(0), Buffer.alloc(8), int(0), int(1), serial(doc)]), id, to);
const factory = (limits) => createWireCodec({ bson, limits });
const ready = (limits) => {
    const codec = factory(limits),
        epoch = codec.openEpoch();
    codec.feed(epoch, 'client', query());
    codec.feed(epoch, 'server', reply());
    return { codec, epoch };
};
const lsid = { id: new bson.Binary(Buffer.alloc(16, 7), 4) };
const tx = (n = '9007199254740993', extra = {}) => ({
    commitTransaction: 1,
    lsid,
    txnNumber: bson.Long.fromString(n),
    autocommit: false,
    ...extra,
});
const rejected = (fn, code) =>
    assert.throws(fn, (e) => {
        assert(e instanceof WireCodecError);
        assert.equal(e.code, code);
        assert(!JSON.stringify({ name: e.name, message: e.message, code: e.code, stack: e.stack }).includes(CANARY));
        return true;
    });

test('module import creates no runtime binding or process side effects', () => {
    const resolved = require.resolve('./codec.cjs'),
        previous = Module._load;
    const blocked = new Set([
        'net',
        'node:net',
        'tls',
        'node:tls',
        'http',
        'node:http',
        'https',
        'node:https',
        'dns',
        'node:dns',
        'dgram',
        'node:dgram',
        'child_process',
        'node:child_process',
        'fs',
        'node:fs',
    ]);
    delete require.cache[resolved];
    try {
        Module._load = function (name, ...args) {
            assert(!blocked.has(name), 'Unexpected runtime dependency');
            return previous.call(this, name, ...args);
        };
        const imported = require('./codec.cjs');
        assert.equal(typeof imported.createWireCodec, 'function');
    } finally {
        Module._load = previous;
    }
});

test('legacy handshake fragmentation at every byte boundary and reply correlation preserve bytes', () => {
    const input = query({ ismaster: 1, compression: [], client: { canary: CANARY } });
    for (let split = 1; split < input.length; split++) {
        const codec = factory(),
            epoch = codec.openEpoch();
        assert.deepEqual(codec.feed(epoch, 'client', input.subarray(0, split)), []);
        const result = codec.feed(epoch, 'client', input.subarray(split));
        assert.deepEqual(result[0].bytes, input);
        assert.equal(result[0].metadata.handshake, true);
        assert(!JSON.stringify(result[0].metadata).includes(CANARY));
        const output = reply(),
            splitReply = Math.min(split, output.length - 1);
        const received = [
            ...codec.feed(epoch, 'server', output.subarray(0, splitReply)),
            ...codec.feed(epoch, 'server', output.subarray(splitReply)),
        ];
        assert.deepEqual(received[0].bytes, output);
        assert.equal(received[0].metadata.responseTo, 1);
        assert.equal(codec.status().outstanding, 0);
        codec.finish(epoch, 'client');
        codec.finish(epoch, 'server');
    }
});

test('OP_MSG body and document sequences preserve non-target bytes without payload metadata', () => {
    const { codec, epoch } = ready();
    const input = msg(
        {
            insert: 'privateCollection',
            $db: 'privateDB',
            secret: CANARY,
            lsid,
            txnNumber: bson.Long.fromString('9007199254740993'),
        },
        42,
        0,
        [sequence('documents', [{ value: CANARY }, { x: 2 }])]
    );
    const result = codec.feed(epoch, 'client', input)[0];
    assert.deepEqual(result.bytes, input);
    assert.equal(result.metadata.documents, 3);
    assert.equal(result.metadata.sequences, 1);
    assert.equal(result.metadata.command, 'insert');
    assert.equal(result.metadata.transactionNumber, '9007199254740993');
    assert.match(result.metadata.sessionHash, /^[a-f0-9]{64}$/u);
    assert(!JSON.stringify(result.metadata).includes(CANARY));
    const response = codec.feed(epoch, 'server', msg({ ok: 0, errmsg: CANARY }, 10, 42))[0];
    assert.equal(response.metadata.ok, false);
    assert.equal(response.metadata.transactionKey, result.metadata.transactionKey);
    assert(!JSON.stringify(response.metadata).includes(CANARY));
});

test('sequence-before-body is accepted, both section orders preserve exact bytes', () => {
    const { codec, epoch } = ready();
    const input = frame(
        2013,
        Buffer.concat([
            int(0),
            sequence('updates', [{ q: { a: 1 }, u: { $set: { b: 2 } } }]),
            Buffer.from([0]),
            serial({ update: 'x', $db: 'db' }),
        ]),
        30
    );
    const output = codec.feed(epoch, 'client', input)[0];
    assert.deepEqual(output.bytes, input);
    assert.equal(output.metadata.documents, 2);
});

test('coalesced requests and split replies correlate each request, not global response ID', () => {
    const { codec, epoch } = ready();
    const a = msg({ ping: 1 }, 8),
        b = msg(tx(), 9);
    const received = codec.feed(epoch, 'client', Buffer.concat([a, b]));
    assert.equal(received.length, 2);
    assert.deepEqual(
        received.map((x) => x.bytes),
        [a, b]
    );
    const responses = Buffer.concat([msg({ ok: 1 }, 50, 9), msg({ ok: 1 }, 50, 8)]);
    const output = [];
    for (const byte of responses) output.push(...codec.feed(epoch, 'server', Buffer.from([byte])));
    assert.deepEqual(
        output.map((x) => x.metadata.command),
        ['commitTransaction', 'ping']
    );
    assert.equal(codec.status().bufferedBytes, 0);
    assert.equal(codec.status().outstanding, 0);
});

test('connection epochs isolate reused IDs; same session int64 identity survives reconnect', () => {
    const { codec, epoch: first } = ready();
    const one = codec.feed(first, 'client', msg(tx(), 5))[0];
    assert.equal(codec.closeEpoch(first).abandonedRequests, 1);
    const second = codec.openEpoch();
    assert.notEqual(first, second);
    codec.feed(second, 'client', query());
    codec.feed(second, 'server', reply());
    const two = codec.feed(second, 'client', msg(tx(), 5))[0];
    assert.equal(one.metadata.transactionKey, two.metadata.transactionKey);
    const response = codec.feed(second, 'server', msg({ ok: 1 }, 2, 5))[0];
    assert.equal(response.metadata.epoch, second);
    assert.equal(codec.status().outstanding, 0);
    rejected(() => codec.feed(first, 'server', msg({ ok: 1 }, 2, 5)), 'unknown_epoch');
});

test('exact signed int64 transaction values remain distinct above 2^53', () => {
    const { codec, epoch } = ready();
    const values = ['9007199254740992', '9007199254740993', '9223372036854775807'];
    const results = values.map((value, i) => codec.feed(epoch, 'client', msg(tx(value), i + 2))[0].metadata);
    assert.deepEqual(
        results.map((x) => x.transactionNumber),
        values
    );
    assert.equal(new Set(results.map((x) => x.transactionKey)).size, 3);
});

for (const [label, document] of [
    ['lossy double', { commitTransaction: 1, lsid, txnNumber: 9007199254740992 }],
    ['negative', tx('-1')],
    ['missing session', { commitTransaction: 1, txnNumber: bson.Long.fromNumber(1) }],
    ['timestamp type', { commitTransaction: 1, lsid, txnNumber: bson.Timestamp.fromNumber(1) }],
])
    test('reject invalid transaction identity: ' + label, () => {
        const { codec, epoch } = ready();
        rejected(() => codec.feed(epoch, 'client', msg(document)), 'invalid_transaction');
    });

test('only synthetic UUID session shape is accepted; raw session never leaks', () => {
    const { codec, epoch } = ready();
    rejected(() => codec.feed(epoch, 'client', msg({ find: CANARY, lsid: { id: CANARY } })), 'unsupported_session');
});

for (const [flags, code] of [
    [1, 'unsupported_checksum'],
    [2, 'unsupported_more_to_come'],
    [65536, 'unsupported_exhaust'],
    [4, 'unsupported_flags'],
    [131072, 'unsupported_flags'],
])
    test('explicit unsupported OP_MSG flags fail closed: ' + flags, () => {
        const { codec, epoch } = ready();
        rejected(() => codec.feed(epoch, 'client', msg({ ping: CANARY }, 2, 0, [], flags)), code);
        rejected(() => codec.status(), 'codec_closed');
    });

test('OP_COMPRESSED is rejected without parsing or logging payload', () => {
    const { codec, epoch } = ready();
    rejected(() => codec.feed(epoch, 'client', frame(2012, Buffer.from(CANARY))), 'unsupported_compression');
});

test('compression negotiation is refused in requests and replies', () => {
    for (const side of ['client', 'server']) {
        const codec = factory(),
            epoch = codec.openEpoch();
        if (side === 'client')
            rejected(
                () => codec.feed(epoch, side, query({ ismaster: 1, compression: [CANARY] })),
                'unsupported_compression'
            );
        else {
            codec.feed(epoch, 'client', query());
            rejected(() => codec.feed(epoch, side, reply({ ok: 1, compression: [CANARY] })), 'unsupported_compression');
        }
    }
});

test('legacy handshake reconnect and OP_MSG hello pass-through both work', () => {
    const codec = factory(),
        epoch = codec.openEpoch();
    const req = msg({ hello: 1, compression: [] }, 3);
    assert.deepEqual(codec.feed(epoch, 'client', req)[0].bytes, req);
    codec.feed(epoch, 'server', msg({ ok: 1, compression: [] }, 4, 3));
    assert.equal(codec.feed(epoch, 'client', msg({ ping: 1 }, 5))[0].metadata.command, 'ping');
});

test('non-handshake traffic before confirmed handshake cannot silently bypass', () => {
    const codec = factory(),
        epoch = codec.openEpoch();
    rejected(() => codec.feed(epoch, 'client', msg(tx())), 'handshake_required');
});

for (const size of [-1, 0, 4, 15, 16 * 1024 * 1024 + 1])
    test('invalid declared frame length fails before allocation: ' + size, () => {
        const codec = factory(),
            epoch = codec.openEpoch();
        rejected(() => codec.feed(epoch, 'client', int(size)), 'frame_capacity');
    });

test('truncated frame and malformed native BSON errors are sanitized', () => {
    const a = ready();
    a.codec.feed(a.epoch, 'client', msg(tx()).subarray(0, 11));
    rejected(() => a.codec.finish(a.epoch, 'client'), 'truncated_frame');
    const b = ready(),
        malformed = msg({ find: CANARY });
    malformed.writeInt32LE(1000000, 21);
    rejected(() => b.codec.feed(b.epoch, 'client', malformed), 'malformed_bson');
});

for (const [label, extras, code] of [
    ['duplicate body', [Buffer.concat([Buffer.from([0]), serial({ x: CANARY })])], 'ambiguous_body'],
    ['unknown section', [Buffer.from([3, ...Buffer.from(CANARY)])], 'unsupported_section'],
    ['short sequence', [Buffer.concat([Buffer.from([1]), int(4)])], 'malformed_sequence'],
    ['oversized sequence', [Buffer.concat([Buffer.from([1]), int(10000), Buffer.from('x\0')])], 'malformed_sequence'],
    ['duplicate sequence ID', [sequence('documents', []), sequence('documents', [])], 'ambiguous_sequence'],
    ['dotted sequence path', [sequence('a.b', [])], 'unsupported_sequence_path'],
])
    test('malformed/unsupported sections: ' + label, () => {
        const { codec, epoch } = ready();
        rejected(() => codec.feed(epoch, 'client', msg({ insert: CANARY }, 7, 0, extras)), code);
    });

test('body sequence collision and missing body are rejected', () => {
    const a = ready();
    rejected(
        () =>
            a.codec.feed(a.epoch, 'client', msg({ insert: CANARY, documents: [] }, 2, 0, [sequence('documents', [])])),
        'ambiguous_sequence'
    );
    const b = ready();
    rejected(() => b.codec.feed(b.epoch, 'client', frame(2013, int(0))), 'missing_body');
});

test('duplicate BSON command/metadata keys cannot hide an alternate transaction', () => {
    const { codec, epoch } = ready();
    const first = serial({ ping: 1 }),
        second = serial({ ping: CANARY });
    const duplicate = Buffer.concat([int(first.length + second.length - 5), first.subarray(4, -1), second.subarray(4)]);
    const input = frame(2013, Buffer.concat([int(0), Buffer.from([0]), duplicate]));
    rejected(() => codec.feed(epoch, 'client', input), 'ambiguous_bson');
});

test('depth, element, section, document and frames-per-feed caps are enforced', () => {
    const cases = [
        [{ depth: 1 }, () => msg({ ping: 1, a: { b: { c: CANARY } } }), 'bson_depth_capacity'],
        [{ elements: 3 }, () => msg({ ping: 1, a: 1, b: 1, c: CANARY }), 'bson_element_capacity'],
        [{ sections: 1 }, () => msg({ insert: CANARY }, 3, 0, [sequence('documents', [])]), 'section_capacity'],
        [
            { documents: 1 },
            () => msg({ insert: CANARY }, 3, 0, [sequence('documents', [{ a: 1 }])]),
            'document_capacity',
        ],
        [{ framesPerFeed: 1 }, () => Buffer.concat([msg({ ping: 1 }, 3), msg({ ping: 1 }, 4)]), 'feed_capacity'],
    ];
    for (const [limits, input, code] of cases) {
        const { codec, epoch } = ready(limits);
        rejected(() => codec.feed(epoch, 'client', input()), code);
    }
});

test('outstanding capacity exposes pure backpressure and permits server drain', () => {
    const { codec, epoch } = ready({ outstanding: 1 });
    codec.feed(epoch, 'client', msg({ ping: 1 }, 4));
    assert.equal(codec.status().canAcceptClient, false);
    codec.feed(epoch, 'server', msg({ ok: 1 }, 5, 4));
    assert.equal(codec.status().canAcceptClient, true);
    codec.feed(epoch, 'client', msg({ ping: 1 }, 4));
    rejected(() => codec.feed(epoch, 'client', msg({ ping: CANARY }, 6)), 'outstanding_capacity');
});

test('buffer budgets, active/lifetime epoch caps and abandoned state are bounded', () => {
    const codec = factory({ frameBytes: 256, bufferedBytes: 256, totalBufferedBytes: 256 }),
        epoch = codec.openEpoch();
    const input = Buffer.concat([int(256), Buffer.alloc(252)]);
    codec.feed(epoch, 'client', input.subarray(0, 200));
    rejected(() => codec.feed(epoch, 'server', Buffer.alloc(57)), 'buffer_capacity');
    const c = factory({ activeEpochs: 1 });
    c.openEpoch();
    rejected(() => c.openEpoch(), 'epoch_capacity');
    const d = factory({ lifetimeEpochs: 1 });
    const id = d.openEpoch();
    assert.equal(d.closeEpoch(id).abandonedRequests, 0);
    rejected(() => d.openEpoch(), 'epoch_capacity');
});

test('request ID collisions, uncorrelated replies and protocol mismatch fail closed', () => {
    const a = ready();
    a.codec.feed(a.epoch, 'client', msg({ ping: 1 }, 2));
    rejected(() => a.codec.feed(a.epoch, 'client', msg({ ping: CANARY }, 2)), 'duplicate_request_id');
    const b = ready();
    rejected(() => b.codec.feed(b.epoch, 'server', msg({ ok: 1, errmsg: CANARY }, 2, 999)), 'uncorrelated_reply');
    const c = ready();
    c.codec.feed(c.epoch, 'client', msg({ ping: 1 }, 2));
    rejected(() => c.codec.feed(c.epoch, 'server', reply(undefined, 2)), 'reply_protocol_mismatch');
});

test('unknown command and all reply payload text stay outside metadata', () => {
    const { codec, epoch } = ready();
    const r = codec.feed(epoch, 'client', msg({ [CANARY]: 1, hidden: CANARY }, 6))[0];
    assert.equal(r.metadata.command, 'other');
    assert(!JSON.stringify(r.metadata).includes(CANARY));
    const s = codec.feed(
        epoch,
        'server',
        msg({ ok: 1, writeConcernError: { errmsg: CANARY }, errorLabels: [CANARY] }, 7, 6)
    )[0];
    assert.equal(s.metadata.writeConcernError, true);
    assert(!JSON.stringify(s.metadata).includes(CANARY));
});

test('source chunk mutation after feed cannot mutate retained/returned frame bytes', () => {
    const { codec, epoch } = ready();
    const bytes = msg({ ping: 1 }, 8),
        expected = Buffer.from(bytes);
    const outputs = codec.feed(epoch, 'client', bytes);
    bytes.fill(0);
    assert.deepEqual(outputs[0].bytes, expected);
    assert(Object.isFrozen(outputs[0].metadata));
});

test('unterminated cstrings, bad UTF8, sparse arrays and malformed reply shape fail closed', () => {
    const a = ready();
    const noNull = frame(2004, Buffer.concat([int(0), Buffer.from(CANARY)]), 2);
    rejected(() => a.codec.feed(a.epoch, 'client', noNull), 'malformed_cstring');
    const b = ready();
    const raw = serial({ ping: 1 });
    raw[5] = 0xff;
    rejected(
        () => b.codec.feed(b.epoch, 'client', frame(2013, Buffer.concat([int(0), Buffer.from([0]), raw]))),
        'malformed_utf8'
    );
    const c = ready();
    const array = serial({ ping: 1, a: ['x'] });
    const index = array.indexOf(Buffer.from([2, 48, 0]));
    assert(index > 0);
    array[index + 1] = 49;
    rejected(
        () => c.codec.feed(c.epoch, 'client', frame(2013, Buffer.concat([int(0), Buffer.from([0]), array]))),
        'ambiguous_bson'
    );
    const d = ready();
    d.codec.feed(d.epoch, 'client', msg({ ping: 1 }, 3));
    rejected(() => d.codec.feed(d.epoch, 'server', msg({ ok: CANARY }, 4, 3)), 'malformed_reply');
});

test('legacy non-handshake queries and legacy reply cursor/flags are explicitly unsupported', () => {
    const a = factory(),
        first = a.openEpoch();
    rejected(() => a.feed(first, 'client', query({ find: CANARY })), 'unsupported_legacy_query');
    const b = factory(),
        second = b.openEpoch();
    b.feed(second, 'client', query());
    const wrong = reply();
    wrong.writeInt32LE(2, 16);
    rejected(() => b.feed(second, 'server', wrong), 'unsupported_legacy_reply');
});

test('empty chunks are inert, close discards partial bytes and metadata remains immutable', () => {
    const { codec, epoch } = ready();
    assert.deepEqual(codec.feed(epoch, 'client', Buffer.alloc(0)), []);
    codec.feed(epoch, 'client', msg({ ping: 1 }, 5).subarray(0, 7));
    const closed = codec.closeEpoch(epoch);
    assert.equal(closed.discardedBufferedBytes, 7);
    assert.equal(codec.status().bufferedBytes, 0);
    assert.equal(codec.status().outstanding, 0);
});

test('constructor rejects unknown/expanded limits and unsupported dependencies without echo', () => {
    rejected(() => createWireCodec(), 'invalid_dependency');
    rejected(() => createWireCodec({ bson, limits: { [CANARY]: 1 } }), 'invalid_limits');
    rejected(() => factory({ outstanding: 100 }), 'invalid_limits');
    rejected(() => factory({ frameBytes: 500, bufferedBytes: 400 }), 'invalid_limits');
});

test('native BSON value decoding errors are sanitized and BSON code is not evaluated', () => {
    const a = ready(),
        malformed = serial({ ping: 1, value: CANARY });
    const valueAt = malformed.indexOf(Buffer.from(CANARY));
    assert(valueAt > 0);
    malformed[valueAt] = 0xff;
    rejected(
        () => a.codec.feed(a.epoch, 'client', frame(2013, Buffer.concat([int(0), Buffer.from([0]), malformed]))),
        'malformed_bson'
    );
    const b = ready();
    const marker = 'wireCodecSyntheticCodeExecuted';
    delete globalThis[marker];
    const input = msg(
        { ping: 1, code: new bson.Code('globalThis.wireCodecSyntheticCodeExecuted = true', { value: CANARY }) },
        6
    );
    const output = b.codec.feed(b.epoch, 'client', input)[0];
    assert.deepEqual(output.bytes, input);
    assert.equal(globalThis[marker], undefined);
    assert(!JSON.stringify(output.metadata).includes(CANARY));
});

test('malformed binary lengths and partial headers stay within strict buffer accounting', () => {
    const a = ready(),
        body = serial({ ping: 1, blob: new bson.Binary(Buffer.alloc(4)) });
    const fieldAt = body.indexOf(Buffer.from('blob\0')) + 5;
    assert(fieldAt > 5);
    body.writeInt32LE(-1, fieldAt);
    rejected(
        () => a.codec.feed(a.epoch, 'client', frame(2013, Buffer.concat([int(0), Buffer.from([0]), body]))),
        'malformed_frame'
    );
    const b = ready();
    b.codec.feed(b.epoch, 'client', Buffer.from([40, 0, 0]));
    assert.equal(b.codec.status().bufferedBytes, 3);
    b.codec.closeEpoch(b.epoch);
    assert.equal(b.codec.status().bufferedBytes, 0);
});
