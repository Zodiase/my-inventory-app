import assert from 'assert';

import { Meteor } from 'meteor/meteor';
import { Random } from 'meteor/random';

import { TagsCollection } from '/imports/api/tags';
import type InventoryItem from '/imports/model/InventoryItem';
import RecordNotFoundException from '/imports/model/RecordNotFoundException';
import type { SearchFragment } from '/imports/model/SearchFragment';
import { registerInventorySearchProvider } from '/imports/search/InventorySearchProvider';
import type NoId from '/imports/utility/NoId';

import {
    InventoryItemsCollection,
    createInventoryItem,
    updateInventoryItem,
    patchInventoryItem,
    moveItem,
    deleteInventoryItem,
    lockInventoryItem,
    unlockInventoryItem,
    getItemPath,
    searchItems,
    searchInventory,
    searchInventoryMethod,
    searchInventoryTracedMethod,
    getSearchTrace,
} from './items';

describe('items', function () {
    const bindEnvironment = Meteor.bindEnvironment.bind(Meteor);

    // Test session tracer for cleanup
    const TracerKey = '_testing';
    const tracer = {
        [TracerKey]: {
            session: Random.id(),
        },
    };

    // Helper to create test items directly in DB
    const createTestItemDirect = async (
        name: string,
        isContainer: boolean,
        containerId?: string,
        extra: Partial<InventoryItem> = {}
    ): Promise<string> => {
        const now = new Date();
        const item: NoId<InventoryItem> & Record<string, unknown> = {
            name,
            isContainer,
            tagIds: [],
            containerId,
            createdAt: now,
            modifiedAt: now,
            ...extra,
            ...tracer,
        };

        return await InventoryItemsCollection.insertAsync(item);
    };

    this.beforeAll(
        bindEnvironment(async () => {
            // Clean up any existing test data
            await InventoryItemsCollection.removeAsync({
                [TracerKey]: { $exists: true },
            });
        })
    );

    this.afterEach(
        bindEnvironment(async () => {
            // Clean up test data after each test
            await InventoryItemsCollection.removeAsync(tracer);
        })
    );

    describe('createInventoryItem', function () {
        it('creates a simple item with only name', async function () {
            const itemId = await createInventoryItem({ name: 'Test Item' });

            const item = await InventoryItemsCollection.findOneAsync({ _id: itemId });
            assert.ok(item);
            assert.strictEqual(item.name, 'Test Item');
            assert.strictEqual(item.isContainer, false);
            assert.deepStrictEqual(item.tagIds, []);
            assert.strictEqual(item.containerId, undefined);
        });

        it('creates a container item', async function () {
            const itemId = await createInventoryItem({ name: 'Box', isContainer: true });

            const item = await InventoryItemsCollection.findOneAsync({ _id: itemId });
            assert.ok(item);
            assert.strictEqual(item.isContainer, true);
        });

        it('creates an item with description', async function () {
            const itemId = await createInventoryItem({
                name: 'Test Item',
                description: 'This is a test description',
            });

            const item = await InventoryItemsCollection.findOneAsync({ _id: itemId });
            assert.ok(item);
            assert.strictEqual(item.description, 'This is a test description');
        });

        it('creates an item inside a container', async function () {
            const containerId = await createTestItemDirect('Container', true);

            const itemId = await createInventoryItem({
                name: 'Item',
                containerId,
            });

            const item = await InventoryItemsCollection.findOneAsync({ _id: itemId });
            assert.ok(item);
            assert.strictEqual(item.containerId, containerId);
        });

        it('creates an item with tags', async function () {
            const itemId = await createInventoryItem({
                name: 'Test Item',
                tagIds: ['tag1', 'tag2'],
            });

            const item = await InventoryItemsCollection.findOneAsync({ _id: itemId });
            assert.ok(item);
            assert.deepStrictEqual(item.tagIds, ['tag1', 'tag2']);
        });

        it('creates an item with properties', async function () {
            const itemId = await createInventoryItem({
                name: 'Laptop',
                properties: {
                    make: 'Apple',
                    model: 'MacBook Pro',
                    serialNumber: '123456',
                },
            });

            const item = await InventoryItemsCollection.findOneAsync({ _id: itemId });
            assert.ok(item);
            assert.strictEqual(item.properties?.make, 'Apple');
            assert.strictEqual(item.properties?.model, 'MacBook Pro');
            assert.strictEqual(item.properties?.serialNumber, '123456');
        });

        it('trims whitespace from name', async function () {
            const itemId = await createInventoryItem({ name: '  Test Item  ' });

            const item = await InventoryItemsCollection.findOneAsync({ _id: itemId });
            assert.ok(item);
            assert.strictEqual(item.name, 'Test Item');
        });

        it('trims whitespace from description', async function () {
            const itemId = await createInventoryItem({
                name: 'Test Item',
                description: '  Test description  ',
            });

            const item = await InventoryItemsCollection.findOneAsync({ _id: itemId });
            assert.ok(item);
            assert.strictEqual(item.description, 'Test description');
        });

        it('throws error when name is undefined', async function () {
            await assert.rejects(async () => await createInventoryItem({ name: undefined }), /must have a name/);
        });

        it('throws error when name is empty string', async function () {
            await assert.rejects(async () => await createInventoryItem({ name: '' }), /must have a name/);
        });

        it('throws error when name is too long', async function () {
            const longName = 'a'.repeat(501);
            await assert.rejects(
                async () => await createInventoryItem({ name: longName }),
                /must be 500 characters or less/
            );
        });

        it('throws error when description is too long', async function () {
            const longDescription = 'a'.repeat(5001);
            await assert.rejects(
                async () => await createInventoryItem({ name: 'Item', description: longDescription }),
                /must be 5000 characters or less/
            );
        });

        it('throws error when parent container does not exist', async function () {
            await assert.rejects(
                async () => await createInventoryItem({ name: 'Item', containerId: 'nonexistent123' }),
                /Parent container not found/
            );
        });

        it('throws error when parent is not a container', async function () {
            const nonContainerId = await createTestItemDirect('Not a container', false);

            await assert.rejects(
                async () => await createInventoryItem({ name: 'Item', containerId: nonContainerId }),
                /Parent must be a container/
            );
        });
    });

    describe('literal device retrieval', function () {
        it('composes parent tags with ranked and literal device matches without duplicates or sibling leakage', async function () {
            const root = Random.id();
            const leaf = Random.id();
            const sibling = Random.id();
            const tagIds = [root, leaf, sibling];
            const now = new Date();
            for (const [_id, parentTagId] of [
                [root, ''],
                [leaf, root],
                [sibling, ''],
            ]) {
                await TagsCollection.insertAsync({
                    _id,
                    parentTagId,
                    name: _id,
                    path: [],
                    createdAt: now,
                    modifiedAt: now,
                });
            }
            const parent = await createTestItemDirect('Physical room', true);
            const extra = { properties: { model: 'Harbor ZX-04', serialNumber: '00001234' } };
            const direct = await createTestItemDirect('Direct', false, parent, { ...extra, tagIds: [root] });
            const deep = await createTestItemDirect('Deep', false, parent, { ...extra, tagIds: [root, leaf] });
            await createTestItemDirect('Sibling', false, parent, { ...extra, tagIds: [sibling] });
            const before = await InventoryItemsCollection.findOneAsync(deep);
            let restore = registerInventorySearchProvider({
                search: async () => ({
                    hits: [{ id: deep, score: 1, matchedFields: ['properties.model'] }],
                    estimatedTotalHits: 1,
                }),
                health: async () => undefined,
            });
            const included: SearchFragment = { type: 'tagInclude', tagIds: [root] };
            try {
                const hits = await searchInventory([{ type: 'text', value: 'arbor' }, included]);
                assert.deepStrictEqual(hits.map((hit) => hit.item._id).sort(), [direct, deep].sort());
                assert.deepStrictEqual(
                    hits.find((hit) => hit.item._id === deep)?.path.map((item) => item._id),
                    [parent, deep]
                );
                assert.deepStrictEqual(await InventoryItemsCollection.findOneAsync(deep), before);
                assert.deepStrictEqual(await searchItems([{ type: 'name', value: 'Harbor' }, included]), []);
                restore();
                restore = registerInventorySearchProvider(undefined);
                await assert.rejects(
                    async () => await searchInventoryMethod([{ type: 'text', value: 'arbor' }, included]),
                    (error: unknown) => error instanceof Meteor.Error && error.error === 'search-unavailable'
                );
            } finally {
                restore();
                await TagsCollection.removeAsync({ _id: { $in: tagIds } });
            }
        });

        it('preserves omitted legacy values exactly while patching or clearing one property', async function () {
            const id = await createTestItemDirect('Legacy metadata', true, undefined, {
                properties: {
                    make: 'Legacy',
                    model: '  original spacing  ',
                    serialNumber: '00001234',
                    fixtureType: 'rack',
                },
            });
            const before = await InventoryItemsCollection.findOneAsync(id);
            assert(before !== undefined);
            assert.strictEqual(await patchInventoryItem(id, { properties: { make: 'New maker' } }, before), 1);
            const patched = await InventoryItemsCollection.findOneAsync(id);
            assert(patched !== undefined);
            assert.deepStrictEqual(patched.properties, { ...before.properties, make: 'New maker' });
            assert.strictEqual(await patchInventoryItem(id, { properties: { model: null } }, patched), 1);
            const cleared = await InventoryItemsCollection.findOneAsync(id);
            assert.deepStrictEqual(cleared?.properties, {
                make: 'New maker',
                serialNumber: '00001234',
                fixtureType: 'rack',
            });
        });

        it('finds metadata substrings and either MAC without inventing assignments or paths', async function () {
            const parent = await createTestItemDirect('Device room', true);
            const id = await createTestItemDirect('Short name', false, parent, {
                properties: {
                    make: 'Harbor',
                    model: 'Harbor ZX-04',
                    serialNumber: '00001234',
                    macAddresses: [
                        { label: 'Ethernet', address: 'AA:BB:CC:DD:EE:FF' },
                        { label: 'Wi-Fi', address: '11:22:33:44:55:66' },
                    ],
                },
            });
            const restore = registerInventorySearchProvider({
                search: async () => ({ hits: [], estimatedTotalHits: 0 }),
                health: async () => {
                    /* Synthetic healthy provider; retrieval is stubbed above. */
                },
            });
            try {
                for (const query of [
                    'arbor',
                    'X-04',
                    '00001234',
                    'aa-bb-cc-dd-ee-ff',
                    '112233445566',
                    'AABB.CCDD.EEFF',
                ]) {
                    const results = await searchInventory([{ type: 'text', value: query }]);
                    assert.deepStrictEqual(
                        results.map((result) => result.item._id),
                        [id]
                    );
                    assert.deepStrictEqual(
                        results[0].path.map((item) => item._id),
                        [parent, id]
                    );
                }
                assert.deepStrictEqual(await searchInventory([{ type: 'text', value: '.*' }]), []);
            } finally {
                restore();
            }
        });
        it('does not return partial identifier hits when ranked search is unavailable', async function () {
            await createTestItemDirect('Unavailable identifier', true, undefined, {
                properties: { model: 'Harbor ZX-04' },
            });
            const restore = registerInventorySearchProvider(undefined);
            try {
                await assert.rejects(
                    async () => await searchInventoryMethod([{ type: 'text', value: 'Harbor' }]),
                    (error: unknown) => error instanceof Meteor.Error && error.error === 'search-unavailable'
                );
            } finally {
                restore();
            }
        });
    });

    describe('ranked inventory search', function () {
        it('rejects malformed runtime fragments with a stable validation error', async function () {
            await assert.rejects(
                async () =>
                    await searchInventory([
                        { type: 'text', value: 42 } as unknown as Extract<SearchFragment, { type: 'text' }>,
                    ]),
                (error: unknown) =>
                    error instanceof Meteor.Error &&
                    error.error === 'invalid-search-fragments' &&
                    (error.reason ?? '').includes('value must be a string')
            );
        });

        it('returns no results for whitespace-only text without querying the search service', async function () {
            await createTestItemDirect('Should not be returned', false);
            let providerCalls = 0;
            const restore = registerInventorySearchProvider({
                health: async () => undefined,
                search: async () => {
                    providerCalls++;
                    return { estimatedTotalHits: 0, hits: [] };
                },
            });

            try {
                assert.deepStrictEqual(await searchInventory([{ type: 'text', value: '   \t  ' }]), []);
                assert.strictEqual(providerCalls, 0);
            } finally {
                restore();
            }
        });

        it('preserves ranked order, match evidence, and authoritative Mongo paths', async function () {
            const roomId = await createTestItemDirect('Laundry room', true);
            const cabinetId = await createTestItemDirect('Cleaning cabinet', true, roomId);
            const shelfId = await createTestItemDirect('Top shelf', true, cabinetId, {
                description: 'Furniture pads and moving pads',
            });
            const restore = registerInventorySearchProvider({
                health: async () => undefined,
                search: async () => ({
                    estimatedTotalHits: 1,
                    hits: [{ id: shelfId, score: 0.94, matchedFields: ['description'] }],
                }),
            });

            try {
                const results = await searchInventory([{ type: 'text', value: 'moving pads' }]);
                assert.strictEqual(results.length, 1);
                assert.strictEqual(results[0].item._id, shelfId);
                assert.deepStrictEqual(
                    results[0].path.map((item) => item.name),
                    ['Laundry room', 'Cleaning cabinet', 'Top shelf']
                );
                assert.deepStrictEqual(results[0].evidence, {
                    score: 0.94,
                    matchedFields: ['description'],
                });
            } finally {
                restore();
            }
        });

        it('pages beyond the first candidate batch before applying structured filters', async function () {
            const matchingId = await createTestItemDirect('Matching container', true);
            const calls: Array<{ offset: number; limit: number }> = [];
            const restore = registerInventorySearchProvider({
                health: async () => undefined,
                search: async (_query, offset, limit) => {
                    calls.push({ offset, limit });
                    if (offset === 0) {
                        return {
                            estimatedTotalHits: 1001,
                            hits: Array.from({ length: 1000 }, (_, index) => ({
                                id: `missing-${index}`,
                                score: 1,
                                matchedFields: ['name'],
                            })),
                        };
                    }
                    return {
                        estimatedTotalHits: 1001,
                        hits: [{ id: matchingId, score: 0.5, matchedFields: ['name'] }],
                    };
                },
            });

            try {
                const results = await searchInventory([
                    { type: 'text', value: 'matching' },
                    { type: 'containerType', value: 'containers' },
                ]);
                assert.deepStrictEqual(
                    results.map((result) => result.item._id),
                    [matchingId]
                );
                assert.deepStrictEqual(calls, [
                    { offset: 0, limit: 1000 },
                    { offset: 1000, limit: 1000 },
                ]);
            } finally {
                restore();
            }
        });

        it('omits stale index hits without failing valid search results', async function () {
            const liveId = await createTestItemDirect('Live result', false);
            const restore = registerInventorySearchProvider({
                health: async () => undefined,
                search: async () => ({
                    estimatedTotalHits: 2,
                    hits: [
                        { id: 'deleted-result', score: 1, matchedFields: ['name'] },
                        { id: liveId, score: 0.9, matchedFields: ['name'] },
                    ],
                }),
            });

            try {
                const results = await searchInventory([{ type: 'text', value: 'result' }]);
                assert.deepStrictEqual(
                    results.map((result) => result.item._id),
                    [liveId]
                );
            } finally {
                restore();
            }
        });

        it('rejects text fragments on the legacy unranked search entry point', async function () {
            await assert.rejects(
                async () => await searchItems([{ type: 'text', value: 'item' }]),
                /require ranked searchInventory/u
            );
        });

        it('reports unavailable search distinctly from zero matches', async function () {
            const restore = registerInventorySearchProvider(undefined);
            try {
                await assert.rejects(
                    async () => await searchInventoryMethod([{ type: 'text', value: 'moving pads' }]),
                    (error: unknown) => error instanceof Meteor.Error && error.error === 'search-unavailable'
                );
            } finally {
                restore();
            }
        });

        it('returns a correlated server trace for ordered results and empty searches', async function () {
            const firstId = await createTestItemDirect('Trace Alpha', false);
            const secondId = await createTestItemDirect('Trace Beta', false);
            const matched = await searchInventoryTracedMethod([{ type: 'name', value: 'Trace' }]);
            assert.match(matched.runId, /^srch-[A-Za-z0-9]{16}$/u);
            assert.strictEqual(matched.status, 'success');
            assert.deepStrictEqual(
                matched.resultIds,
                matched.results.map((result) => result.item._id)
            );
            assert.deepStrictEqual(new Set(matched.resultIds), new Set([firstId, secondId]));
            assert.strictEqual(matched.count, 2);
            assert.deepStrictEqual(getSearchTrace(matched.runId), {
                runId: matched.runId,
                count: matched.count,
                resultIds: matched.resultIds,
                status: matched.status,
            });

            const empty = await searchInventoryTracedMethod([{ type: 'name', value: 'No such trace item' }]);
            assert.strictEqual(empty.status, 'empty');
            assert.strictEqual(empty.count, 0);
            assert.deepStrictEqual(empty.resultIds, []);
            assert.notStrictEqual(empty.runId, matched.runId);
            assert.strictEqual(getSearchTrace('bad-run-id'), undefined);
        });

        it('keeps a server trace on a search dependency failure', async function () {
            const restore = registerInventorySearchProvider(undefined);
            try {
                const failed = await searchInventoryTracedMethod([{ type: 'text', value: 'moving pads' }]);
                assert.strictEqual(failed.status, 'error');
                assert.strictEqual(failed.errorCode, 'search-unavailable');
                assert.deepStrictEqual(failed.results, []);
                assert.deepStrictEqual(getSearchTrace(failed.runId)?.resultIds, []);
            } finally {
                restore();
            }
        });
    });

    describe('updateInventoryItem', function () {
        it('updates item name', async function () {
            const itemId = await createTestItemDirect('Old Name', false);

            const result = await updateInventoryItem(itemId, { name: 'New Name' });

            assert.strictEqual(result, 1);
            const item = await InventoryItemsCollection.findOneAsync({ _id: itemId });
            assert.ok(item);
            assert.strictEqual(item.name, 'New Name');
        });

        it('updates item description', async function () {
            const itemId = await createTestItemDirect('Item', false);

            const result = await updateInventoryItem(itemId, { description: 'New description' });

            assert.strictEqual(result, 1);
            const item = await InventoryItemsCollection.findOneAsync({ _id: itemId });
            assert.ok(item);
            assert.strictEqual(item.description, 'New description');
        });

        it('updates isContainer flag', async function () {
            const itemId = await createTestItemDirect('Item', false);

            const result = await updateInventoryItem(itemId, { isContainer: true });

            assert.strictEqual(result, 1);
            const item = await InventoryItemsCollection.findOneAsync({ _id: itemId });
            assert.ok(item);
            assert.strictEqual(item.isContainer, true);
        });

        it('updates tagIds', async function () {
            const itemId = await createTestItemDirect('Item', false);

            const result = await updateInventoryItem(itemId, { tagIds: ['tag1', 'tag2'] });

            assert.strictEqual(result, 1);
            const item = await InventoryItemsCollection.findOneAsync({ _id: itemId });
            assert.ok(item);
            assert.deepStrictEqual(item.tagIds, ['tag1', 'tag2']);
        });

        it('updates properties', async function () {
            const itemId = await createTestItemDirect('Item', false);

            const result = await updateInventoryItem(itemId, {
                properties: { make: 'Apple', model: 'iPad' },
            });

            assert.strictEqual(result, 1);
            const item = await InventoryItemsCollection.findOneAsync({ _id: itemId });
            assert.ok(item);
            assert.strictEqual(item.properties?.make, 'Apple');
            assert.strictEqual(item.properties?.model, 'iPad');
        });

        it('updates modifiedAt timestamp', async function () {
            const itemId = await createTestItemDirect('Item', false);
            const originalItem = await InventoryItemsCollection.findOneAsync({ _id: itemId });
            assert.ok(originalItem);

            // Wait a bit to ensure timestamp difference
            await new Promise((resolve) => {
                setTimeout(resolve, 10);
            });

            await updateInventoryItem(itemId, { name: 'Updated' });

            const updatedItem = await InventoryItemsCollection.findOneAsync({ _id: itemId });
            assert.ok(updatedItem);
            assert.ok(updatedItem.modifiedAt > originalItem.modifiedAt);
        });

        it('trims whitespace from name', async function () {
            const itemId = await createTestItemDirect('Item', false);

            await updateInventoryItem(itemId, { name: '  Updated Name  ' });

            const item = await InventoryItemsCollection.findOneAsync({ _id: itemId });
            assert.ok(item);
            assert.strictEqual(item.name, 'Updated Name');
        });

        it('trims whitespace from description', async function () {
            const itemId = await createTestItemDirect('Item', false);

            await updateInventoryItem(itemId, { description: '  Updated Description  ' });

            const item = await InventoryItemsCollection.findOneAsync({ _id: itemId });
            assert.ok(item);
            assert.strictEqual(item.description, 'Updated Description');
        });

        it('throws RecordNotFoundException when item does not exist', async function () {
            await assert.rejects(
                async () => await updateInventoryItem('nonexistent123', { name: 'New Name' }),
                RecordNotFoundException
            );
        });

        it('throws error when name is empty', async function () {
            const itemId = await createTestItemDirect('Item', false);

            await assert.rejects(async () => await updateInventoryItem(itemId, { name: '' }), /cannot be empty/);
        });

        it('throws error when name is too long', async function () {
            const itemId = await createTestItemDirect('Item', false);
            const longName = 'a'.repeat(501);

            await assert.rejects(
                async () => await updateInventoryItem(itemId, { name: longName }),
                /must be 500 characters or less/
            );
        });

        it('throws error when description is too long', async function () {
            const itemId = await createTestItemDirect('Item', false);
            const longDescription = 'a'.repeat(5001);

            await assert.rejects(
                async () => await updateInventoryItem(itemId, { description: longDescription }),
                /must be 5000 characters or less/
            );
        });
    });

    describe('moveItem', function () {
        it('prevents moving a locked container until it is unlocked', async function () {
            const parentId = await createTestItemDirect('Parent', true);
            const lockedId = await createTestItemDirect('Locked', true, parentId);
            const targetId = await createTestItemDirect('Target', true);

            await lockInventoryItem(lockedId);
            await assert.rejects(async () => await moveItem(lockedId, targetId), /locked/);
            await unlockInventoryItem(lockedId);
            assert.strictEqual(await moveItem(lockedId, targetId), 1);
        });
        it('moves item to a container', async function () {
            const itemId = await createTestItemDirect('Item', false);
            const containerId = await createTestItemDirect('Container', true);

            const result = await moveItem(itemId, containerId);

            assert.strictEqual(result, 1);
            const item = await InventoryItemsCollection.findOneAsync({ _id: itemId });
            assert.ok(item);
            assert.strictEqual(item.containerId, containerId);
        });

        it('moves item to root (undefined)', async function () {
            const containerId = await createTestItemDirect('Container', true);
            const itemId = await createTestItemDirect('Item', false, containerId);

            const result = await moveItem(itemId, undefined);

            assert.strictEqual(result, 1);
            const item = await InventoryItemsCollection.findOneAsync({ _id: itemId });
            assert.ok(item);
            assert.strictEqual(item.containerId, undefined);
        });

        it('moves item to root (null)', async function () {
            const containerId = await createTestItemDirect('Container', true);
            const itemId = await createTestItemDirect('Item', false, containerId);

            const result = await moveItem(itemId, null);

            assert.strictEqual(result, 1);
            const item = await InventoryItemsCollection.findOneAsync({ _id: itemId });
            assert.ok(item);
            assert.strictEqual(item.containerId, undefined);
        });

        it('moves item to root (empty string)', async function () {
            const containerId = await createTestItemDirect('Container', true);
            const itemId = await createTestItemDirect('Item', false, containerId);

            const result = await moveItem(itemId, '');

            assert.strictEqual(result, 1);
            const item = await InventoryItemsCollection.findOneAsync({ _id: itemId });
            assert.ok(item);
            assert.strictEqual(item.containerId, undefined);
        });

        it('throws RecordNotFoundException when item does not exist', async function () {
            const containerId = await createTestItemDirect('Container', true);

            await assert.rejects(async () => await moveItem('nonexistent123', containerId), RecordNotFoundException);
        });

        it('throws RecordNotFoundException when target container does not exist', async function () {
            const itemId = await createTestItemDirect('Item', false);

            await assert.rejects(async () => await moveItem(itemId, 'nonexistent123'), RecordNotFoundException);
        });

        it('throws error when target is not a container', async function () {
            const itemId = await createTestItemDirect('Item', false);
            const nonContainerId = await createTestItemDirect('Not a container', false);

            await assert.rejects(async () => await moveItem(itemId, nonContainerId), /must be a container/);
        });

        it('throws error when move would create direct circular reference', async function () {
            const containerId = await createTestItemDirect('Container', true);

            await assert.rejects(async () => await moveItem(containerId, containerId), /circular reference/);
        });

        it('throws error when move would create indirect circular reference', async function () {
            // Parent > Child
            const parentId = await createTestItemDirect('Parent', true);
            const childId = await createTestItemDirect('Child', true, parentId);

            // Try to move Parent into Child (would create cycle)
            await assert.rejects(async () => await moveItem(parentId, childId), /circular reference/);
        });

        it('throws error when move would create nested circular reference', async function () {
            // Garage > Shelf > Box
            const garageId = await createTestItemDirect('Garage', true);
            const shelfId = await createTestItemDirect('Shelf', true, garageId);
            const boxId = await createTestItemDirect('Box', true, shelfId);

            // Try to move Garage into Box (would create cycle)
            await assert.rejects(async () => await moveItem(garageId, boxId), /circular reference/);
        });

        it('allows moving child to sibling', async function () {
            // Parent > Child1, Child2
            const parentId = await createTestItemDirect('Parent', true);
            const child1Id = await createTestItemDirect('Child 1', true, parentId);
            const child2Id = await createTestItemDirect('Child 2', true, parentId);

            // Move Child1 into Child2 (no cycle)
            const result = await moveItem(child1Id, child2Id);

            assert.strictEqual(result, 1);
            const item = await InventoryItemsCollection.findOneAsync({ _id: child1Id });
            assert.ok(item);
            assert.strictEqual(item.containerId, child2Id);
        });

        it('updates modifiedAt timestamp', async function () {
            const itemId = await createTestItemDirect('Item', false);
            const containerId = await createTestItemDirect('Container', true);
            const originalItem = await InventoryItemsCollection.findOneAsync({ _id: itemId });
            assert.ok(originalItem);

            // Wait a bit to ensure timestamp difference
            await new Promise((resolve) => {
                setTimeout(resolve, 10);
            });

            await moveItem(itemId, containerId);

            const updatedItem = await InventoryItemsCollection.findOneAsync({ _id: itemId });
            assert.ok(updatedItem);
            assert.ok(updatedItem.modifiedAt > originalItem.modifiedAt);
        });
    });

    describe('deleteInventoryItem', function () {
        it('prevents deleting a locked item', async function () {
            const itemId = await createTestItemDirect('Locked', false);
            await lockInventoryItem(itemId);
            await assert.rejects(async () => await deleteInventoryItem(itemId), /locked/);
        });
        it('deletes a simple item', async function () {
            const itemId = await createTestItemDirect('Item', false);

            const result = await deleteInventoryItem(itemId);

            assert.strictEqual(result, 1);
            const item = await InventoryItemsCollection.findOneAsync({ _id: itemId });
            assert.strictEqual(item, undefined);
        });

        it('deletes an empty container', async function () {
            const containerId = await createTestItemDirect('Empty Container', true);

            const result = await deleteInventoryItem(containerId);

            assert.strictEqual(result, 1);
            const item = await InventoryItemsCollection.findOneAsync({ _id: containerId });
            assert.strictEqual(item, undefined);
        });

        it('throws error when deleting container with children', async function () {
            const containerId = await createTestItemDirect('Container', true);
            await createTestItemDirect('Child Item', false, containerId);

            await assert.rejects(
                async () => await deleteInventoryItem(containerId),
                /Cannot delete container with \d+ child items/
            );
        });

        it('throws RecordNotFoundException when item does not exist', async function () {
            await assert.rejects(async () => await deleteInventoryItem('nonexistent123'), RecordNotFoundException);
        });
    });

    describe('getItemPath', function () {
        it('returns path with single item at root', async function () {
            const itemId = await createTestItemDirect('Root Item', false);

            const path = await getItemPath(itemId);

            assert.strictEqual(path.length, 1);
            assert.strictEqual(path[0]._id, itemId);
            assert.strictEqual(path[0].name, 'Root Item');
        });

        it('returns path with item and parent', async function () {
            const parentId = await createTestItemDirect('Parent', true);
            const itemId = await createTestItemDirect('Item', false, parentId);

            const path = await getItemPath(itemId);

            // [Parent, Item]
            assert.strictEqual(path.length, 2);
            assert.strictEqual(path[0]._id, parentId);
            assert.strictEqual(path[0].name, 'Parent');
            assert.strictEqual(path[1]._id, itemId);
            assert.strictEqual(path[1].name, 'Item');
        });

        it('returns full path for nested hierarchy', async function () {
            // Garage > Shelf > Box > Item
            const garageId = await createTestItemDirect('Garage', true);
            const shelfId = await createTestItemDirect('Shelf', true, garageId);
            const boxId = await createTestItemDirect('Box', true, shelfId);
            const itemId = await createTestItemDirect('Item', false, boxId);

            const path = await getItemPath(itemId);

            // [Garage, Shelf, Box, Item]
            assert.strictEqual(path.length, 4);
            assert.strictEqual(path[0]._id, garageId);
            assert.strictEqual(path[0].name, 'Garage');
            assert.strictEqual(path[1]._id, shelfId);
            assert.strictEqual(path[1].name, 'Shelf');
            assert.strictEqual(path[2]._id, boxId);
            assert.strictEqual(path[2].name, 'Box');
            assert.strictEqual(path[3]._id, itemId);
            assert.strictEqual(path[3].name, 'Item');
        });

        it('throws RecordNotFoundException when item does not exist', async function () {
            await assert.rejects(async () => await getItemPath('nonexistent123'), RecordNotFoundException);
        });
    });
});
