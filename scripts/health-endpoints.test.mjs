import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createHealthEndpoints } from '../meteor-app/imports/server/health/health-endpoints.mjs';

/** @typedef {Parameters<typeof createHealthEndpoints>[0]} Options */
/** @typedef {Parameters<ReturnType<typeof createHealthEndpoints>['handle']>[1]} Response */
/** @typedef {Parameters<ReturnType<Options['rawItems']>['findOne']>[1]} ReadOptions */

function controlledRead() {
    /** @type {(value: unknown) => void} */
    let resolve = () => assert.fail('read not initialized');
    /** @type {(reason: Error) => void} */
    let reject = () => assert.fail('read not initialized');
    /** @type {Promise<unknown>} */
    const promise = new Promise((accept, fail) => {
        resolve = accept;
        reject = fail;
    });
    return { promise, resolve, reject };
}

async function flush() {
    // The adapter starts and settles through promise jobs. Keep the injected clock unchanged.
    for (let turn = 0; turn < 8; turn++) await Promise.resolve();
}

function response() {
    /** @type {Set<() => void>} */
    const listeners = new Set();
    /** @type {{ status: number, headers: Record<string, string> }[]} */
    const heads = [];
    /** @type {(string | undefined)[]} */
    const bodies = [];
    /** @type {Response} */
    const res = {
        destroyed: false,
        writableEnded: false,
        once(event, listener) {
            assert.equal(event, 'close');
            listeners.add(listener);
        },
        removeListener(event, listener) {
            assert.equal(event, 'close');
            listeners.delete(listener);
        },
        writeHead(status, headers) {
            assert.equal(this.destroyed, false);
            assert.equal(this.writableEnded, false);
            heads.push({ status, headers });
        },
        end(body) {
            assert.equal(this.destroyed, false);
            assert.equal(this.writableEnded, false);
            this.writableEnded = true;
            bodies.push(body);
        },
    };
    return {
        res,
        heads,
        bodies,
        listeners,
        close() {
            res.destroyed = true;
            for (const listener of listeners) {
                listeners.delete(listener);
                listener();
            }
        },
    };
}

/** @param {Partial<Options>} [overrides] */
function harness(overrides = {}) {
    let time = 0;
    let listening = true;
    let rawCalls = 0;
    /** @type {{ at: number, fire: () => void, cleared: boolean }[]} */
    const timers = [];
    /** @type {{ filter: object, options: ReadOptions, pending: ReturnType<typeof controlledRead> }[]} */
    const reads = [];
    /** @type {ReturnType<Options['rawItems']>} */
    const raw = {
        findOne(filter, options) {
            assert.strictEqual(this, raw);
            const pending = controlledRead();
            reads.push({ filter, options, pending });
            return pending.promise;
        },
    };
    const endpoints = createHealthEndpoints({
        now: () => time,
        isListening: () => listening,
        schedule(at, fire) {
            const entry = { at, fire, cleared: false };
            timers.push(entry);
            return () => {
                entry.cleared = true;
            };
        },
        rawItems() {
            rawCalls++;
            return raw;
        },
        budget: 1000,
        waiterLimit: 8,
        minStartSpacingMs: 1000,
        ...overrides,
    });

    /** @param {string} [url] @param {string} [method] @param {ReturnType<typeof response>} [out] */
    function request(url = '/readyz', method = 'GET', out = response()) {
        let targetReads = 0;
        let continued = 0;
        const req = Object.freeze({
            get url() {
                targetReads++;
                return url;
            },
            method,
        });
        endpoints.handle(req, out.res, () => continued++);
        assert.equal(targetReads, 1);
        return { ...out, continued };
    }

    return {
        endpoints,
        reads,
        request,
        timers,
        raw,
        get rawCalls() {
            return rawCalls;
        },
        ready() {
            endpoints.markInitialized();
            endpoints.markListening();
        },
        /** @param {number} value */
        setTime(value) {
            assert.ok(value >= time);
            time = value;
        },
        /** @param {boolean} value */
        setListening(value) {
            listening = value;
        },
    };
}

/** @param {ReturnType<typeof response>} actual @param {number} status */
function expectStatus(actual, status) {
    assert.deepEqual(
        actual.heads.map((item) => item.status),
        [status]
    );
    assert.equal(actual.bodies.length, 1);
    assert.equal(actual.listeners.size, 0);
}

/** @param {ReturnType<typeof response>} actual @param {number} status @param {string} fullBody @param {string} method */
function expectWire(actual, status, fullBody, method) {
    expectStatus(actual, status);
    assert.deepEqual(actual.heads[0].headers, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Length': String(fullBody.length),
        ...(status === 405 ? { Allow: 'GET, HEAD' } : {}),
    });
    assert.deepEqual(actual.bodies, [method === 'HEAD' ? '' : fullBody]);
}

test('health boundary: all 20 raw target rows preserve exact wire or leave routing untouched', () => {
    /** @type {[string, string, number, string][]} */
    const rows = [
        ['/readyz', 'GET', 503, 'unavailable\n'],
        ['/livez', 'HEAD', 200, 'ok\n'],
        ['/readyz', 'POST', 405, 'method not allowed\n'],
        ['/readyz?x=1', 'POST', 404, 'not found\n'],
        ['/readyz/', 'HEAD', 404, 'not found\n'],
        ['/readyz.json', 'GET', 404, 'not found\n'],
        ['/%72eadyz', 'GET', 404, 'not found\n'],
        ['/readyz%2fchild', 'GET', 404, 'not found\n'],
        ['/x/../readyz', 'GET', 404, 'not found\n'],
        ['//readyz', 'GET', 404, 'not found\n'],
        ['http://example.invalid/readyz', 'GET', 404, 'not found\n'],
        ['/readyz%ZZ', 'GET', 404, 'not found\n'],
        ['/%72eadyz%ZZ', 'GET', 404, 'not found\n'],
        ['/%2572eadyz', 'GET', 0, ''],
        ['/READYZ', 'GET', 0, ''],
        ['/readyz-other', 'GET', 0, ''],
        ['/other%ZZ', 'GET', 0, ''],
        ['http://example.invalid/items', 'GET', 0, ''],
        ['/%72eadyz%ZZ/../other', 'GET', 404, 'not found\n'],
        ['/%72eadyz/../other', 'GET', 404, 'not found\n'],
    ];
    const h = harness();
    for (const [raw, method, status, body] of rows) {
        const actual = h.request(raw, method);
        assert.equal(actual.continued, status === 0 ? 1 : 0, raw);
        if (status === 0) {
            assert.equal(actual.heads.length, 0, raw);
            assert.equal(actual.bodies.length, 0, raw);
            assert.equal(actual.listeners.size, 0, raw);
        } else {
            expectWire(actual, status, body, method);
        }
    }
    assert.equal(h.rawCalls, 0);
    assert.equal(h.timers.length, 0);
});

test('health boundary: liveness reads no clock, scheduler, listener state or collection', () => {
    const h = harness({
        now: () => assert.fail('clock touched'),
        schedule: () => assert.fail('scheduler touched'),
        isListening: () => assert.fail('listener touched'),
        rawItems: () => assert.fail('collection touched'),
    });
    expectWire(h.request('/livez'), 200, 'ok\n', 'GET');
    expectWire(h.request('/livez', 'HEAD'), 200, 'ok\n', 'HEAD');
});

test('health boundary: startup and actual listener state gate admission without replacing liveness', async () => {
    const h = harness();
    h.endpoints.markListening();
    expectWire(h.request(), 503, 'unavailable\n', 'GET');
    h.endpoints.markClosed();
    h.endpoints.markInitialized();
    expectWire(h.request(), 503, 'unavailable\n', 'GET');
    h.endpoints.markListening();
    h.setListening(false);
    expectWire(h.request(), 503, 'unavailable\n', 'GET');
    expectWire(h.request('/livez'), 200, 'ok\n', 'GET');
    await flush();
    assert.equal(h.rawCalls, 0);
    h.setListening(true);
    const admitted = h.request('/readyz', 'HEAD');
    await flush();
    h.reads[0].pending.resolve(null);
    await flush();
    expectWire(admitted, 200, 'ok\n', 'HEAD');
    h.endpoints.markClosed();
    h.setTime(1000);
    expectWire(h.request(), 503, 'unavailable\n', 'GET');
    assert.equal(h.rawCalls, 1);
});

test('health boundary: keeps the raw receiver, fixed projection and positive floored timeout', async () => {
    const h = harness();
    h.ready();
    const first = h.request();
    h.setTime(2.25);
    await flush();
    assert.equal(h.rawCalls, 1);
    const { options, pending } = h.reads[0];
    assert.deepEqual(h.reads[0].filter, {});
    assert.deepEqual(options, {
        projection: { _id: 1 },
        readPreference: 'primary',
        timeoutMS: 997,
        signal: options.signal,
    });
    assert.ok(options.signal instanceof globalThis.AbortSignal);
    assert.equal(options.signal.aborted, false);
    pending.resolve({ _id: 'synthetic-document-canary', detail: 'synthetic-detail-canary' });
    await flush();
    expectWire(first, 200, 'ok\n', 'GET');
});

test('health boundary: exhausted or sub-millisecond read budget makes no findOne call', async () => {
    for (const remaining of [0, -1, 0.5, NaN, Infinity, -Infinity]) {
        let time = 0;
        let calls = 0;
        const h = harness({
            now: () => time,
            rawItems() {
                time = 1000 - remaining;
                return {
                    async findOne() {
                        calls++;
                        return null;
                    },
                };
            },
        });
        h.ready();
        const a = h.request();
        await flush();
        expectWire(a, 503, 'unavailable\n', 'GET');
        assert.equal(calls, 0);
    }
});

test('health boundary: sync raw access failure and async rejection emit only fixed 503', async () => {
    for (const lookupFails of [false, true]) {
        const h = harness({
            rawItems() {
                if (lookupFails) throw new Error('synthetic-connection-secret-canary');
                return {
                    async findOne() {
                        throw new Error('synthetic-read-secret-canary');
                    },
                };
            },
        });
        h.ready();
        const actual = h.request();
        await flush();
        expectWire(actual, 503, 'unavailable\n', 'GET');
    }
});

test('health boundary: deadline aborts the active operation and holds it until actual settlement', async () => {
    const h = harness();
    h.ready();
    const a = h.request();
    await flush();
    const old = h.reads[0];
    h.setTime(1000);
    h.timers[0].fire();
    expectWire(a, 503, 'unavailable\n', 'GET');
    assert.equal(old.options.signal.aborted, true);
    h.setTime(1500);
    const draining = h.request();
    expectWire(draining, 503, 'unavailable\n', 'GET');
    assert.equal(h.rawCalls, 1);
    old.pending.reject(new Error('synthetic late adapter rejection'));
    await flush();
    const fresh = h.request();
    await flush();
    assert.equal(h.reads.length, 2);
    assert.equal(h.reads[1].options.signal.aborted, false);
    h.reads[1].pending.resolve(null);
    await flush();
    expectWire(fresh, 200, 'ok\n', 'GET');
    expectWire(a, 503, 'unavailable\n', 'GET');
    expectWire(draining, 503, 'unavailable\n', 'GET');
});

test('health boundary: disconnects detach and only the last waiter requests cancellation', async () => {
    const h = harness();
    h.ready();
    const a = h.request();
    const b = h.request();
    await flush();
    const signal = h.reads[0].options.signal;
    let aborts = 0;
    signal.addEventListener('abort', () => aborts++);
    a.close();
    assert.equal(signal.aborted, false);
    assert.equal(a.listeners.size, 0);
    b.close();
    b.close();
    assert.equal(aborts, 1);
    h.setTime(1000);
    expectWire(h.request(), 503, 'unavailable\n', 'GET');
    assert.equal(h.rawCalls, 1);
    h.reads[0].pending.resolve(null);
    await flush();
    assert.deepEqual([a.bodies, b.bodies], [[], []]);
    assert.equal(b.listeners.size, 0);
});

test('health boundary: synchronous close and reentrant rejection do not write or launch extra work', async () => {
    const h = harness();
    h.ready();
    const early = response();
    early.res.once = (_event, listener) => {
        early.res.destroyed = true;
        listener();
    };
    h.request('/readyz', 'GET', early);
    await flush();
    assert.equal(h.timers.length, 0);
    assert.equal(early.bodies.length, 0);

    const ended = response();
    ended.res.writableEnded = true;
    h.request('/readyz', 'GET', ended);
    assert.equal(ended.listeners.size, 0);
    assert.equal(ended.heads.length, 0);

    const duringRaw = response();
    /** @type {number} */
    let rawReads = 0;
    const closing = harness({
        rawItems() {
            duringRaw.close();
            return {
                async findOne() {
                    rawReads++;
                    return null;
                },
            };
        },
    });
    closing.ready();
    closing.request('/readyz', 'GET', duringRaw);
    await flush();
    assert.equal(rawReads, 0);
    assert.equal(duringRaw.bodies.length, 0);

    const rejected = harness();
    const outer = response();
    const original = outer.res.writeHead.bind(outer.res);
    outer.res.writeHead = (code, headers) => {
        expectWire(rejected.request(), 503, 'unavailable\n', 'GET');
        original(code, headers);
    };
    expectWire(rejected.request('/readyz', 'GET', outer), 503, 'unavailable\n', 'GET');
    assert.equal(rejected.timers.length, 0);

    const inSchedule = response();
    const scheduled = harness({
        schedule() {
            inSchedule.close();
            return () => {};
        },
    });
    scheduled.ready();
    scheduled.request('/readyz', 'GET', inSchedule);
    await flush();
    assert.equal(scheduled.rawCalls, 0);
    assert.equal(inSchedule.bodies.length, 0);
});

test('health boundary: capacity, spacing and stale callbacks stay bound to the right generation', async () => {
    const h = harness();
    h.ready();
    const first = h.request();
    await flush();
    h.setTime(500);
    const rest = Array.from({ length: 7 }, () => h.request());
    const overflow = h.request();
    expectWire(overflow, 503, 'unavailable\n', 'GET');
    assert.equal(h.timers.length, 1);
    assert.equal(h.timers[0].at, 1000);
    h.reads[0].pending.resolve(null);
    await flush();
    for (const waiter of [first, ...rest]) expectWire(waiter, 200, 'ok\n', 'GET');
    h.setTime(999);
    expectWire(h.request(), 503, 'unavailable\n', 'GET');
    h.setTime(1000);
    const successor = h.request();
    await flush();
    const nextSignal = h.reads[1].options.signal;
    assert.notStrictEqual(nextSignal, h.reads[0].options.signal);
    first.close();
    h.timers[0].fire();
    assert.equal(nextSignal.aborted, false);
    assert.equal(successor.bodies.length, 0);
    h.reads[1].pending.resolve(null);
    await flush();
    expectWire(successor, 200, 'ok\n', 'GET');
});
