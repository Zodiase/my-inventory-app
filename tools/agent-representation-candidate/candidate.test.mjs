import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const ts = require('../source-tools/compiler.cjs').loadCompiler();
const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, 'candidate.ts'), 'utf8');
assert.deepEqual(
    [...source.matchAll(/^import .* from '([^']+)';/gmu)].map((m) => m[1]),
    ['node:util']
);
const js = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText;
const api = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'));
const check = api.representationCandidate;
const contexts = ['REQUEST_DATA', 'STORED_ITEM', 'STORED_LEDGER'];
function result(value, context = 'STORED_ITEM') {
    const out = check(value, context);
    assert.equal(out.contract, 'inventory-representation-candidate/v1');
    assert.equal(out.runtimeProof, false);
    assert.equal(out.selectedCandidateOnly, true);
    assert.deepEqual(
        Object.keys(out).sort(),
        [
            'contract',
            'selectedCandidateOnly',
            'runtimeProof',
            'classification',
            'reason',
            'codecOptionDependent',
            'requiredCodecReview',
        ].sort()
    );
    return out;
}
function supported(value, context = 'STORED_ITEM') {
    const out = result(value, context);
    assert.equal(out.classification, 'CANDIDATE');
    assert.equal(out.codecOptionDependent, false);
    assert.equal(out.requiredCodecReview, 'none_for_selected_shape');
    return out;
}
function unsupported(value, context = 'STORED_ITEM', reason) {
    const out = result(value, context);
    assert.equal(out.classification, 'UNSUPPORTED');
    if (reason) assert.equal(out.reason, reason);
    assert.equal(out.codecOptionDependent, false);
    return out;
}
for (const context of contexts)
    test('finite plain values are selected candidates only ' + context, () => {
        for (const x of [
            null,
            true,
            false,
            '',
            7,
            1.25,
            -50,
            Number.MAX_VALUE,
            [],
            {},
            new Date('2026-12-01T00:00:00Z'),
        ])
            supported(x, context);
    });
test('opaque normal business data/Date/serial/MAC remain byte-value unchanged', () => {
    const date = new Date('2026-12-01T00:00:00Z');
    const input = {
        _id: 'fixture',
        properties: {
            serialNumber: '00001234',
            macAddresses: [{ label: ' Ethernet ', address: '00-11-22-33-44-55' }],
            custom: { notes: 'x.$literal.EJSON$notes', value: 7 },
            EJSONNotes: 'ordinary',
            EJSONVersion: 3,
        },
        createdAt: date,
    };
    const before = structuredClone(input);
    Object.freeze(input.properties.custom);
    Object.freeze(input.properties);
    Object.freeze(input);
    supported(input);
    assert.deepEqual(input, before);
    assert.equal(input.createdAt, date);
    assert.equal(input.properties.serialNumber, '00001234');
    assert.equal(input.properties.macAddresses[0].label, ' Ethernet ');
});
test('absence does not fabricate optional values or validate business schema', () => {
    const input = {};
    for (const c of contexts) supported(input, c);
    assert.deepEqual(input, {});
    assert.equal(Object.hasOwn(input, 'before'), false);
    supported(7, 'REQUEST_DATA');
});
for (const key of ['itemId', 'tagId', 'before', 'after', 'afterTag', 'journalSequence'])
    test('legacy completed optional undefined has mandatory conditional flag ' + key, () => {
        const input = { status: 'completed', [key]: undefined };
        const out = result(input, 'STORED_LEDGER');
        assert.equal(out.classification, 'CANDIDATE_WITH_CONDITIONS');
        assert.equal(out.codecOptionDependent, true);
        assert.equal(out.requiredCodecReview, 'ledger_undefined_omission_and_version');
        assert.equal(out.reason, 'ledger_undefined_requires_codec_review');
        assert.equal(Object.hasOwn(input, key), true);
        assert.equal(input[key], undefined);
    });
for (const c of ['REQUEST_DATA', 'STORED_ITEM'])
    test('explicit undefined unsupported in ' + c, () => {
        unsupported(undefined, c, 'unsupported_undefined');
        unsupported({ note: undefined }, c, 'unsupported_undefined');
        unsupported({ status: 'completed', before: undefined }, c, 'unsupported_undefined');
    });
test('ledger undefined root/nested/array/unknown slots not exempt', () => {
    for (const x of [
        undefined,
        { status: 'completed', request: { note: undefined } },
        { status: 'completed', custom: { value: undefined } },
        { status: 'completed', before: [undefined] },
        { status: 'completed', unknown: undefined },
        [undefined],
    ])
        unsupported(x, 'STORED_LEDGER', 'unsupported_undefined');
});
test('pending/new/unknown states or marker presence receive no exception', () => {
    for (const status of ['pending', 'no_write_rejected', 'future'])
        unsupported({ status, before: undefined }, 'STORED_LEDGER', 'unsupported_undefined');
    for (const [key, value] of [
        ['protocol', 'agent-event-no-write/v1'],
        ['protocol', 'future'],
        ['protocol', undefined],
        ['noWrite', {}],
        ['terminalHash', 'x'],
        ['releaseObservations', []],
        ['rejectedAt', new Date()],
    ])
        unsupported({ status: 'completed', [key]: value, before: undefined }, 'STORED_LEDGER');
});
test('legacy recognition is not completed schema or semantic eligibility', () => {
    const out = result({ status: 'completed', before: undefined }, 'STORED_LEDGER');
    assert.equal(out.classification, 'CANDIDATE_WITH_CONDITIONS');
    assert.equal(out.runtimeProof, false);
});
test('missing new sequence is never fabricated or qualified by undefined flag', () => {
    const input = { status: 'no_write_rejected', protocol: 'agent-event-no-write/v1' };
    const out = result(input, 'STORED_LEDGER');
    assert.equal(out.classification, 'CANDIDATE');
    assert.equal(out.codecOptionDependent, false);
    assert.equal(Object.hasOwn(input, 'journalSequence'), false);
    const explicit = { ...input, journalSequence: undefined };
    unsupported(
        explicit,
        'STORED_LEDGER',
        'unsupported_undefined'
    ); /* classification is shape-only, separate semantic gate required */
});
for (const key of ['$date', '$anything', 'EJSON$type', 'EJSON$value', 'a.b', 'nul\0key'])
    test('reserved exact namespace/key unsupported without echo ' + JSON.stringify(key), () => {
        unsupported({ [key]: 'SECRET-CANARY' }, 'STORED_ITEM', 'unsupported_reserved_key');
        unsupported({ nested: [{ [key]: 1 }] }, 'REQUEST_DATA', 'unsupported_reserved_key');
    });
test('ordinary EJSON names/casing/business keys/string values are preserved', () => {
    supported({
        EJSONNotes: 'note',
        EJSONVersion: 1,
        ejson$type: 'ordinary-lowercase',
        custom: { ordinary: 'a.b\0$EJSON$value' },
        constructor: 'business-data',
        toJSON: 'business-string',
    });
});
test('finite policy excludes negative zero/nonfinite values without coercion', () => {
    supported(0);
    for (const x of [-0, NaN, Infinity, -Infinity]) unsupported(x, 'STORED_ITEM', 'unsupported_number');
    assert.equal(Object.is(-0, -0), true);
    unsupported(1n, 'STORED_ITEM', 'unsupported_scalar');
});
test('classes and current codec-risk instance kinds unsupported without method calls', () => {
    let calls = 0;
    class ObjectID {
        constructor() {
            this.id = 'hex';
        }
    }
    class Long {
        constructor() {
            this.low = 1;
            this.high = 0;
        }
    }
    class Decimal {
        constructor() {
            this.d = [1];
        }
    }
    class Binary {
        constructor() {
            this.buffer = [0];
        }
    }
    class Custom {
        typeName() {
            calls++;
            return 'custom';
        }
        toJSONValue() {
            calls++;
            return { truthy: 1 };
        }
    }
    for (const v of [
        new ObjectID(),
        new Long(),
        new Decimal(),
        new Binary(),
        new Custom(),
        new Uint8Array([1]),
        Buffer.from([1]),
        new Number(1),
        new String('x'),
        Object.create(null),
        vm.runInNewContext('({plain:1})'),
    ])
        unsupported(v, 'STORED_ITEM', 'unsupported_instance');
    assert.equal(calls, 0);
});
test('foreign constructor copies are not flattened', () => {
    const x = vm.runInNewContext('new (class Foreign {constructor(){this.value=1}})()');
    unsupported(x, 'STORED_ITEM', 'unsupported_instance');
});
test('valid Date epoch read uses no custom method, invalid/custom shapes rejected', () => {
    const date = new Date('2000-01-01T00:00:00Z'),
        before = date.getTime();
    supported(date);
    assert.equal(date.getTime(), before);
    unsupported(new Date(NaN), 'STORED_ITEM', 'unsupported_date_shape');
    let calls = 0;
    const own = new Date();
    Object.defineProperty(own, 'getTime', {
        get() {
            calls++;
            throw Error('CANARY');
        },
    });
    unsupported(own, 'STORED_ITEM', 'unsupported_date_shape');
    class CustomDate extends Date {
        getTime() {
            calls++;
            throw Error('CANARY');
        }
    }
    unsupported(new CustomDate(), 'STORED_ITEM', 'unsupported_date_shape');
    unsupported(vm.runInNewContext('new Date(0)'), 'STORED_ITEM', 'unsupported_date_shape');
    assert.equal(calls, 0);
});
test('accessors/nonenumerable/symbols/functions are rejected with canaries untouched', () => {
    let calls = 0;
    const getter = {};
    Object.defineProperty(getter, 'secret', {
        enumerable: true,
        get() {
            calls++;
            throw Error('SECRET-CANARY');
        },
    });
    const out = unsupported(getter, 'REQUEST_DATA', 'unsupported_descriptor');
    const hidden = {};
    Object.defineProperty(hidden, 'hidden', { value: 'x', enumerable: false });
    unsupported(hidden, 'STORED_ITEM', 'unsupported_descriptor');
    unsupported({ [Symbol('secret')]: 1 }, 'STORED_ITEM', 'unsupported_symbol_key');
    unsupported({ x: Symbol('secret') }, 'STORED_ITEM', 'unsupported_scalar');
    unsupported(
        {
            toJSON() {
                calls++;
                return 'CANARY';
            },
        },
        'STORED_ITEM',
        'unsupported_scalar'
    );
    assert.equal(calls, 0);
    assert.equal(JSON.stringify(out).includes('CANARY'), false);
    assert.equal(JSON.stringify(out).includes('secret'), false);
});
test('proxies are denied before all traps and invalid context before input inspection', () => {
    let traps = 0;
    const p = new Proxy(
        {},
        {
            get() {
                traps++;
                throw Error('CANARY');
            },
            getPrototypeOf() {
                traps++;
                throw Error('CANARY');
            },
            ownKeys() {
                traps++;
                throw Error('CANARY');
            },
        }
    );
    unsupported(p, 'STORED_ITEM', 'unsupported_proxy');
    unsupported(p, 'native-secret', 'unsupported_context');
    const rev = Proxy.revocable({}, {});
    rev.revoke();
    unsupported(rev.proxy, 'STORED_ITEM', 'unsupported_proxy');
    assert.equal(traps, 0);
});
test('dense arrays supported; sparse/extra/subclass/accessor shapes unsupported', () => {
    supported([1, { custom: true }, new Date(0)]);
    unsupported(Array(2), 'STORED_ITEM', 'unsupported_array_shape');
    const extra = [1];
    extra.custom = 'x';
    unsupported(extra, 'STORED_ITEM', 'unsupported_array_shape');
    class SubArray extends Array {}
    unsupported(new SubArray(1), 'STORED_ITEM', 'unsupported_instance');
    let reads = 0;
    const a = [1];
    Object.defineProperty(a, '0', {
        enumerable: true,
        get() {
            reads++;
            return 1;
        },
    });
    unsupported(a, 'STORED_ITEM', 'unsupported_descriptor');
    assert.equal(reads, 0);
});
test('cycles fail and bounded traversal emits closed diagnostics', () => {
    const cycle = {};
    cycle.self = cycle;
    unsupported(cycle, 'STORED_ITEM', 'unsupported_cycle');
    const deep = {};
    let node = deep;
    for (let i = 0; i < 40; i++) {
        node.next = {};
        node = node.next;
    }
    unsupported(deep, 'STORED_ITEM', 'traversal_limit');
    const wide = {};
    for (let i = 0; i < 4097; i++) wide['key' + i] = i;
    unsupported(wide, 'STORED_ITEM', 'traversal_limit');
});
test('repeated acyclic aliases are unchanged value data, no native alias proof', () => {
    const shared = { custom: 1 },
        input = { a: shared, b: shared };
    supported(input);
    assert.equal(input.a, input.b);
});
test('only preflight export, no codec/hash/native serialization or operation factory', () => {
    assert.deepEqual(Object.keys(api), ['representationCandidate']);
    assert.equal(/\b(?:JSON|serialize|structuredClone|createHash|MongoClient|fetch)\s*\./u.test(source), false);
});

test('exact BSON marker is unsupported even null/undefined, ordinary prefix names allowed', () => {
    for (const v of ['Long', null, undefined]) unsupported({ _bsontype: v }, 'STORED_ITEM', 'unsupported_reserved_key');
    unsupported({ nested: [{ _bsontype: 'ObjectId' }] }, 'REQUEST_DATA', 'unsupported_reserved_key');
    supported({ _bsontypeNotes: 'ordinary', _bsontypeVersion: 1 });
});

test('well-formed supplementary pairs and Unicode keys/values are unchanged', () => {
    const key = '😀文',
        value = '🌈🚀😀';
    const input = { [key]: value };
    supported(input);
    assert.equal(Object.keys(input)[0], key);
    assert.equal(input[key], value);
});
test('lone/high-high-low/nonpaired surrogate keys and values unsupported', () => {
    for (const text of ['\ud800', '\udc00', '\ud800x', '\ud800\ud800\udc00', 'x\udfffy']) {
        unsupported(text, 'STORED_ITEM', 'unsupported_text');
        unsupported({ [text]: 'value' }, 'STORED_ITEM', 'unsupported_text');
    }
});
test('composed and decomposed Unicode remain distinct unchanged data', () => {
    const nfc = 'é',
        nfd = 'e\u0301';
    const value = nfd;
    const input = { nfc, nfd: value };
    supported(input);
    assert.equal(input.nfc, nfc);
    assert.equal(input.nfd, value);
    assert.notEqual(input.nfc, input.nfd);
});
test('literal replacement and control character string values are not repaired or blacklisted', () => {
    const value = '�\u0000.$EJSON$';
    const actual = value;
    supported({ ordinary: actual });
    assert.equal(actual.charCodeAt(0), 0xfffd);
});
