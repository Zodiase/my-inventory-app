import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Readable } from 'node:stream';
import { boundedLines, MAX_REQUEST_BYTES } from './inventory-agent-jsonl.mjs';
import { fixture } from './support/agent-cli-fixture.mjs';
const frames = (result) => result.stdout.trim().split('\n').filter(Boolean).map(JSON.parse);
const source = { system: 'synthetic', reference: 'batch-test' };
const create = {
    op: 'create',
    requestId: 'stable-create',
    source,
    item: { name: 'Device', isContainer: false, properties: { model: 'Harbor ZX-04', serialNumber: '00001234' } },
};
const using = async (fn) => {
    const f = fixture();
    try {
        await fn(f);
    } finally {
        f.close();
    }
};

test('single request behavior stays compatible; JSON arrays still reject before Docker', () =>
    using((f) => {
        const r = f.invoke(JSON.stringify({ op: 'search', query: 'Harbor' }));
        assert.equal(r.status, 0);
        assert.equal(JSON.parse(r.stdout).result.echo.query, 'Harbor');
        const bad = f.invoke('[]');
        assert.equal(bad.status, 65);
        assert.equal(bad.stdout, '');
        const denied = f.invoke(JSON.stringify(create));
        assert.equal(denied.status, 64);
        assert.equal(f.events().filter((e) => e.kind === 'compose').length, 1);
    }));
test('one resolution and one actual bridge handle ordered reads and every supported operation', () =>
    using((f) => {
        const ops = [
            'get',
            'lookup',
            'search',
            'history',
            'status',
            'children',
            'hierarchy',
            'getTag',
            'tags',
            'taggedItems',
            'create',
            'update',
            'move',
            'lock',
            'unlock',
            'bindIdentity',
            'createTag',
        ];
        const requests = ops.map((op, i) => ({
            op,
            requestId: `id-${i}`,
            itemId: 'a',
            expectedVersion: 'version-unchanged',
            source,
        }));
        const r = f.invoke(requests.map(JSON.stringify).join('\n') + '\n', ['--jsonl', '--allow-mutation']);
        assert.equal(r.status, 0, r.stderr);
        const out = frames(r);
        assert.equal(out.length, requests.length);
        for (let i = 0; i < out.length; i++) {
            assert.equal(out[i].line, i + 1);
            assert.equal(out[i].op, requests[i].op);
            assert.equal(out[i].requestId, requests[i].requestId);
            assert.deepEqual(out[i].response.result.echo, requests[i]);
            assert.equal(out[i].attempted, true);
        }
        assert.equal(f.events().filter((e) => e.kind === 'compose').length, 1);
        assert.equal(f.events().filter((e) => e.kind === 'exec').length, 1);
        assert.deepEqual(
            f
                .events()
                .filter((e) => e.kind === 'request')
                .map((e) => e.body),
            requests
        );
    }));
test('individually audited mutations retain IDs, property text, replay and conflicts across process restart', () =>
    using((f) => {
        const input = [
            create,
            create,
            { ...create, item: { ...create.item, name: 'Changed' } },
            { op: 'get', itemId: 'after-error' },
        ];
        const r = f.invoke(input.map(JSON.stringify).join('\n'), ['--jsonl', '--allow-mutation']);
        assert.equal(r.status, 1);
        const out = frames(r);
        assert.equal(out[0].response.replayed, false);
        assert.equal(out[1].response.replayed, true);
        assert.equal(out[2].response.error.code, 'conflict');
        assert.equal(out[3].response.ok, true);
        assert.deepEqual(out[0].response.result.echo, create);
        const replay = f.invoke(JSON.stringify(create), ['--jsonl', '--allow-mutation']);
        assert.equal(frames(replay)[0].response.replayed, true);
    }));
test('malformed, empty, UTF-8, oversize and array lines preserve physical framing and following responses', () =>
    using((f) => {
        const valid = JSON.stringify({ op: 'get', itemId: 'ok' });
        const input = Buffer.concat([
            Buffer.from(valid + '\n{bad}\n\n'),
            Buffer.from([255, 10]),
            Buffer.from('x'.repeat(MAX_REQUEST_BYTES + 1) + '\n[]\n' + valid + '\r\n'),
        ]);
        const r = f.invoke(input, ['--jsonl']);
        assert.equal(r.status, 1);
        const out = frames(r);
        assert.deepEqual(
            out.map((x) => x.line),
            [1, 2, 3, 4, 5, 6, 7]
        );
        for (const i of [1, 2, 3, 4, 5]) {
            assert.equal(out[i].attempted, false);
            assert.equal(out[i].error.code, 'client_invalid_input');
        }
        assert.equal(out[6].response.ok, true);
        assert.equal(f.events().filter((e) => e.kind === 'request').length, 2);
    }));
test('known API errors continue, guarded writes never send, and final no-newline input works', () =>
    using((f) => {
        const r = f.invoke(
            [create, { op: 'get', itemId: 'known-failure' }, { op: 'get', itemId: 'last' }]
                .map(JSON.stringify)
                .join('\n'),
            ['--jsonl']
        );
        const out = frames(r);
        assert.equal(r.status, 1);
        assert.equal(out[0].error.code, 'mutation_not_allowed');
        assert.equal(out[0].attempted, false);
        assert.equal(out[1].status, 400);
        assert.equal(out[2].response.result.echo.itemId, 'last');
        assert.equal(f.events().filter((e) => e.kind === 'request').length, 2);
    }));
test('transport uncertainty stops without retry, without consuming another request identity', () =>
    using((f) => {
        const r = f.invoke(
            [
                { op: 'get', itemId: 'first' },
                { op: 'get', itemId: 'throw-network' },
                { op: 'get', itemId: 'never' },
            ]
                .map(JSON.stringify)
                .join('\n'),
            ['--jsonl']
        );
        const out = frames(r);
        assert.equal(r.status, 75);
        assert.equal(out.length, 2);
        assert.equal(out[1].error.code, 'transport_uncertain');
        assert.equal(f.events().filter((e) => e.kind === 'request').length, 2);
        assert(!r.stdout.includes('SECRET_CANARY'));
        assert(!r.stderr.includes('SECRET_CANARY'));
    }));
test('startup failures and mismatched response correlation fail safely with secret-safe diagnostics', () =>
    using((f) => {
        for (const mode of ['bad-id', 'exec-fail', 'missing-token']) {
            const r = f.invoke('{"op":"get","itemId":"x"}\n', ['--jsonl'], { FAKE_STARTUP: mode });
            assert.equal(r.status, 69);
            assert.equal(r.stdout, '');
            assert(!r.stderr.includes('SECRET_CANARY'));
        }
        const r = f.invoke('{"op":"get","itemId":"x"}\n', ['--jsonl'], { FAKE_STARTUP: 'wrong-line' });
        assert.equal(r.status, 75);
        assert.equal(frames(r)[0].error.code, 'transport_uncertain');
    }));
test('chunk boundaries, CRLF and large replies remain single complete records', async () => {
    const input = Readable.from([Buffer.from('{"op":'), Buffer.from('"get"}\r'), Buffer.from('\nnext')]);
    const lines = [];
    for await (const line of boundedLines(input, MAX_REQUEST_BYTES)) lines.push(line);
    assert.deepEqual(
        lines.map((x) => x.text),
        ['{"op":"get"}\r', 'next']
    );
    await using((f) => {
        const r = f.invoke('{"op":"get","itemId":"large"}\n', ['--jsonl']);
        assert.equal(r.status, 0);
        assert.equal(frames(r)[0].response.padding.length, 200000);
    });
});

test('auth and indeterminate responses stop with their intact final receipt', () =>
    using((f) => {
        for (const itemId of ['auth-failure', 'indeterminate']) {
            const before = f.events().filter((e) => e.kind === 'request').length;
            const r = f.invoke(
                [
                    { op: 'get', itemId },
                    { op: 'get', itemId: 'never' },
                ]
                    .map(JSON.stringify)
                    .join('\n'),
                ['--jsonl']
            );
            assert.equal(r.status, 75);
            assert.equal(frames(r).length, 1);
            assert.equal(frames(r)[0].response.ok, false);
            assert.equal(f.events().filter((e) => e.kind === 'request').length - before, 1);
        }
    }));
test('actual bridge fetch deadline stops a stalled request without retry or following request', () =>
    using((f) => {
        const r = f.invoke(
            [
                { op: 'get', itemId: 'timeout' },
                { op: 'get', itemId: 'never' },
            ]
                .map(JSON.stringify)
                .join('\n'),
            ['--jsonl']
        );
        assert.equal(r.status, 75);
        assert.equal(frames(r).length, 1);
        assert.equal(frames(r)[0].error.code, 'transport_uncertain');
        assert.equal(f.events().filter((e) => e.kind === 'request').length, 1);
        assert(!r.stderr.includes('SECRET_CANARY'));
    }));

test('property clears and shell characters remain request data, not transport controls', () =>
    using((f) => {
        const request = {
            op: 'update',
            requestId: 'stable-clear',
            source,
            itemId: 'a; echo SECRET_CANARY',
            expectedVersion: 'keep-this-version',
            changes: {
                properties: {
                    make: null,
                    model: 'Harbor ZX-04',
                    serialNumber: '00001234',
                    macAddresses: [
                        { label: 'Ethernet', address: 'aa-bb-cc-dd-ee-ff' },
                        { label: 'Wi-Fi', address: '1122.3344.5566' },
                    ],
                    macAddresses: [],
                },
            },
        };
        const r = f.invoke(JSON.stringify(request), ['--jsonl', '--allow-mutation']);
        assert.equal(r.status, 0);
        assert.deepEqual(frames(r)[0].response.result.echo, request);
        assert.equal(f.events().filter((e) => e.kind === 'request').length, 1);
    }));

test('a persisted mutation followed by HTTP500 stops intact and can replay with the original ID', () =>
    using((f) => {
        const mutation = { ...create, requestId: 'after-complete-500' };
        const r = f.invoke([mutation, { op: 'get', itemId: 'must-not-run' }].map(JSON.stringify).join('\n'), [
            '--jsonl',
            '--allow-mutation',
        ]);
        assert.equal(r.status, 75);
        const out = frames(r);
        assert.equal(out.length, 1);
        assert.equal(out[0].requestId, mutation.requestId);
        assert.equal(out[0].status, 500);
        assert.deepEqual(out[0].response, {
            ok: false,
            error: { code: 'internal_error', message: 'Inspect server outcome' },
        });
        assert.equal(f.events().filter((e) => e.kind === 'request').length, 1);
        const replay = f.invoke(JSON.stringify(mutation), ['--jsonl', '--allow-mutation']);
        assert.equal(replay.status, 0);
        assert.equal(frames(replay)[0].response.replayed, true);
    }));
test('unknown errors and malformed or inconsistent response/status pairs stop later requests', () =>
    using((f) => {
        for (const itemId of [
            'unknown-error',
            'missing-result',
            'inconsistent-success',
            'inconsistent-error',
            'malformed-error',
            'unexpected-status',
        ]) {
            const before = f.events().filter((e) => e.kind === 'request').length;
            const r = f.invoke(
                [
                    { op: 'get', itemId },
                    { op: 'get', itemId: 'must-not-run' },
                ]
                    .map(JSON.stringify)
                    .join('\n'),
                ['--jsonl']
            );
            assert.equal(r.status, 75, itemId);
            assert.equal(frames(r).length, 1, itemId);
            assert.equal(frames(r)[0].error.code, 'response_uncertain', itemId);
            assert.equal(f.events().filter((e) => e.kind === 'request').length - before, 1, itemId);
        }
    }));
