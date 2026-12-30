import { classifyHealthTarget, createReadinessCoordinator, healthResponse } from './readiness-core.mjs';

/**
 * @typedef {Parameters<typeof createReadinessCoordinator>[0]} CoreOptions
 * @typedef {Parameters<CoreOptions['adapters'][0]['start']>[0]} Operation
 * @typedef {Parameters<typeof healthResponse>[0]} Status
 * @typedef {{ projection: { _id: 1 }, readPreference: 'primary', timeoutMS: number, signal: AbortSignal }} ReadOptions
 * @typedef {{ findOne(filter: Record<string, never>, options: ReadOptions): PromiseLike<unknown> }} RawItems
 * @typedef {{ url?: string, method?: string }} Request
 * @typedef {{
 *     destroyed: boolean,
 *     writableEnded: boolean,
 *     once(event: 'close', listener: () => void): unknown,
 *     removeListener(event: 'close', listener: () => void): unknown,
 *     writeHead(status: number, headers: Record<string, string>): unknown,
 *     end(body?: string): unknown,
 * }} Response
 * @typedef {Pick<CoreOptions, 'now' | 'schedule' | 'budget' | 'waiterLimit' | 'minStartSpacingMs'> & {
 *     isListening: () => boolean,
 *     rawItems: () => RawItems,
 * }} EndpointOptions
 * @typedef {{ handle: (req: Request, res: Response, next: () => void) => void,
 *     markInitialized: () => void, markListening: () => void, markClosed: () => void }} HealthEndpoints
 */

const statusOk = 200;
const statusNotFound = 404;
const statusMethodNotAllowed = 405;
const minimumTimeoutMs = 1;
const includeId = 1;

export const { createHealthEndpoints } = {
    /** Create an unmounted health handler with caller-owned lifecycle notifications.
     * @param {EndpointOptions} options
     * @returns {HealthEndpoints}
     */
    createHealthEndpoints: ({ isListening, rawItems, ...options }) => {
        let initialized = false;
        let listenerReady = false;
        /** @type {WeakMap<Operation, AbortController>} */
        const activeReads = new WeakMap();
        const coordinator = createReadinessCoordinator({
            ...options,
            markers: () => ({ init: initialized, listening: listenerReady && isListening() }),
            adapters: [
                {
                    async start(operation) {
                        const controller = new AbortController();
                        activeReads.set(operation, controller);
                        try {
                            const raw = rawItems();
                            const timeoutMS = Math.floor(operation.deadline - options.now());
                            if (
                                !Number.isFinite(timeoutMS) ||
                                timeoutMS < minimumTimeoutMs ||
                                controller.signal.aborted
                            ) {
                                return false;
                            }
                            /** @type {ReadOptions} */
                            const readOptions = {
                                projection: { _id: includeId },
                                readPreference: 'primary',
                                timeoutMS,
                                signal: controller.signal,
                            };
                            await raw.findOne({}, readOptions);
                            return true;
                        } catch {
                            return false;
                        } finally {
                            activeReads.delete(operation);
                        }
                    },
                    cancel(operation) {
                        activeReads.get(operation)?.abort();
                    },
                },
            ],
        });

        const { handle } = {
            /** @param {Request} req @param {Response} res @param {() => void} next */
            handle: (req, res, next) => {
                const rawTarget = req.url ?? '';
                const method = req.method ?? '';
                const target = classifyHealthTarget(rawTarget, method);
                if (target === 'next') {
                    next();
                    return;
                }

                const { canWrite, send } = {
                    canWrite: () => {
                        return !res.destroyed && !res.writableEnded;
                    },

                    /** @param {Status} status */
                    send: (status) => {
                        if (!canWrite()) return;
                        const reply = healthResponse(status, method);
                        res.writeHead(reply.status, reply.headers);
                        if (canWrite()) res.end(reply.body);
                    },
                };

                if (target === 'liveness') {
                    send(statusOk);
                    return;
                }
                if (target === 'not-found' || target === 'method-not-allowed') {
                    send(target === 'not-found' ? statusNotFound : statusMethodNotAllowed);
                    return;
                }

                /** @type {{ closed: boolean, disconnect?: () => void }} */
                const waiter = { closed: false };
                const { onClose, isClosed } = {
                    onClose: () => {
                        waiter.closed = true;
                        waiter.disconnect?.();
                    },
                    isClosed: () => {
                        return waiter.closed || !canWrite();
                    },
                };
                res.once('close', onClose);
                if (isClosed()) {
                    res.removeListener('close', onClose);
                    return;
                }

                const disconnect = coordinator.request((status) => {
                    res.removeListener('close', onClose);
                    if (!isClosed()) send(status);
                });
                waiter.disconnect = disconnect;
                if (isClosed()) disconnect();
            },
        };

        return {
            handle,
            markInitialized() {
                initialized = true;
            },
            markListening() {
                listenerReady = true;
            },
            markClosed() {
                listenerReady = false;
            },
        };
    },
};
