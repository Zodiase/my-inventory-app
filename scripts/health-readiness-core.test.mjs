import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
    classifyHealthTarget,
    createReadinessCoordinator,
    healthResponse,
    imageProbeContract,
} from '../meteor-app/imports/server/health/readiness-core.mjs';

// Ordered copy of the approved 20-row oracle, with classifier outcomes rather than HTTP I/O.
const rawTargets = [
    ['/readyz', 'GET', 'readiness'],
    ['/livez', 'HEAD', 'liveness'],
    ['/readyz', 'POST', 'method-not-allowed'],
    ['/readyz?x=1', 'POST', 'not-found'],
    ['/readyz/', 'HEAD', 'not-found'],
    ['/readyz.json', 'GET', 'not-found'],
    ['/%72eadyz', 'GET', 'not-found'],
    ['/readyz%2fchild', 'GET', 'not-found'],
    ['/x/../readyz', 'GET', 'not-found'],
    ['//readyz', 'GET', 'not-found'],
    ['http://example.invalid/readyz', 'GET', 'not-found'],
    ['/readyz%ZZ', 'GET', 'not-found'],
    ['/%72eadyz%ZZ', 'GET', 'not-found'],
    ['/%2572eadyz', 'GET', 'next'],
    ['/READYZ', 'GET', 'next'],
    ['/readyz-other', 'GET', 'next'],
    ['/other%ZZ', 'GET', 'next'],
    ['http://example.invalid/items', 'GET', 'next'],
    ['/%72eadyz%ZZ/../other', 'GET', 'not-found'],
    ['/%72eadyz/../other', 'GET', 'not-found'],
];

test('classify the 20 received targets in the accepted oracle', async (t) => {
    for (const [index, [raw, method, expected]] of rawTargets.entries()) {
        await t.test(`row ${index + 1}: ${method} ${raw}`, () => {
            assert.equal(classifyHealthTarget(raw, method), expected);
        });
    }
});

test('follow exact method and alias precedence and return fixed wire-shape data', () => {
    assert.equal(classifyHealthTarget('/livez', 'GET'), 'liveness');
    assert.equal(classifyHealthTarget('/readyz', 'HEAD'), 'readiness');
    assert.equal(classifyHealthTarget('/livez', 'get'), 'method-not-allowed');
    assert.equal(classifyHealthTarget('HTTPS://example.invalid/livez#ignored', 'POST'), 'not-found');
    assert.equal(classifyHealthTarget('/livez%23a', 'PUT'), 'not-found');
    assert.equal(classifyHealthTarget('/livez%3Fa', 'GET'), 'not-found');
    assert.equal(classifyHealthTarget('/liv%C3%A9z', 'GET'), 'next');
    assert.equal(classifyHealthTarget('https:///readyz', 'GET'), 'next');
    assert.equal(classifyHealthTarget('*', 'OPTIONS'), 'next');

    /** @type {[200 | 503 | 404 | 405, string, string][]} */
    const wire = [
        [200, 'ok\n', '3'],
        [503, 'unavailable\n', '12'],
        [404, 'not found\n', '10'],
        [405, 'method not allowed\n', '19'],
    ];
    for (const [status, body, length] of wire) {
        const headers = {
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'no-store',
            'Content-Length': length,
            ...(status === 405 ? { Allow: 'GET, HEAD' } : {}),
        };
        assert.deepEqual(healthResponse(status, 'GET'), { status, headers, body });
        assert.deepEqual(healthResponse(status, 'HEAD'), { status, headers, body: '' });
    }
    assert.deepEqual(imageProbeContract, {
        method: 'GET',
        target: '/readyz',
        status: 200,
        contentType: 'text/plain; charset=utf-8',
        contentLength: '3',
        body: 'ok\n',
    });
});

/** @typedef {Parameters<typeof createReadinessCoordinator>[0]} Options */
/** @typedef {Parameters<Options['adapters'][0]['start']>[0]} Operation */

function controlledResult() {
    /** @type {(result: boolean) => void} */
    let resolve = () => assert.fail('result not initialized');
    /** @type {() => void} */
    let reject = () => assert.fail('result not initialized');
    /** @type {Promise<boolean>} */
    const promise = new Promise((accept, fail) => {
        resolve = accept;
        reject = () => fail(new Error('synthetic adapter rejection'));
    });
    return { promise, resolve, reject };
}

// The owner starts adapters through a promise job and observes their settlement in
// later jobs. No clock is advanced and no I/O is used when draining those jobs.
async function flushJobs() {
    for (let turn = 0; turn < 8; turn++) await Promise.resolve();
}

/** @param {Partial<Options>} [overrides] */
function harness(overrides = {}) {
    let time = 0;
    const markers = { init: true, listening: true };
    /** @type {{ slot: number, operation: Operation, pending: ReturnType<typeof controlledResult> }[]} */
    const starts = [];
    /** @type {{ slot: number, operation: Operation }[]} */
    const cancellations = [];
    /** @type {{ at: number, fire: () => void, cleared: boolean }[]} */
    const deadlines = [];

    /** @param {number} slot @returns {Options['adapters'][0]} */
    const adapter = (slot) => ({
        start(operation) {
            const pending = controlledResult();
            starts.push({ slot, operation, pending });
            return pending.promise;
        },
        cancel(operation) {
            cancellations.push({ slot, operation });
        },
    });
    /** @type {Options} */
    const options = {
        now: () => time,
        markers: () => markers,
        schedule(at, fire) {
            const entry = { at, fire, cleared: false };
            deadlines.push(entry);
            return () => {
                entry.cleared = true;
            };
        },
        budget: 10,
        minStartSpacingMs: 0,
        waiterLimit: 2,
        adapters: [adapter(0), adapter(1)],
        ...overrides,
    };
    const core = createReadinessCoordinator(options);

    function request() {
        /** @type {(200 | 503)[]} */
        const replies = [];
        const disconnect = core.request((status) => replies.push(status));
        return { replies, disconnect };
    }

    return {
        core,
        markers,
        starts,
        cancellations,
        deadlines,
        request,
        /** @param {number} at */
        setTime(at) {
            assert.ok(at >= time);
            time = at;
        },
    };
}

test('require caller-selected finite positive budget and integer capacity', () => {
    for (const budget of [0, -1, NaN, Infinity]) {
        assert.throws(() => harness({ budget }), RangeError);
    }
    for (const waiterLimit of [0, 0.5, Infinity]) {
        assert.throws(() => harness({ waiterLimit }), RangeError);
    }
    // @ts-expect-error Wrong pair length is a deliberate control.
    assert.throws(() => harness({ adapters: [] }), TypeError);
});

test('both startup markers gate admission and remain necessary at completion', async () => {
    const h = harness();
    h.markers.init = false;
    assert.deepEqual(h.request().replies, [503]);
    h.markers.init = true;
    h.markers.listening = false;
    assert.deepEqual(h.request().replies, [503]);
    assert.equal(h.starts.length, 0);
    assert.equal(h.deadlines.length, 0);

    h.markers.listening = true;
    const w = h.request();
    await flushJobs();
    assert.equal(h.starts.length, 2);
    h.starts[0].pending.resolve(true);
    await flushJobs();
    assert.deepEqual(w.replies, []);
    h.markers.init = false;
    h.starts[1].pending.resolve(true);
    await flushJobs();
    assert.deepEqual(w.replies, [503]);
});

test('two positives answer joined waiters once and leave no cached success', async () => {
    const h = harness();
    const a = h.request();
    const b = h.request();
    await flushJobs();
    assert.deepEqual(
        h.starts.map((s) => s.operation),
        [
            { generation: 1, deadline: 10 },
            { generation: 1, deadline: 10 },
        ]
    );
    h.starts[0].pending.resolve(true);
    await flushJobs();
    assert.deepEqual([a.replies, b.replies], [[], []]);
    h.starts[1].pending.resolve(true);
    await flushJobs();
    h.deadlines[0].fire();
    assert.deepEqual([a.replies, b.replies], [[200], [200]]);
    assert.equal(h.deadlines[0].cleared, true);
    assert.deepEqual(h.cancellations, []);

    h.setTime(2);
    const c = h.request();
    await flushJobs();
    assert.deepEqual(c.replies, []);
    assert.deepEqual(h.starts[2].operation, { generation: 2, deadline: 12 });
    h.starts[2].pending.resolve(true);
    h.starts[3].pending.resolve(true);
    await flushJobs();
    assert.deepEqual(c.replies, [200]);
});

test('first negative fails connected waiters while a pending sibling blocks successors', async () => {
    const h = harness();
    const a = h.request();
    const b = h.request();
    await flushJobs();
    h.starts[0].pending.resolve(false);
    await flushJobs();
    assert.deepEqual([a.replies, b.replies], [[503], [503]]);
    assert.deepEqual(h.cancellations, [{ slot: 1, operation: h.starts[1].operation }]);
    const duringDrain = h.request();
    await flushJobs();
    assert.deepEqual(duringDrain.replies, [503]);
    assert.equal(h.starts.length, 2);

    h.starts[1].pending.resolve(true);
    await flushJobs();
    assert.deepEqual([a.replies, b.replies, duringDrain.replies], [[503], [503], [503]]);
    const fresh = h.request();
    await flushJobs();
    assert.deepEqual(fresh.replies, []);
    assert.equal(h.starts[2].operation.generation, 2);
    fresh.disconnect();
    h.starts[2].pending.resolve(true);
    h.starts[3].pending.resolve(true);
    await flushJobs();
});

test('rejection and synchronous failure preserve separate ownership of a pending sibling', async () => {
    for (const synchronous of [false, true]) {
        const failed = controlledResult();
        const sibling = controlledResult();
        /** @type {number[]} */
        const started = [];
        /** @type {number[]} */
        const canceled = [];
        const h = harness({
            adapters: [
                {
                    start() {
                        started.push(0);
                        if (synchronous) throw new Error('synthetic synchronous failure');
                        return failed.promise;
                    },
                },
                {
                    start() {
                        started.push(1);
                        return sibling.promise;
                    },
                    cancel(operation) {
                        canceled.push(operation.generation);
                    },
                },
            ],
        });
        const first = h.request();
        await flushJobs();
        if (!synchronous) failed.reject();
        await flushJobs();
        assert.deepEqual(first.replies, [503]);
        assert.deepEqual(started, [0, 1]);
        assert.deepEqual(canceled, [1]);
        assert.deepEqual(h.request().replies, [503]);
        await flushJobs();
        assert.deepEqual(started, [0, 1]);
        sibling.resolve(true);
        await flushJobs();
        const next = h.request();
        next.disconnect();
        await flushJobs();
        assert.deepEqual(started, [0, 1]);
        assert.equal(h.deadlines.length, 2);
        assert.deepEqual(next.replies, []);
    }
});

test('overflow does not start another pair and disconnecting one waiter frees capacity', async () => {
    const h = harness();
    const a = h.request();
    const b = h.request();
    const overflow = h.request();
    overflow.disconnect();
    assert.deepEqual(overflow.replies, [503]);
    a.disconnect();
    a.disconnect();
    const c = h.request();
    await flushJobs();
    assert.equal(h.starts.length, 2);
    assert.deepEqual(h.cancellations, []);
    for (const start of h.starts) start.pending.resolve(true);
    await flushJobs();
    assert.deepEqual([a.replies, b.replies, c.replies], [[], [200], [200]]);
});

test('last disconnect requests cancellation and owns both slots through their own settlement', async () => {
    const h = harness();
    const a = h.request();
    const b = h.request();
    await flushJobs();
    a.disconnect();
    assert.equal(h.cancellations.length, 0);
    b.disconnect();
    b.disconnect();
    assert.deepEqual(
        h.cancellations.map((entry) => entry.slot),
        [0, 1]
    );
    assert.deepEqual(h.request().replies, [503]);
    h.starts[0].pending.resolve(true);
    await flushJobs();
    assert.deepEqual(h.request().replies, [503]);
    assert.equal(h.starts.length, 2);
    h.starts[1].pending.resolve(true);
    await flushJobs();
    assert.deepEqual([a.replies, b.replies], [[], []]);
    const fresh = h.request();
    fresh.disconnect();
    await flushJobs();
    assert.equal(h.deadlines.length, 2);
});

test('a scheduled deadline fails once, requests cancellation and blocks draining arrivals', async () => {
    const h = harness();
    const a = h.request();
    await flushJobs();
    h.setTime(10);
    h.deadlines[0].fire();
    h.deadlines[0].fire();
    assert.deepEqual(a.replies, [503]);
    assert.deepEqual(
        h.cancellations.map((entry) => entry.slot),
        [0, 1]
    );
    assert.deepEqual(h.request().replies, [503]);
    for (const start of h.starts) start.pending.resolve(true);
    await flushJobs();
    assert.deepEqual(a.replies, [503]);
    assert.equal(h.starts.length, 2);
});

test('a completion just before the deadline succeeds and completions at or after fail closed', async () => {
    for (const [time, expected] of [
        [9, 200],
        [10, 503],
        [11, 503],
    ]) {
        const h = harness();
        const waiter = h.request();
        await flushJobs();
        h.setTime(time);
        // Both results queue before the deadline callback is delivered.
        h.starts[0].pending.resolve(true);
        h.starts[1].pending.resolve(true);
        await flushJobs();
        assert.deepEqual(waiter.replies, [expected]);
        h.deadlines[0].fire();
        assert.deepEqual(waiter.replies, [expected]);
    }

    let time = 0;
    let generationStarted = false;
    const h = harness({
        now: () => time,
        markers: () => {
            if (generationStarted) time = 10;
            return { init: true, listening: true };
        },
    });
    const waiter = h.request();
    await flushJobs();
    generationStarted = true;
    for (const start of h.starts) start.pending.resolve(true);
    await flushJobs();
    assert.deepEqual(waiter.replies, [503], 'completion crossed the deadline during the marker read');
});

test('joiners inherit the deadline and old callbacks do not affect a later generation', async () => {
    const h = harness();
    const a = h.request();
    await flushJobs();
    h.setTime(9);
    const b = h.request();
    assert.equal(h.deadlines.length, 1);
    assert.equal(h.deadlines[0].at, 10);
    h.setTime(10);
    const tooLate = h.request();
    assert.deepEqual([a.replies, b.replies, tooLate.replies], [[503], [503], [503]]);
    for (const start of h.starts) start.pending.resolve(true);
    await flushJobs();

    const next = h.request();
    await flushJobs();
    assert.equal(h.starts[2].operation.generation, 2);
    assert.equal(h.deadlines[1].at, 20);
    h.deadlines[0].fire();
    a.disconnect();
    b.disconnect();
    assert.deepEqual(next.replies, []);
    h.starts[2].pending.resolve(true);
    h.starts[3].pending.resolve(true);
    await flushJobs();
    assert.deepEqual(next.replies, [200]);
});

test('closing tolerates callback faults and isolation still applies before adapter launch', async () => {
    const pending = controlledResult();
    /** @type {number[]} */
    const cancellations = [];
    const h = harness({
        adapters: [
            { start: async () => false },
            {
                start: () => pending.promise,
                cancel(operation) {
                    cancellations.push(operation.generation);
                    throw new Error('synthetic cancellation failure');
                },
            },
        ],
    });
    let attempts = 0;
    const detach = h.core.request(() => {
        attempts++;
        throw new Error('synthetic response failure');
    });
    const second = h.request();
    await flushJobs();
    assert.equal(attempts, 1);
    assert.deepEqual(second.replies, [503]);
    assert.deepEqual(cancellations, [1]);
    assert.deepEqual(h.request().replies, [503]);
    detach();
    pending.resolve(true);
    await flushJobs();
    assert.equal(attempts, 1);

    const immediate = harness();
    const gone = immediate.request();
    gone.disconnect();
    await flushJobs();
    assert.deepEqual(gone.replies, []);
    assert.equal(immediate.starts.length, 0);
    assert.deepEqual(immediate.cancellations, []);
    assert.equal(immediate.deadlines[0].cleared, true);
    const next = immediate.request();
    await flushJobs();
    assert.equal(immediate.starts[0].operation.generation, 2);
    next.disconnect();
    for (const start of immediate.starts) start.pending.resolve(true);
    await flushJobs();

    let time = 0;
    let clears = 0;
    const immediateDeadline = harness({
        now: () => time,
        schedule(at, fire) {
            time = at;
            fire();
            return () => clears++;
        },
    });
    const timedOut = immediateDeadline.request();
    await flushJobs();
    assert.deepEqual(timedOut.replies, [503]);
    assert.deepEqual(immediateDeadline.starts, []);
    assert.equal(clears, 1);
});

for (const reject of [false, true]) {
    const outcome = reject ? 'rejects' : 'resolves';

    test(`async cancellation ${outcome} without changing response or slot ownership`, async () => {
        const first = controlledResult();
        const sibling = controlledResult();
        const cancellation = controlledResult();
        /** @type {number[]} */
        const canceled = [];
        /** @type {Operation[]} */
        const starts = [];
        const h = harness({
            adapters: [
                {
                    start(operation) {
                        starts.push(operation);
                        return operation.generation === 1 ? first.promise : Promise.resolve(true);
                    },
                },
                {
                    start(operation) {
                        starts.push(operation);
                        return operation.generation === 1 ? sibling.promise : Promise.resolve(true);
                    },
                    cancel(operation) {
                        canceled.push(operation.generation);
                        return cancellation.promise.then(() => {});
                    },
                },
            ],
        });
        const a = h.request();
        const b = h.request();
        await flushJobs();
        first.resolve(false);
        await flushJobs();
        assert.deepEqual([a.replies, b.replies], [[503], [503]]);
        assert.deepEqual(canceled, [1]);
        assert.deepEqual(h.request().replies, [503]);
        assert.equal(starts.length, 2);

        if (reject) cancellation.reject();
        else cancellation.resolve(true);
        await flushJobs();
        assert.deepEqual(h.request().replies, [503]);
        assert.equal(starts.length, 2);

        sibling.resolve(true);
        await flushJobs();
        const fresh = h.request();
        await flushJobs();
        assert.equal(starts[2].generation, 2);
        assert.deepEqual([a.replies, b.replies, fresh.replies], [[503], [503], [200]]);
        assert.deepEqual(canceled, [1]);
    });

    test(`async response ${outcome} without delaying another waiter or immediate rejection`, async () => {
        const h = harness();
        const pendingResponse = controlledResult();
        let thenableObservations = 0;
        /** @type {number[]} */
        const replied = [];
        const disconnect = h.core.request((status) => {
            replied.push(status);
            return pendingResponse.promise.then(() => {});
        });
        const joined = h.request();
        const overflow = h.core.request((status) => {
            replied.push(status);
            /** @type {PromiseLike<void>} */
            const thenable = {
                then(onFulfilled, onRejected) {
                    thenableObservations++;
                    const value = reject
                        ? Promise.reject(new Error('synthetic thenable rejection'))
                        : Promise.resolve();
                    return value.then(onFulfilled, onRejected);
                },
            };
            return thenable;
        });
        overflow();
        assert.deepEqual(replied, [503]);

        await flushJobs();
        for (const start of h.starts) start.pending.resolve(true);
        await flushJobs();
        assert.deepEqual(replied, [503, 200]);
        assert.deepEqual(joined.replies, [200]);

        if (reject) pendingResponse.reject();
        else pendingResponse.resolve(true);
        await flushJobs();
        disconnect();
        assert.equal(thenableObservations, 1);
        assert.deepEqual(replied, [503, 200]);
        assert.deepEqual(joined.replies, [200]);
    });

    test(`async deadline cleanup ${outcome} after the next generation starts`, async () => {
        const cleanup = controlledResult();
        let registrations = 0;
        /** @type {number[]} */
        const cleared = [];
        const h = harness({
            schedule() {
                const n = ++registrations;
                return () => {
                    cleared.push(n);
                    if (n === 1) return cleanup.promise.then(() => {});
                };
            },
        });
        const first = h.request();
        await flushJobs();
        for (const start of h.starts) start.pending.resolve(true);
        await flushJobs();
        assert.deepEqual(first.replies, [200]);
        assert.deepEqual(cleared, [1]);

        const second = h.request();
        await flushJobs();
        assert.equal(h.starts[2].operation.generation, 2);
        assert.deepEqual(second.replies, []);
        if (reject) cleanup.reject();
        else cleanup.resolve(true);
        await flushJobs();
        assert.deepEqual(second.replies, []);

        h.starts[2].pending.resolve(true);
        h.starts[3].pending.resolve(true);
        await flushJobs();
        assert.deepEqual([first.replies, second.replies], [[200], [200]]);
        assert.deepEqual(cleared, [1, 2]);
    });
}

test('admission: one real adapter determines success, failure and timely completion', async () => {
    /** @type {[number, boolean, boolean, 200 | 503][]} */
    const cases = [
        [9, true, true, 200],
        [9, false, true, 503],
        [9, true, false, 503],
        [10, true, true, 503],
    ];
    for (const [time, positive, stillReady, expected] of cases) {
        const pending = controlledResult();
        /** @type {Operation[]} */
        const starts = [];
        const h = harness({
            adapters: [
                {
                    start(operation) {
                        starts.push(operation);
                        return pending.promise;
                    },
                },
            ],
        });
        const request = h.request();
        await flushJobs();
        assert.deepEqual(starts, [{ generation: 1, deadline: 10 }]);
        assert.deepEqual(request.replies, []);
        h.setTime(time);
        h.markers.listening = stillReady;
        pending.resolve(positive);
        await flushJobs();
        assert.deepEqual(request.replies, [expected]);
    }
});

test('admission: two real adapters share one generation and require two positives', async () => {
    const h = harness({ minStartSpacingMs: 20 });
    const a = h.request();
    await flushJobs();
    assert.equal(h.starts.length, 2);
    assert.strictEqual(h.starts[0].operation, h.starts[1].operation);
    h.starts[0].pending.resolve(true);
    await flushJobs();
    assert.deepEqual(a.replies, []);
    h.starts[1].pending.resolve(true);
    await flushJobs();
    assert.deepEqual(a.replies, [200]);
    assert.deepEqual(h.request().replies, [503]);
    assert.equal(h.deadlines.length, 1);
});

test('admission: rejects invalid adapter arity, holes, starts and spacing', () => {
    const adapter = { start: async () => true };
    // @ts-expect-error Empty adapter input is deliberately outside the public type.
    assert.throws(() => harness({ adapters: [], minStartSpacingMs: 0 }), TypeError);
    // @ts-expect-error A third adapter is deliberately outside the public type.
    assert.throws(() => harness({ adapters: [adapter, adapter, adapter], minStartSpacingMs: 0 }), TypeError);
    // @ts-expect-error A noncallable start is deliberately outside the public type.
    assert.throws(() => harness({ adapters: [adapter, { start: true }], minStartSpacingMs: 0 }), TypeError);
    const sparse = /** @type {[typeof adapter, typeof adapter]} */ (new Array(2));
    sparse[0] = adapter;
    assert.throws(() => harness({ adapters: sparse, minStartSpacingMs: 0 }), TypeError);

    for (const minStartSpacingMs of [-1, NaN, Infinity, -Infinity]) {
        assert.throws(() => harness({ minStartSpacingMs }), RangeError);
    }
    assert.throws(
        () =>
            // @ts-expect-error Missing spacing on a direct constructor call is intentional.
            createReadinessCoordinator({
                now: () => 0,
                schedule: () => () => {},
                markers: () => ({ init: true, listening: true }),
                adapters: [adapter, adapter],
                budget: 10,
                waiterLimit: 2,
            }),
        RangeError
    );
    assert.doesNotThrow(() => harness({ adapters: [adapter], minStartSpacingMs: 0 }));
    assert.doesNotThrow(() => harness({ adapters: [adapter, adapter], minStartSpacingMs: 0.5 }));
});

test('admission: opens fresh work at the exact spacing boundary and allows explicit zero', async () => {
    const h = harness({ minStartSpacingMs: 8 });
    const first = h.request();
    await flushJobs();
    h.setTime(2);
    for (const start of h.starts) start.pending.resolve(true);
    await flushJobs();
    assert.deepEqual(first.replies, [200]);

    h.setTime(7.5);
    const early = h.request();
    assert.deepEqual(early.replies, [503]);
    assert.equal(h.deadlines.length, 1);
    h.setTime(8);
    const exact = h.request();
    await flushJobs();
    assert.deepEqual(exact.replies, []);
    assert.deepEqual(h.starts[2].operation, { generation: 2, deadline: 18 });
    h.starts[2].pending.resolve(true);
    h.starts[3].pending.resolve(true);
    await flushJobs();
    assert.deepEqual(exact.replies, [200]);
    assert.deepEqual(early.replies, [503]);

    const zero = harness({ minStartSpacingMs: 0 });
    const zeroFirst = zero.request();
    await flushJobs();
    for (const start of zero.starts) start.pending.resolve(true);
    await flushJobs();
    assert.deepEqual(zeroFirst.replies, [200]);
    const zeroSecond = zero.request();
    await flushJobs();
    assert.deepEqual(zero.starts[2].operation, { generation: 2, deadline: 10 });
    zeroSecond.disconnect();
    zero.starts[2].pending.resolve(true);
    zero.starts[3].pending.resolve(true);
    await flushJobs();
    assert.deepEqual(zeroSecond.replies, []);
});

test('admission: a fast negative spends spacing and rejections do not queue or extend it', async () => {
    /** @type {Operation[]} */
    const started = [];
    const h = harness({
        minStartSpacingMs: 8,
        adapters: [
            {
                async start(operation) {
                    started.push(operation);
                    return false;
                },
            },
            { start: async () => true },
        ],
    });
    const first = h.request();
    await flushJobs();
    assert.deepEqual(first.replies, [503]);

    const blocked = [];
    for (const time of [0, 1, 3, 7.5]) {
        h.setTime(time);
        const request = h.request();
        blocked.push(request);
        assert.deepEqual(request.replies, [503]);
        await flushJobs();
        assert.equal(started.length, 1);
        assert.equal(h.deadlines.length, 1);
    }
    h.setTime(8);
    await flushJobs();
    assert.equal(started.length, 1, 'spacing expiry did not start queued work');
    const fresh = h.request();
    await flushJobs();
    assert.deepEqual(fresh.replies, [503]);
    assert.deepEqual(started, [
        { generation: 1, deadline: 10 },
        { generation: 2, deadline: 18 },
    ]);
    assert.deepEqual(
        blocked.map((request) => request.replies),
        [[503], [503], [503], [503]]
    );
});

test('admission: permits a join during spacing without extending its generation', async () => {
    const h = harness({ minStartSpacingMs: 20 });
    const first = h.request();
    await flushJobs();
    h.setTime(9);
    const joined = h.request();
    const overflow = h.request();
    assert.deepEqual([first.replies, joined.replies, overflow.replies], [[], [], [503]]);
    assert.equal(h.deadlines.length, 1);
    assert.equal(h.deadlines[0].at, 10);
    h.setTime(10);
    h.deadlines[0].fire();
    assert.deepEqual([first.replies, joined.replies, overflow.replies], [[503], [503], [503]]);
    for (const entry of h.starts) entry.pending.resolve(true);
    await flushJobs();
    h.setTime(20);
    const fresh = h.request();
    await flushJobs();
    assert.deepEqual(h.starts[2].operation, { generation: 2, deadline: 30 });
    fresh.disconnect();
    h.starts[2].pending.resolve(true);
    h.starts[3].pending.resolve(true);
    await flushJobs();
    assert.deepEqual(fresh.replies, []);
});

test('admission: draining owns work beyond the spacing boundary until the adapter settles', async () => {
    const pending = controlledResult();
    const cancellation = controlledResult();
    /** @type {Operation[]} */
    const starts = [];
    let canceled = 0;
    const h = harness({
        minStartSpacingMs: 15,
        adapters: [
            {
                start(operation) {
                    starts.push(operation);
                    return operation.generation === 1 ? pending.promise : Promise.resolve(true);
                },
                cancel() {
                    canceled++;
                    return cancellation.promise;
                },
            },
        ],
    });
    const first = h.request();
    await flushJobs();
    h.setTime(10);
    h.deadlines[0].fire();
    assert.deepEqual(first.replies, [503]);
    assert.equal(canceled, 1);
    h.setTime(15);
    assert.deepEqual(h.request().replies, [503]);
    cancellation.resolve(true);
    await flushJobs();
    assert.deepEqual(h.request().replies, [503]);
    assert.equal(starts.length, 1);

    pending.resolve(true);
    await flushJobs();
    const fresh = h.request();
    await flushJobs();
    assert.deepEqual(starts, [
        { generation: 1, deadline: 10 },
        { generation: 2, deadline: 25 },
    ]);
    assert.deepEqual([first.replies, fresh.replies], [[503], [200]]);
    assert.equal(canceled, 1);
});

test('admission: marker rejection spends nothing and synchronous expiry spends one start before reentry', async () => {
    let now = 0;
    const markers = { init: false, listening: true };
    /** @type {(() => void)[]} */
    const timers = [];
    const h = harness({
        minStartSpacingMs: 20,
        now: () => now,
        markers: () => markers,
        schedule(at, fire) {
            timers.push(fire);
            if (timers.length === 1) {
                now = at;
                fire();
            }
            return () => {};
        },
    });
    assert.deepEqual(h.request().replies, [503]);
    assert.equal(timers.length, 0);
    markers.init = true;
    /** @type {number[]} */
    const replies = [];
    h.core.request((status) => {
        replies.push(status);
        assert.deepEqual(h.request().replies, [503]);
    });
    await flushJobs();
    assert.deepEqual(replies, [503]);
    assert.equal(h.starts.length, 0);
    assert.equal(timers.length, 1);
    assert.deepEqual(h.request().replies, [503]);
    assert.equal(timers.length, 1);

    now = 20;
    const fresh = h.request();
    await flushJobs();
    assert.deepEqual(h.starts[0].operation, { generation: 2, deadline: 30 });
    timers[0]();
    assert.deepEqual(fresh.replies, []);
    for (const start of h.starts) start.pending.resolve(true);
    await flushJobs();
    assert.deepEqual(replies, [503]);
    assert.deepEqual(fresh.replies, [200]);
});
