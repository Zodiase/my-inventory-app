/** Session-bound business helpers for the isolated v2 experiment only. */
import type { ClientSession, Db, Collection } from 'mongodb';

import { normalizeDeviceProperties, patchDeviceProperties } from '/imports/utility/deviceDetails';

import { AgentError, identityKey, version, type Backend, type Identity, type Item, type Tag } from './service';

const MAX_ANCESTORS = 1000;
function fail(message: string): never {
    throw new AgentError('conflict', message);
}
interface PreparedCollections {
    items: Collection<Item>;
    tags: Collection<Tag>;
    identities: Collection<{ _id: string; identity: Identity; itemId: string }>;
}
export const preparedCollections = (db: Db): PreparedCollections => ({
    items: db.collection<Item>('prepared_items'),
    tags: db.collection<Tag>('prepared_tags'),
    identities: db.collection<{ _id: string; identity: Identity; itemId: string }>('prepared_identities'),
});
export const createPreparedBackend = (
    db: Db,
    session: ClientSession,
    audit: Pick<Backend, 'reserve' | 'complete'>
): Backend => {
    const { items, tags, identities } = preparedCollections(db);
    const opts = { session };
    const get = async (id: string): Promise<Item | undefined> => (await items.findOne({ _id: id }, opts)) ?? undefined;
    const getTag = async (id: string): Promise<Tag | undefined> => (await tags.findOne({ _id: id }, opts)) ?? undefined;
    const bound = async (id: string): Promise<Identity[]> =>
        (await identities.find({ itemId: id }, opts).toArray()).map((x) => x.identity);
    const resolve = async (identity: Identity): Promise<string | undefined> =>
        (await identities.findOne({ _id: identityKey(identity) }, opts))?.itemId;
    const unsupported = async (): Promise<never> => {
        throw new AgentError('invalid_input', 'Mutation-only prototype backend');
    };
    const replace = async (before: Item, changes: Partial<Item>, clearProperties = false): Promise<boolean> => {
        const current = await get(before._id);
        if (current === undefined || version(current) !== version(before)) return false;
        const next = { ...current, ...changes, modifiedAt: new Date() };
        if (clearProperties) delete next.properties;
        if (Object.hasOwn(changes, 'containerId') && changes.containerId === undefined) delete next.containerId;
        return (await items.replaceOne({ _id: before._id }, next, opts)).matchedCount === 1;
    };
    return {
        get,
        getTag,
        identities: bound,
        resolve,
        path: async (id) => {
            const chain: Item[] = [];
            const seen = new Set<string>();
            let current: string | undefined = id;
            while (current !== undefined) {
                if (seen.has(current) || seen.size >= MAX_ANCESTORS) fail('Invalid hierarchy');
                seen.add(current);
                const item = await get(current);
                if (item === undefined) return undefined;
                chain.unshift(item);
                current = item.containerId;
            }
            return chain;
        },
        tags: unsupported,
        taggedItems: unsupported,
        lookupName: unsupported,
        search: unsupported,
        children: unsupported,
        history: unsupported,
        waitForSearchIndex: unsupported,
        event: async () => undefined,
        lock: async () => true,
        unlock: async () => undefined,
        ...audit,
        validate: async (request, before) => {
            if (request.changes?.properties !== undefined)
                patchDeviceProperties(before?.properties, request.changes.properties);
            if (request.op === 'createTag') {
                const tag = request.tag;
                if (tag === undefined) fail('Missing tag');
                const name = tag.name.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                if ((await tags.findOne({ name: { $regex: `^${name}$`, $options: 'i' } }, opts)) !== null)
                    fail('Tag name already exists');
            }
        },
        create: async (item, id) => {
            const properties = normalizeDeviceProperties(item.properties);
            const now = new Date();
            const next: Item = {
                ...item,
                _id: id,
                name: item.name.trim(),
                tagIds: item.tagIds ?? [],
                createdAt: now,
                modifiedAt: now,
            };
            if (item.description !== undefined) next.description = item.description.trim();
            else delete next.description;
            if (item.containerId === undefined) delete next.containerId;
            if (properties === undefined) delete next.properties;
            else next.properties = properties;
            await items.insertOne(next, opts);
            return id;
        },
        update: async (before, changes) => {
            const { properties, ...fields } = changes;
            const patched = properties === undefined ? undefined : patchDeviceProperties(before.properties, properties);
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
            if (owner !== undefined && owner !== itemId) fail('Identity belongs to another item');
            await identities.updateOne(
                { _id: identityKey(identity) },
                { $setOnInsert: { identity, itemId } },
                { ...opts, upsert: true }
            );
        },
        createTag: async (tag, id) => {
            const parent =
                tag.parentTagId !== undefined && tag.parentTagId !== '' ? await getTag(tag.parentTagId) : undefined;
            const now = new Date();
            const name = tag.name.trim();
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
            );
            return id;
        },
    };
};
