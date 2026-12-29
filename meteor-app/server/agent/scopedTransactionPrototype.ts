/** Isolated source-only transaction prototype. Never imported by production startup. */
import type { Db, MongoClient } from 'mongodb';

import { normalizeDeviceProperties, patchDeviceProperties } from '/imports/utility/deviceDetails';

import { assessAdmission, deriveResourceScope, parseScopedMutation, type ResourceScope } from './resourceScope';
import {
    AgentError,
    createAgentService,
    identityKey,
    version,
    type Backend,
    type Event,
    type Item,
    type Tag,
    type Response,
    type Identity,
} from './service';

interface Ledger extends Event {
    admissionFingerprint?: string;
    scope?: ResourceScope;
    dependsOnRequestIds?: string[];
}
interface Hooks {
    /** Test-only observation boundaries; never perform external side effects here. */
    afterGuards?: (requestId: string, attempt: number) => Promise<void>;
    beforeCommit?: (requestId: string) => Promise<void>;
    afterCommit?: (requestId: string) => Promise<void>;
}
const error = (code: string, message: string): never => {
    throw new AgentError(code, message);
};
const DUPLICATE_KEY = 11000;
const MIN_TRANSACTION_WIRE_VERSION = 7;
const MAX_ANCESTORS = 1000;
const CONFLICT_BACKOFF_MS = 25;
const label = (value: unknown, name: string): boolean => {
    if (
        typeof value !== 'object' ||
        value === null ||
        !('hasErrorLabel' in value) ||
        typeof value.hasErrorLabel !== 'function'
    )
        return false;
    return (value as { hasErrorLabel: (label: string) => unknown }).hasErrorLabel(name) === true;
};
const duplicate = (value: unknown): boolean =>
    typeof value === 'object' && value !== null && 'code' in value && value.code === DUPLICATE_KEY;
/** Callers must retain this original key/scope evidence when majority resolution is unavailable. */
export class ScopedCommitUnknownError extends AgentError {
    readonly evidence: { requestId: string; fingerprint: string; scope: ResourceScope };
    constructor(requestId: string, fingerprint: string, scope: ResourceScope) {
        super('indeterminate', 'Commit outcome unknown; reconcile the original request ID without a new mutation key');
        this.evidence = { requestId, fingerprint, scope };
    }
}
const MAX_ATTEMPTS = 3;
const names = [
    'scoped_items',
    'scoped_tags',
    'scoped_identities',
    'scoped_requests',
    'scoped_guards',
    'scoped_outbox',
    'scoped_counters',
];

/**
 * Deliberately refuses household namespaces and mixed-writer mode. This is an
 * adapter experiment, not a drop-in backend or authority to migrate production.
 */
export const createScopedTransactionPrototype = (
    client: MongoClient,
    db: Db,
    options: { isolatedParticipants: boolean; hooks?: Hooks }
): { initialize: () => Promise<void>; execute: (input: unknown) => Promise<Response> } => {
    const gate = async (): Promise<void> => {
        if (!db.databaseName.startsWith('inventory_scoped_prototype_') || !options.isolatedParticipants)
            error('compatibility_required', 'Only isolated participating-writer prototype databases are supported');
        const hello: Record<string, unknown> = await db.admin().command({ isMaster: 1 });
        if (
            typeof hello.setName !== 'string' ||
            typeof hello.logicalSessionTimeoutMinutes !== 'number' ||
            typeof hello.maxWireVersion !== 'number' ||
            hello.maxWireVersion < MIN_TRANSACTION_WIRE_VERSION
        )
            error('transactions_required', 'Replica-set transaction capability is required');
    };
    const items = db.collection<Item>('scoped_items');
    const tags = db.collection<Tag>('scoped_tags');
    const identities = db.collection<{ _id: string; identity: Identity; itemId: string }>('scoped_identities');
    const ledger = db.collection<Ledger>('scoped_requests');
    const guards = db.collection<{ _id: string; revision: number }>('scoped_guards');
    const outbox = db.collection<{
        _id: string;
        itemId?: string;
        tagId?: string;
        journalSequence?: number;
        state: string;
    }>('scoped_outbox');
    const counters = db.collection<{ _id: string; value: number }>('scoped_counters');
    const replay = (event: Ledger, fingerprint: string): Response => {
        if ((event.admissionFingerprint ?? event.fingerprint) !== fingerprint)
            error('conflict', 'Request ID has different content');
        if (event.status !== 'completed') error('indeterminate', 'Existing request requires reconciliation');
        if (event.afterTag === undefined && event.after === undefined)
            error('migration_required', 'Completed receipt is missing');
        return {
            ok: true,
            result: event.afterTag ?? event.after ?? error('migration_required', 'Completed receipt is missing'),
            replayed: true,
            ...(event.journalSequence === undefined ? {} : { journalId: `agent-journal:${event.journalSequence}` }),
        };
    };
    const initialize = async (): Promise<void> => {
        await gate();
        for (const name of names) if (!(await db.listCollections({ name }).hasNext())) await db.createCollection(name);
        // All request and identity/guard keys use Mongo's unique _id index.
        await ledger.createIndex({ journalSequence: 1 }, { unique: true, sparse: true });
    };
    const execute = async (input: unknown): Promise<Response> => {
        const mutation = parseScopedMutation(input);
        const requestId = mutation.request.requestId ?? error('invalid_input', 'Request ID missing');
        await gate();
        for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
            const session = client.startSession();
            let databaseFailure: unknown = undefined;
            const transactionState = { commitUncertain: false };
            // Every domain/ledger helper closes over this SAME session. No Meteor helpers.
            const opts = { session };
            const operation = async <T>(action: () => Promise<T>): Promise<T> => {
                try {
                    return await action();
                } catch (cause) {
                    databaseFailure = cause;
                    throw cause;
                }
            };
            try {
                session.startTransaction({
                    readConcern: { level: 'snapshot' },
                    writeConcern: { w: 'majority' },
                    readPreference: 'primary',
                });
                const previous = await ledger.findOne({ _id: requestId }, opts);
                // Exact completed replay happens BEFORE deriving current-state preconditions.
                if (previous !== null) {
                    const result = replay(previous, mutation.fingerprint);
                    await session.abortTransaction();
                    return result;
                }
                const get = async (id: string): Promise<Item | undefined> =>
                    (await items.findOne({ _id: id }, opts)) ?? undefined;
                const getTag = async (id: string): Promise<Tag | undefined> =>
                    (await tags.findOne({ _id: id }, opts)) ?? undefined;
                const boundIdentities = async (id: string): Promise<Identity[]> =>
                    (await identities.find({ itemId: id }, opts).toArray()).map((x) => x.identity);
                const resolve = async (identity: Identity): Promise<string | undefined> =>
                    (await identities.findOne({ _id: identityKey(identity) }, opts))?.itemId;
                const scope = await deriveResourceScope(mutation, {
                    getItem: get,
                    getTag,
                    identities: boundIdentities,
                    identityOwner: resolve,
                });
                // Current tag CRUD requires GLOBAL case-insensitive name uniqueness, even
                // under different parents. The parent-only prototype predicate is insufficient.
                if (mutation.request.op === 'createTag' && !scope.claims.some((x) => x.key === '["tag-siblings",""]'))
                    scope.claims.push({ key: '["tag-siblings",""]', mode: 'write' });
                const records = await ledger
                    .find(
                        { $or: [{ status: { $ne: 'completed' } }, { _id: { $in: mutation.dependsOnRequestIds } }] },
                        opts
                    )
                    .toArray();
                assessAdmission(
                    mutation,
                    scope,
                    records.map((x) => ({
                        requestId: x._id,
                        fingerprint: x.admissionFingerprint ?? x.fingerprint,
                        status: x.status,
                        scope: x.scope,
                    }))
                );
                for (const claim of [...scope.claims].sort((a, b) => a.key.localeCompare(b.key)))
                    await operation(
                        async () =>
                            await guards.updateOne(
                                { _id: claim.key },
                                { $inc: { revision: 1 } },
                                { ...opts, upsert: true }
                            )
                    );
                await options.hooks?.afterGuards?.(requestId, attempt);
                const path = async (id: string): Promise<Item[] | undefined> => {
                    const chain: Item[] = [];
                        const seen = new Set<string>();
                    let current: string | undefined = id;
                    while (current !== undefined) {
                        if (seen.has(current) || seen.size >= MAX_ANCESTORS) error('conflict', 'Invalid hierarchy');
                        seen.add(current);
                        const item = await get(current);
                        if (item === undefined) return undefined;
                        chain.unshift(item);
                        current = item.containerId;
                    }
                    return chain;
                };
                const replace = async (
                    before: Item,
                    changes: Partial<Item>,
                    clearProperties = false
                ): Promise<boolean> => {
                    const current = await get(before._id);
                    if (current === undefined || version(current) !== version(before)) return false;
                    const next = { ...current, ...changes, modifiedAt: new Date() };
                    if (clearProperties) delete next.properties;
                    if (Object.hasOwn(changes, 'containerId') && changes.containerId === undefined)
                        delete next.containerId;
                    return (
                        (await operation(async () => await items.replaceOne({ _id: before._id }, next, opts)))
                            .matchedCount === 1
                    );
                };
                const unsupported = async (): Promise<never> =>
                    error('invalid_input', 'Read operation is outside this mutation adapter');
                const backend: Backend = {
                    get,
                    getTag,
                    path,
                    identities: boundIdentities,
                    resolve,
                    tags: unsupported,
                    taggedItems: unsupported,
                    lookupName: unsupported,
                    search: unsupported,
                    children: unsupported,
                    history: unsupported,
                    waitForSearchIndex: unsupported,
                    event: async (id) => (await ledger.findOne({ _id: id }, opts)) ?? undefined,
                    lock: async () => true,
                    unlock: async () => undefined, // Mongo transaction, no durable global writer row.
                    reserve: async (event) => {
                        const n = await operation(
                            async () =>
                                await counters.findOneAndUpdate(
                                    { _id: 'journal-sequence' },
                                    { $inc: { value: 1 } },
                                    { ...opts, upsert: true, returnDocument: 'after' }
                                )
                        );
                        const stored: Ledger = {
                            ...event,
                            journalSequence: (n.value ?? error('conflict', 'Journal sequence allocation failed')).value,
                            admissionFingerprint: mutation.fingerprint,
                            dependsOnRequestIds: mutation.dependsOnRequestIds,
                            scope,
                        };
                        await operation(async () => await ledger.insertOne(stored, opts));
                        return stored;
                    },
                    complete: async (event) => {
                        const result = await operation(
                            async () =>
                                await ledger.updateOne(
                                    { _id: event._id, status: 'pending' },
                                    {
                                        $set: {
                                            ...event,
                                            admissionFingerprint: mutation.fingerprint,
                                            scope,
                                            dependsOnRequestIds: mutation.dependsOnRequestIds,
                                        },
                                    },
                                    opts
                                )
                        );
                        if (result.matchedCount !== 1) error('conflict', 'Request completion failed');
                        // Durable idempotent scheduling only. No external search operation in transaction.
                        await operation(
                            async () =>
                                await outbox.insertOne(
                                    {
                                        _id: event._id,
                                        itemId: event.itemId,
                                        tagId: event.tagId,
                                        journalSequence: event.journalSequence,
                                        state: 'pending',
                                    },
                                    opts
                                )
                        );
                    },
                    validate: async (request, before) => {
                        if (request.changes?.properties !== undefined)
                            patchDeviceProperties(before?.properties, request.changes.properties);
                        if (request.op === 'createTag') {
                            const folded = (request.tag ?? error('invalid_input', 'Tag missing')).name
                                .trim()
                                .replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                            if ((await tags.findOne({ name: { $regex: `^${folded}$`, $options: 'i' } }, opts)) !== null)
                                error('conflict', 'Tag name already exists');
                        }
                    },
                    create: async (item, id) => {
                        const properties = normalizeDeviceProperties(item.properties);
                            const now = new Date();
                        await operation(
                            async () =>
                                await items.insertOne(
                                    {
                                        ...item,
                                        name: item.name.trim(),
                                        ...(item.description === undefined
                                            ? {}
                                            : { description: item.description.trim() }),
                                        tagIds: item.tagIds ?? [],
                                        ...(properties === undefined ? {} : { properties }),
                                        _id: id,
                                        createdAt: now,
                                        modifiedAt: now,
                                    },
                                    opts
                                )
                        );
                        return id;
                    },
                    update: async (before, changes) => {
                        const { properties, ...fields } = changes;
                        const patched =
                            properties === undefined ? undefined : patchDeviceProperties(before.properties, properties);
                        return await replace(
                            before,
                            {
                                ...fields,
                                ...(fields.name === undefined ? {} : { name: fields.name.trim() }),
                                ...(fields.description === undefined ? {} : { description: fields.description.trim() }),
                                ...(patched === undefined ? {} : { properties: patched }),
                            },
                            properties !== undefined && patched === undefined
                        );
                    },
                    move: async (before, parent) => await replace(before, { containerId: parent ?? undefined }),
                    setLocked: async (before, locked) => await replace(before, { locked }),
                    bind: async (identity, itemId) => {
                        const owner = await resolve(identity);
                        if (owner !== undefined && owner !== itemId)
                            error('conflict', 'Identity already belongs to another item');
                        await operation(
                            async () =>
                                await identities.updateOne(
                                    { _id: identityKey(identity) },
                                    { $setOnInsert: { identity, itemId } },
                                    { ...opts, upsert: true }
                                )
                        );
                    },
                    createTag: async (tag, id) => {
                        const parent =
                            tag.parentTagId !== undefined && tag.parentTagId !== ''
                                ? await getTag(tag.parentTagId)
                                : undefined;
                        const now = new Date();
                            const name = tag.name.trim();
                        await operation(
                            async () =>
                                await tags.insertOne(
                                    {
                                        _id: id,
                                        name,
                                        parentTagId: tag.parentTagId ?? '',
                                        path: [...(parent?.path ?? []), { _id: id, name }],
                                        createdAt: now,
                                        modifiedAt: now,
                                    },
                                    opts
                                )
                        );
                        return id;
                    },
                };
                const result = await createAgentService(backend)(mutation.request);
                await options.hooks?.beforeCommit?.(requestId);
                try {
                    await session.commitTransaction();
                    await options.hooks?.afterCommit?.(requestId);
                } catch (cause) {
                    if (!label(cause, 'UnknownTransactionCommitResult')) throw cause;
                    transactionState.commitUncertain = true;
                    // Resolve only this original key using majority visibility. Never rerun body
                    // or manufacture another request ID after commit uncertainty.
                    try {
                        const committed = await ledger.findOne(
                            { _id: requestId },
                            { readConcern: { level: 'majority' } }
                        );
                        if (committed?.status === 'completed') return replay(committed, mutation.fingerprint);
                    } catch (resolutionError) {
                        if (resolutionError instanceof AgentError && resolutionError.code === 'conflict')
                            throw resolutionError;
                    }
                    throw new ScopedCommitUnknownError(requestId, mutation.fingerprint, scope);
                }
                return result;
            } catch (cause) {
                if (!transactionState.commitUncertain && session.inTransaction()) await session.abortTransaction();
                if (
                    !transactionState.commitUncertain &&
                    (label(databaseFailure ?? cause, 'TransientTransactionError') ||
                        duplicate(databaseFailure ?? cause))
                ) {
                    if (attempt === MAX_ATTEMPTS) error('resource_busy', 'Transaction conflict retry budget exhausted');
                    await new Promise((resolve) => setTimeout(resolve, CONFLICT_BACKOFF_MS * attempt));
                    continue;
                }
                throw cause;
            } finally {
                await session.endSession();
            }
        }
        return error('resource_busy', 'Transaction retry budget exhausted');
    };
    return { initialize, execute };
};
