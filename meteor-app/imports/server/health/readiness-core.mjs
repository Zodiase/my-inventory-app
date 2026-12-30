/** Data and state transitions for the isolated health contract prototype. */

const livePath = '/livez';
const readyPath = '/readyz';
const get = 'GET';
const head = 'HEAD';
const empty = 0;
const first = 0;
const unset = undefined;
const one = 1;
const two = 2;
const hex = 16;
const ok = 200;
const unavailable = 503;
const notFound = 404;
const methodNotAllowed = 405;

const { pathForAliasLookup, isReserved, normalizeAliasPath } = {
    /** @param {string} target */
    pathForAliasLookup: (target) => {
        if (target.startsWith('/')) return target.split(/[?#]/u, one)[first] ?? '';
        const absolute = /^https?:\/\/[^/?#\s]+(\/[^?#]*)?/iu.exec(target);
        return absolute?.[one] ?? '';
    },

    /** @param {string} path */
    isReserved: (path) => {
        return [livePath, readyPath].some(
            (prefix) => path === prefix || (path.startsWith(prefix) && '/.%?#'.includes(path.charAt(prefix.length)))
        );
    },

    /** @param {string} path */
    normalizeAliasPath: (path) => {
        /** @type {string[]} */
        const parts = [];
        for (const segment of path.split('/')) {
            if (segment === '..') parts.pop();
            else if (segment !== '.' && segment !== '') parts.push(segment);
        }
        return '/' + parts.join('/');
    },
};

export const { classifyHealthTarget } = {
    /**
     * Classify only the exact target received at the app boundary. Any lookup performed
     * after the exact-target check can reject an alias but cannot authorize a probe.
     * @param {string} rawTarget
     * @param {string} method
     * @returns {'liveness' | 'readiness' | 'method-not-allowed' | 'not-found' | 'next'}
     */
    classifyHealthTarget: (rawTarget, method) => {
        if (rawTarget === livePath || rawTarget === readyPath) {
            if (method !== get && method !== head) return 'method-not-allowed';
            return rawTarget === livePath ? 'liveness' : 'readiness';
        }

        const rawPath = pathForAliasLookup(rawTarget);
        const decoded = rawPath.replace(/%([0-7][0-9a-f])/giu, (/** @type {string} */ _, /** @type {string} */ octet) =>
            String.fromCharCode(Number.parseInt(octet, hex))
        );
        return [rawPath, decoded, normalizeAliasPath(decoded)].some(isReserved) ? 'not-found' : 'next';
    },
};

const bodies = {
    [ok]: 'ok\n',
    [unavailable]: 'unavailable\n',
    [notFound]: 'not found\n',
    [methodNotAllowed]: 'method not allowed\n',
};

/** @typedef {keyof typeof bodies} HealthStatus */

export const { healthResponse } = {
    /**
     * Return wire-shape data only. The caller owns all transmission.
     * @param {HealthStatus} status
     * @param {string} method
     */
    healthResponse: (status, method) => {
        if (!Object.hasOwn(bodies, status)) throw new RangeError('unsupported health response status');
        const body = bodies[status];
        return {
            status,
            headers: {
                'Content-Type': 'text/plain; charset=utf-8',
                'Cache-Control': 'no-store',
                'Content-Length': String(body.length),
                ...(status === methodNotAllowed ? { Allow: 'GET, HEAD' } : {}),
            },
            body: method === head ? '' : body,
        };
    },
};

/** Expected data for a complete Docker response. This prototype has no probe client. */
export const imageProbeContract = Object.freeze({
    method: get,
    target: readyPath,
    status: ok,
    contentType: 'text/plain; charset=utf-8',
    contentLength: '3',
    body: bodies[ok],
});

/**
 * @typedef {{ generation: number, deadline: number }} Operation
 * @typedef {unknown} NotificationResult Return values may be thenable and are otherwise ignored.
 * @typedef {{ start: (operation: Operation) => PromiseLike<boolean>, cancel?: (operation: Operation) => NotificationResult }} Adapter
 * @typedef {(status: 200 | 503) => NotificationResult} Respond
 * @typedef {{ init: boolean, listening: boolean }} Markers
 * @typedef {{ adapter: Adapter, started: boolean, pending: boolean }} Slot
 * @typedef {{
 *     operation: Operation,
 *     open: boolean,
 *     slots: Slot[],
 *     positiveCount: number,
 *     waiters: Map<symbol, Respond>,
 *     clearDeadline: () => NotificationResult,
 * }} Generation
 * @typedef {{
 *     now: () => number,
 *     schedule: (deadline: number, onDeadline: () => void) => (() => NotificationResult),
 *     markers: () => Markers,
 *     adapters: readonly [Adapter] | readonly [Adapter, Adapter],
 *     budget: number,
 *     minStartSpacingMs: number,
 *     waiterLimit: number,
 * }} CoordinatorOptions
 */

const { noop, notify } = {
    noop: () => {
        return undefined;
    },

    /**
     * Invoke a best-effort notification and contain any returned rejection without waiting.
     * @param {() => unknown} callback
     */
    notify: (callback) => {
        try {
            void Promise.resolve(callback()).catch(noop);
        } catch {
            // No injected error or data is emitted by the core.
        }
    },
};

export const { createReadinessCoordinator } = {
    /**
     * In-memory coordinator. The scheduler must call at or after its absolute
     * deadline. The supplied monotonic clock and markers are read-only control
     * inputs, and the scheduler provides a deadline callback and its cleanup.
     * Adapter settlement means local ownership can end.
     * @param {CoordinatorOptions} options
     */
    createReadinessCoordinator: ({ now, schedule, markers, adapters, budget, minStartSpacingMs, waiterLimit }) => {
        if (!Number.isFinite(budget) || budget <= empty || !Number.isSafeInteger(waiterLimit) || waiterLimit < one) {
            throw new RangeError('positive finite budget and positive integer waiter limit required');
        }
        if (!Number.isFinite(minStartSpacingMs) || minStartSpacingMs < empty) {
            throw new RangeError('finite nonnegative start spacing required');
        }
        /** @type {readonly unknown[]} */
        const suppliedAdapters = adapters;
        if (!Array.isArray(suppliedAdapters) || (suppliedAdapters.length !== one && suppliedAdapters.length !== two)) {
            throw new TypeError('one or two readiness adapters are required');
        }
        const selectedAdapters = Array.from(/** @type {readonly (Adapter | undefined)[]} */ (adapters));
        if (selectedAdapters.some((adapter) => typeof adapter?.start !== 'function')) {
            throw new TypeError('each readiness adapter needs a start function');
        }

        /** @type {Generation | undefined} */
        let current = unset;
        let lastGeneration = 0;
        /** @type {number | undefined} */
        let lastStart = unset;

        const { eligible, retire, close, complete, attach, request } = {
            eligible: () => {
                /** @type {{ init: unknown, listening: unknown }} */
                const state = markers();
                return state.init === true && state.listening === true;
            },

            /** @param {Generation} generation */
            retire: (generation) => {
                if (current === generation && !generation.open && generation.slots.every((slot) => !slot.pending)) {
                    current = undefined;
                }
            },

            /** @param {Generation} generation @param {200 | 503 | undefined} status */
            close: (generation, status) => {
                if (!generation.open) return;
                generation.open = false;
                notify(generation.clearDeadline);
                for (const [id, respond] of generation.waiters) {
                    generation.waiters.delete(id);
                    if (status !== undefined)
                        notify(() => {
                            return respond(status);
                        });
                }
                if (status !== ok) {
                    for (const slot of generation.slots) {
                        if (slot.started && slot.pending)
                            notify(() => {
                                return slot.adapter.cancel?.(generation.operation);
                            });
                    }
                }
                retire(generation);
            },

            /** @param {Generation} generation @param {Slot} slot @param {boolean} positive */
            complete: (generation, slot, positive) => {
                slot.pending = false;
                if (generation.open) {
                    if (now() >= generation.operation.deadline || !positive) close(generation, unavailable);
                    else if (++generation.positiveCount === generation.slots.length) {
                        const ready = eligible() && now() < generation.operation.deadline;
                        close(generation, ready ? ok : unavailable);
                    }
                }
                retire(generation);
            },

            /** @param {Generation} generation @param {Respond} respond */
            attach: (generation, respond) => {
                const id = Symbol('readiness waiter');
                generation.waiters.set(id, respond);
                return () => {
                    if (generation.waiters.delete(id) && generation.waiters.size === empty)
                        close(generation, undefined);
                };
            },

            /** Admit a connected readiness waiter. Returns its idempotent disconnect callback. @param {Respond} respond */
            request: (respond) => {
                const ready = eligible();
                if (current?.open === true && now() >= current.operation.deadline) close(current, unavailable);
                if (!ready || (current !== undefined && (!current.open || current.waiters.size >= waiterLimit))) {
                    notify(() => {
                        return respond(unavailable);
                    });
                    return noop;
                }
                if (current !== undefined) return attach(current, respond);

                const startedAt = now();
                const deadline = startedAt + budget;
                if (
                    !Number.isFinite(deadline) ||
                    deadline <= startedAt ||
                    (lastStart !== undefined && startedAt - lastStart < minStartSpacingMs)
                ) {
                    notify(() => {
                        return respond(unavailable);
                    });
                    return noop;
                }
                /** @type {Generation} */
                const generation = {
                    operation: Object.freeze({ generation: ++lastGeneration, deadline }),
                    open: true,
                    slots: /** @type {Adapter[]} */ (selectedAdapters).map((adapter) => ({
                        adapter,
                        started: false,
                        pending: true,
                    })),
                    positiveCount: empty,
                    waiters: new Map(),
                    clearDeadline: noop,
                };
                lastStart = startedAt;
                current = generation;
                const disconnect = attach(generation, respond);
                const clearDeadline = schedule(deadline, () => {
                    if (now() >= deadline) close(generation, unavailable);
                });
                if (generation.open) generation.clearDeadline = clearDeadline;
                else notify(clearDeadline);
                for (const slot of generation.slots) {
                    void Promise.resolve()
                        .then(() => {
                            if (generation.open && now() >= deadline) close(generation, unavailable);
                            if (!generation.open) {
                                complete(generation, slot, false);
                                return;
                            }
                            slot.started = true;
                            return slot.adapter.start(generation.operation);
                        })
                        .then(
                            (positive) => {
                                if (slot.started) complete(generation, slot, positive === true);
                            },
                            () => {
                                complete(generation, slot, false);
                            }
                        );
                }
                return disconnect;
            },
        };

        return { request };
    },
};
