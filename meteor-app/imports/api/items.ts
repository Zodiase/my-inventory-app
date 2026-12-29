/**
 * Inventory CRUD and hierarchy rules shared by the UI and server integrations.
 * Optional expected snapshots make integration corrections conditional at the database write.
 */
import { Meteor } from 'meteor/meteor';
import type { Mongo } from 'meteor/mongo';
import { Random } from 'meteor/random';

import { TagsCollection } from '/imports/api/tags';
import type InventoryItem from '/imports/model/InventoryItem';
import type InventorySearchResult from '/imports/model/InventorySearchResult';
import { MAX_ITEM_DESCRIPTION_LENGTH, MAX_ITEM_NAME_LENGTH } from '/imports/model/ItemConstants';
import RecordNotFoundException from '/imports/model/RecordNotFoundException';
import type { SearchFragment } from '/imports/model/SearchFragment';
import type { TracedInventorySearch } from '/imports/model/TracedInventorySearch';
import { InventorySearchUnavailableError, searchInventoryIndex } from '/imports/search/InventorySearchProvider';
import { syncInventorySearchDelete, syncInventorySearchUpsert } from '/imports/search/InventorySearchSync';
import detectCircularReference, { getAncestorChain } from '/imports/utility/circularReference';
import { normalizeDeviceProperties, patchDeviceProperties, type PropertiesPatch } from '/imports/utility/deviceDetails';
import { deviceSearchSelector } from '/imports/utility/deviceSearch';
import createLogger from '/imports/utility/Logger';
import asMeteorMethods from '/imports/utility/MeteorMethods';
import { NamedCollection } from '/imports/utility/NamedCollection';
import type NoId from '/imports/utility/NoId';
import type RecordInput from '/imports/utility/RecordInput';
import { buildSearchQuery } from '/imports/utility/searchQuery';
import { tagIdsIncludingDescendants } from '/imports/utility/tagHierarchy';
// import strictSelector from '/imports/utility/strictSelector'; // Will be used by safely* methods

export type { InventoryItem } from '/imports/model/InventoryItem';

const logger = createLogger(module);
const MAX_CONTAINER_SUBSCRIPTION_IDS = 100;
const SEARCH_CANDIDATE_PAGE_SIZE = 1000;
const SEARCH_TRACE_TTL_MS = 1_800_000;
const MAX_SEARCH_TRACES = 200;
const SEARCH_RUN_ID_LENGTH = 16;
type SearchTraceSummary = Pick<TracedInventorySearch, 'runId' | 'count' | 'resultIds' | 'status'>;
const searchTraces = new Map<string, { recordedAt: number; summary: SearchTraceSummary }>();

const recordSearchTrace = (summary: SearchTraceSummary): void => {
    const now = Date.now();
    for (const [runId, trace] of searchTraces) {
        if (now - trace.recordedAt > SEARCH_TRACE_TTL_MS) searchTraces.delete(runId);
    }
    searchTraces.set(summary.runId, { recordedAt: now, summary });
    while (searchTraces.size > MAX_SEARCH_TRACES) {
        const oldest = searchTraces.keys().next();
        if (oldest.done === true) break;
        searchTraces.delete(oldest.value);
    }
};

/** Retrieve a recent server-owned run summary without retaining query or inventory content. */
export const getSearchTrace = (runId: string): SearchTraceSummary | undefined => {
    if (!/^srch-[A-Za-z0-9]{16}$/u.test(runId)) return undefined;
    const trace = searchTraces.get(runId);
    if (trace === undefined) return undefined;
    if (Date.now() - trace.recordedAt > SEARCH_TRACE_TTL_MS) {
        searchTraces.delete(runId);
        return undefined;
    }
    return trace.summary;
};
const PROPERTY_SEARCH_FIELDS = new Set([
    'serialNumber',
    'make',
    'model',
    'purchaseFrom',
    'purchasePrice',
    'marketValue',
    'condition',
]);

const invalidSearchFragments = (reason: string): never => {
    throw new Meteor.Error('invalid-search-fragments', reason);
};

/** Reject malformed runtime values before the public search methods inspect their fields. */
function validateSearchFragments(value: unknown): asserts value is SearchFragment[] {
    if (!Array.isArray(value)) {
        throw new Meteor.Error('invalid-search-fragments', 'Search fragments must be an array.');
    }
    const fragments: unknown[] = value;

    fragments.forEach((fragment: unknown, index: number) => {
        if (typeof fragment !== 'object' || fragment === null) {
            invalidSearchFragments(`Search fragment ${index} must be an object.`);
        }

        const candidate = fragment as Record<string, unknown>;
        switch (candidate.type) {
            case 'name':
            case 'text':
                if (typeof candidate.value !== 'string') {
                    invalidSearchFragments(`Search fragment ${index} value must be a string.`);
                }
                break;
            case 'tagInclude':
            case 'tagExclude':
                if (!Array.isArray(candidate.tagIds) || candidate.tagIds.some((tagId) => typeof tagId !== 'string')) {
                    invalidSearchFragments(`Search fragment ${index} tagIds must be an array of strings.`);
                }
                break;
            case 'containerType':
                if (candidate.value !== 'all' && candidate.value !== 'containers' && candidate.value !== 'items') {
                    invalidSearchFragments(`Search fragment ${index} has an invalid item type.`);
                }
                break;
            case 'containerScope':
                if (candidate.containerRootId !== null && typeof candidate.containerRootId !== 'string') {
                    invalidSearchFragments(`Search fragment ${index} containerRootId must be a string or null.`);
                }
                break;
            case 'property':
                if (typeof candidate.field !== 'string' || !PROPERTY_SEARCH_FIELDS.has(candidate.field)) {
                    invalidSearchFragments(`Search fragment ${index} has an invalid property field.`);
                }
                if (typeof candidate.value !== 'string' && typeof candidate.value !== 'number') {
                    invalidSearchFragments(`Search fragment ${index} property value must be a string or number.`);
                }
                break;
            default:
                invalidSearchFragments(`Search fragment ${index} has an unsupported type.`);
        }
    });
}

const scheduleSearchSync = (operation: 'upsert' | 'delete', itemId: string): void => {
    const request = operation === 'upsert' ? syncInventorySearchUpsert(itemId) : syncInventorySearchDelete(itemId);
    void request.catch((error: unknown) => {
        logger.warn('Inventory mutation committed but derived search synchronization failed', {
            operation,
            itemId,
            error,
        });
    });
};

export const InventoryItemsCollection = new NamedCollection<InventoryItem>('items');

export const snapshotSelector = (item: InventoryItem): Mongo.Selector<InventoryItem> => ({
    _id: item._id,
    name: item.name,
    description: item.description ?? { $exists: false },
    containerId: item.containerId ?? { $exists: false },
    isContainer: item.isContainer,
    locked: item.locked ?? { $in: [false, undefined] },
    $expr: { $eq: ['$tagIds', { $literal: item.tagIds }] },
    properties: item.properties ?? { $exists: false },
    createdAt: item.createdAt,
    modifiedAt: item.modifiedAt,
});

export const createInventoryItem = async (
    itemInput: RecordInput<InventoryItem>,
    assignedId?: string
): Promise<string> => {
    const { name, description, containerId, isContainer = false, tagIds = [], properties } = itemInput;

    if (typeof name === 'undefined' || name.trim() === '') {
        throw new Error('Item must have a name.');
    }

    // Validate name length
    if (name.length > MAX_ITEM_NAME_LENGTH) {
        throw new Error(`Item name must be ${MAX_ITEM_NAME_LENGTH} characters or less.`);
    }

    // Validate description length if provided
    if (typeof description !== 'undefined' && description.length > MAX_ITEM_DESCRIPTION_LENGTH) {
        throw new Error(`Item description must be ${MAX_ITEM_DESCRIPTION_LENGTH} characters or less.`);
    }

    // Validate containerId if provided
    if (typeof containerId !== 'undefined' && containerId !== '') {
        const parentContainer = await InventoryItemsCollection.findOneAsync({ _id: containerId });

        if (typeof parentContainer === 'undefined') {
            throw new Error('Parent container not found.');
        }

        if (!parentContainer.isContainer) {
            throw new Error('Parent must be a container (isContainer: true).');
        }
    }

    const normalizedProperties = normalizeDeviceProperties(properties);
    const now = new Date();
    const newItem: NoId<InventoryItem> = {
        name: name.trim(),
        description: typeof description !== 'undefined' ? description.trim() : undefined,
        containerId: typeof containerId !== 'undefined' && containerId !== '' ? containerId : undefined,
        isContainer,
        tagIds: [...tagIds], // Create a copy to avoid mutations
        ...(normalizedProperties === undefined ? {} : { properties: normalizedProperties }),
        createdAt: now,
        modifiedAt: now,
    };

    const itemId = await InventoryItemsCollection.insertAsync(
        assignedId === undefined ? newItem : { ...newItem, _id: assignedId }
    );

    logger.log('Item created', { itemId, name: newItem.name, isContainer });
    scheduleSearchSync('upsert', itemId);

    return itemId;
};

/**
 * Update an existing inventory item.
 *
 * @param itemId - ID of the item to update
 * @param updates - Fields to update (partial InventoryItem)
 * @returns Promise resolving to the number of items updated (0 or 1)
 *
 * @remarks
 * This method performs an unconditional update based on itemId only.
 * For optimistic locking (to prevent race conditions), use safelyUpdateInventoryItem instead.
 * containerId changes should use moveItem instead for proper validation.
 */
type ItemUpdate = Partial<Pick<InventoryItem, 'name' | 'description' | 'isContainer' | 'tagIds' | 'properties'>>;
type ItemPatch = Omit<ItemUpdate, 'properties'> & { properties?: PropertiesPatch };

export const updateInventoryItem = async (
    itemId: string,
    updates: ItemUpdate,
    expected?: InventoryItem
): Promise<number> => await updateInventoryItemCore(itemId, updates, expected, false);

/** Agent patches preserve omitted property keys; UI full-replacement semantics stay unchanged. */
export const patchInventoryItem = async (
    itemId: string,
    updates: ItemPatch,
    expected: InventoryItem
): Promise<number> => await updateInventoryItemCore(itemId, updates, expected, true);

const updateInventoryItemCore = async (
    itemId: string,
    updates: ItemPatch,
    expected: InventoryItem | undefined,
    patchProperties: boolean
): Promise<number> => {
    const item = await InventoryItemsCollection.findOneAsync({ _id: itemId });

    if (typeof item === 'undefined') {
        throw new RecordNotFoundException('Item not found', { _id: itemId });
    }

    // Validate updates
    if (typeof updates.name !== 'undefined') {
        if (updates.name.trim() === '') {
            throw new Error('Item name cannot be empty.');
        }
        if (updates.name.length > MAX_ITEM_NAME_LENGTH) {
            throw new Error(`Item name must be ${MAX_ITEM_NAME_LENGTH} characters or less.`);
        }
    }

    if (typeof updates.description !== 'undefined' && updates.description.length > MAX_ITEM_DESCRIPTION_LENGTH) {
        throw new Error(`Item description must be ${MAX_ITEM_DESCRIPTION_LENGTH} characters or less.`);
    }

    // Prepare the update object
    const { properties, ...fields } = updates;
    const updateFields: Partial<InventoryItem> = { ...fields, modifiedAt: new Date() };

    const replacesProperties = Object.hasOwn(updates, 'properties');
    if (replacesProperties) {
        updateFields.properties =
            patchProperties && properties !== undefined
                ? patchDeviceProperties(item.properties, properties)
                : normalizeDeviceProperties(properties);
        if (updateFields.properties === undefined) delete updateFields.properties;
    }

    // Trim string fields
    if (typeof updateFields.name !== 'undefined') {
        updateFields.name = updateFields.name.trim();
    }
    if (typeof updateFields.description !== 'undefined') {
        updateFields.description = updateFields.description.trim();
    }

    const result = await InventoryItemsCollection.updateAsync(
        expected === undefined ? { _id: itemId } : snapshotSelector(expected),
        {
            $set: updateFields,
            ...(replacesProperties && updateFields.properties === undefined ? { $unset: { properties: 1 } } : {}),
        }
    );

    logger.log('Item updated', { itemId, updatedFields: Object.keys(updates), rowsAffected: result });
    if (result === 1) scheduleSearchSync('upsert', itemId);

    return result;
};

/**
 * Safely update an inventory item with optimistic locking.
 *
 * @param item - The current state of the item (must include all CollectionItem fields)
 * @param updates - Fields to update (partial InventoryItem)
 * @returns Promise resolving to the number of items updated (0 if concurrent modification detected, 1 if successful)
 *
 * @remarks
 * Uses strictSelector to ensure the item hasn't been modified since it was read.
 * Returns 0 if the item was modified by another operation (caller should re-read and retry).
 * This is the optimistic locking pattern - useful for preventing race conditions in the UI.
 *
 * @example
 * ```typescript
 * const item = await InventoryItemsCollection.findOneAsync({ _id: itemId });
 * const result = await safelyUpdateInventoryItem(item, { name: 'New Name' });
 * if (result === 0) {
 *   // Item was modified by someone else, refresh and try again
 * }
 * ```
 */
export const safelyUpdateInventoryItem = async (
    _item: InventoryItem,
    _updates: Partial<Pick<InventoryItem, 'name' | 'description' | 'isContainer' | 'tagIds' | 'properties'>>
): Promise<number> => {
    // TODO: Implement optimistic locking version
    // This will use strictSelector(item, ['name', 'isContainer', 'containerId'])
    throw new Error('safelyUpdateInventoryItem not yet implemented');
};

/**
 * Move an item to a different container.
 *
 * @param itemId - ID of the item to move
 * @param targetContainerId - ID of the new parent container (null/undefined for root)
 * @returns Promise resolving to the number of items updated (0 or 1)
 *
 * @remarks
 * This method performs an unconditional move based on itemId only.
 * For optimistic locking (to prevent race conditions), use safelyMoveItem instead.
 * Validates:
 * - Target container exists and has isContainer: true
 * - Move does not create circular reference (item containing itself)
 */
export const moveItem = async (
    itemId: string,
    targetContainerId: string | null | undefined,
    expected?: InventoryItem
): Promise<number> => {
    const item = await InventoryItemsCollection.findOneAsync({ _id: itemId });

    if (typeof item === 'undefined') {
        throw new RecordNotFoundException('Item not found', { _id: itemId });
    }

    if (item.locked === true) throw new Error('Cannot move locked item. Unlock it first.');

    // Normalize empty string and null to undefined
    const normalizedTargetId =
        typeof targetContainerId === 'undefined' || targetContainerId === null || targetContainerId === ''
            ? undefined
            : targetContainerId;

    // Validate target container if specified
    if (typeof normalizedTargetId !== 'undefined') {
        const targetContainer: InventoryItem | undefined = await InventoryItemsCollection.findOneAsync({
            _id: normalizedTargetId,
        });

        if (typeof targetContainer === 'undefined') {
            throw new RecordNotFoundException('Target container not found', { _id: normalizedTargetId });
        }

        if (!targetContainer.isContainer) {
            throw new Error('Target must be a container (isContainer: true).');
        }

        // Check for circular reference
        const wouldCreateCycle = await detectCircularReference(itemId, normalizedTargetId, InventoryItemsCollection);

        if (wouldCreateCycle) {
            throw new Error('Cannot move item: would create circular reference in container hierarchy.');
        }
    }

    // MongoDB doesn't support $set with undefined values
    // Use $unset to remove the field when moving to root, otherwise use $set
    const updateOp =
        typeof normalizedTargetId === 'undefined'
            ? {
                  $unset: { containerId: true as const },
                  $set: { modifiedAt: new Date() },
              }
            : {
                  $set: {
                      containerId: normalizedTargetId,
                      modifiedAt: new Date(),
                  },
              };

    const result = await InventoryItemsCollection.updateAsync(
        expected === undefined ? { _id: itemId } : snapshotSelector(expected),
        updateOp
    );

    logger.log('Item moved', { itemId, from: item.containerId, to: normalizedTargetId, rowsAffected: result });
    if (result === 1) scheduleSearchSync('upsert', itemId);

    return result;
};

/**
 * Safely move an item to a different container with optimistic locking.
 *
 * @param item - The current state of the item (must include all CollectionItem fields)
 * @param targetContainerId - ID of the new parent container (null/undefined for root)
 * @returns Promise resolving to the number of items updated (0 if concurrent modification detected, 1 if successful)
 *
 * @remarks
 * Uses strictSelector to ensure the item hasn't been modified since it was read.
 * Returns 0 if the item was modified by another operation (caller should re-read and retry).
 * This is the optimistic locking pattern - useful for preventing race conditions in the UI.
 *
 * @example
 * ```typescript
 * const item = await InventoryItemsCollection.findOneAsync({ _id: itemId });
 * const result = await safelyMoveItem(item, 'newContainerId');
 * if (result === 0) {
 *   // Item was moved by someone else, refresh and try again
 * }
 * ```
 */
export const safelyMoveItem = async (
    _item: InventoryItem,
    _targetContainerId: string | null | undefined
): Promise<number> => {
    // TODO: Implement optimistic locking version
    // This will use strictSelector(item, ['containerId'])
    throw new Error('safelyMoveItem not yet implemented');
};

/**
 * Delete an inventory item.
 *
 * @param itemId - ID of the item to delete
 * @returns Promise resolving to the number of items deleted (0 or 1)
 *
 * @remarks
 * This method performs an unconditional delete based on itemId only.
 * For optimistic locking (to prevent race conditions), use safelyDeleteInventoryItem instead.
 *
 * For containers (isContainer: true), this method only deletes the container itself.
 * Child items must be handled separately based on the deletion strategy:
 * - Option A: Move children to parent container and tag with "no container"
 * - Option B: Prompt user to select new container for children
 * - Option C: Recursively delete all children (with confirmation)
 *
 * The UI should implement the deletion strategy and handle children before calling this method.
 */
export const deleteInventoryItem = async (itemId: string): Promise<number> => {
    const item = await InventoryItemsCollection.findOneAsync({ _id: itemId });

    if (typeof item === 'undefined') {
        throw new RecordNotFoundException('Item not found', { _id: itemId });
    }

    if (item.locked === true) throw new Error('Cannot delete locked item. Unlock it first.');

    // Check if this is a container with children
    if (item.isContainer) {
        const childCount = await InventoryItemsCollection.find({ containerId: itemId }).countAsync();

        if (childCount > 0) {
            throw new Error(`Cannot delete container with ${childCount} child items. Move or delete children first.`);
        }
    }

    const result = await InventoryItemsCollection.removeAsync({ _id: itemId });

    logger.log('Item deleted', { itemId, name: item.name, isContainer: item.isContainer, rowsAffected: result });
    if (result === 1) scheduleSearchSync('delete', itemId);

    return result;
};

/**
 * Safely delete an inventory item with optimistic locking.
 *
 * @param item - The current state of the item (must include all CollectionItem fields)
 * @returns Promise resolving to the number of items deleted (0 if concurrent modification detected, 1 if successful)
 *
 * @remarks
 * Uses strictSelector to ensure the item hasn't been modified since it was read.
 * Returns 0 if the item was modified by another operation (caller should re-read and retry).
 * This is the optimistic locking pattern - useful for preventing accidental deletion of modified items.
 *
 * Still checks for children if the item is a container.
 *
 * @example
 * ```typescript
 * const item = await InventoryItemsCollection.findOneAsync({ _id: itemId });
 * const result = await safelyDeleteInventoryItem(item);
 * if (result === 0) {
 *   // Item was modified by someone else, refresh and confirm deletion
 * }
 * ```
 */
export const safelyDeleteInventoryItem = async (_item: InventoryItem): Promise<number> => {
    // TODO: Implement optimistic locking version
    // This will use strictSelector(item, ['name', 'isContainer', 'containerId'])
    throw new Error('safelyDeleteInventoryItem not yet implemented');
};

/** Change only the dedicated structural lock state; metadata and contents remain editable. */
export const setInventoryItemLocked = async (itemId: string, locked: boolean): Promise<number> => {
    const item = await InventoryItemsCollection.findOneAsync({ _id: itemId });
    if (typeof item === 'undefined') throw new RecordNotFoundException('Item not found', { _id: itemId });
    const result = await InventoryItemsCollection.updateAsync(
        { _id: itemId },
        { $set: { locked, modifiedAt: new Date() } }
    );
    if (result === 1) scheduleSearchSync('upsert', itemId);
    return result;
};

export const lockInventoryItem = async (itemId: string): Promise<number> => await setInventoryItemLocked(itemId, true);
export const unlockInventoryItem = async (itemId: string): Promise<number> =>
    await setInventoryItemLocked(itemId, false);

/**
 * Get the breadcrumb path for an item (all ancestors from root to item).
 *
 * @param itemId - ID of the item to get path for
 * @returns Promise resolving to array of items in path order (root first, item last)
 *
 * @remarks
 * This is used to display breadcrumb navigation trails showing where an item is located.
 * The array starts with the root container and ends with the requested item.
 *
 * @example
 * ```typescript
 * // Garage > Shelf > Box > Item
 * const path = await getItemPath('item123');
 * // Returns: [Garage, Shelf, Box, Item]
 * ```
 */
export const getItemPath = async (itemId: string): Promise<InventoryItem[]> => {
    const item = await InventoryItemsCollection.findOneAsync({ _id: itemId });

    if (typeof item === 'undefined') {
        throw new RecordNotFoundException('Item not found', { _id: itemId });
    }

    // Get ancestors (returns parent first, root last)
    const ancestors = await getAncestorChain(itemId, InventoryItemsCollection);

    // Reverse to get root first, and append the item itself
    return [...ancestors.reverse(), item];
};

/**
 * Search for items using flexible search fragments.
 *
 * @param fragments - Array of search fragments to combine with AND logic
 * @returns Promise resolving to array of matching items
 *
 * @remarks
 * This method uses the buildSearchQuery utility to convert search fragments
 * into MongoDB queries. Multiple fragments are combined with AND logic.
 *
 * Supported fragment types:
 * - name: Partial, case-insensitive name search
 * - tagInclude: Items must have specified tags
 * - tagExclude: Items must NOT have specified tags
 * - containerType: Filter by container vs item
 * - containerScope: Search within specific container hierarchy
 * - property: Search by custom property values
 *
 * @example
 * ```typescript
 * // Search for laptops with "electronics" tag
 * const results = await searchItems([
 *   { type: 'name', value: 'laptop' },
 *   { type: 'tagInclude', tagIds: ['electronics123'] }
 * ]);
 * ```
 */
export const searchItems = async (fragments: SearchFragment[]): Promise<InventoryItem[]> => {
    validateSearchFragments(fragments);
    if (fragments.some((fragment) => fragment.type === 'text')) {
        throw new Error('Text fragments require ranked searchInventory retrieval');
    }

    const scopeFragments = fragments.filter(
        (fragment) =>
            fragment.type === 'containerScope' && fragment.containerRootId !== null && fragment.containerRootId !== ''
    );
    const nonScopeFragments = fragments.filter((fragment) => fragment.type !== 'containerScope');
    const conditions: Array<Mongo.Selector<InventoryItem>> = [];
    const baseQuery = buildSearchQuery(
        nonScopeFragments,
        nonScopeFragments.some((fragment) => fragment.type === 'tagInclude' || fragment.type === 'tagExclude')
            ? await TagsCollection.find({}, { fields: { parentTagId: 1 } }).fetchAsync()
            : []
    ) as Mongo.Selector<InventoryItem>;

    if (Object.keys(baseQuery).length > 0) {
        conditions.push(baseQuery);
    }

    for (const fragment of scopeFragments) {
        if (fragment.type === 'containerScope' && fragment.containerRootId !== null) {
            const scopedContainerIds = await getContainerScopeIds(fragment.containerRootId);
            conditions.push({ containerId: { $in: scopedContainerIds } });
        }
    }

    const query: Mongo.Selector<InventoryItem> =
        conditions.length === 0 ? {} : conditions.length === 1 ? conditions[0] : { $and: conditions };

    logger.log('Searching items', { fragments, query });

    // Execute query and return results
    return await InventoryItemsCollection.find(query).fetchAsync();
};

/** Run ranked natural-language retrieval and resolve every hit from authoritative MongoDB state. */
export const searchInventory = async (fragments: SearchFragment[]): Promise<InventorySearchResult[]> => {
    validateSearchFragments(fragments);

    const textFragments = fragments.filter(
        (fragment): fragment is Extract<SearchFragment, { type: 'text' }> => fragment.type === 'text'
    );
    const structuredFragments = fragments.filter((fragment) => fragment.type !== 'text');
    const textQuery = textFragments
        .map((fragment) => fragment.value.trim())
        .filter(Boolean)
        .join(' ');
    if (textFragments.length > 0 && textQuery === '') return [];
    const scopeFragments = structuredFragments.filter(
        (fragment) =>
            fragment.type === 'containerScope' && fragment.containerRootId !== null && fragment.containerRootId !== ''
    );
    const nonScopeFragments = structuredFragments.filter((fragment) => fragment.type !== 'containerScope');
    const conditions: Array<Mongo.Selector<InventoryItem>> = [];
    const structuredQuery = buildSearchQuery(
        nonScopeFragments,
        nonScopeFragments.some((fragment) => fragment.type === 'tagInclude' || fragment.type === 'tagExclude')
            ? await TagsCollection.find({}, { fields: { parentTagId: 1 } }).fetchAsync()
            : []
    ) as Mongo.Selector<InventoryItem>;
    if (Object.keys(structuredQuery).length > 0) conditions.push(structuredQuery);
    for (const fragment of scopeFragments) {
        if (fragment.type === 'containerScope' && fragment.containerRootId !== null) {
            conditions.push({ containerId: { $in: await getContainerScopeIds(fragment.containerRootId) } });
        }
    }
    const structuredSelector: Mongo.Selector<InventoryItem> =
        conditions.length === 0 ? {} : conditions.length === 1 ? conditions[0] : { $and: conditions };
    const evidenceById = new Map<string, { score: number; matchedFields: string[] }>();
    let ordered: InventoryItem[] = [];

    if (textQuery === '') {
        ordered = await InventoryItemsCollection.find(structuredSelector, { sort: { _id: 1 } }).fetchAsync();
    } else {
        let offset = 0;
        while (true) {
            const page = await searchInventoryIndex(textQuery, offset, SEARCH_CANDIDATE_PAGE_SIZE);
            if (page.hits.length === 0) break;
            const pageIds = page.hits.map((hit) => hit.id);
            const pageSelector: Mongo.Selector<InventoryItem> =
                Object.keys(structuredSelector).length === 0
                    ? { _id: { $in: pageIds } }
                    : { $and: [structuredSelector, { _id: { $in: pageIds } }] };
            const pageItems = await InventoryItemsCollection.find(pageSelector).fetchAsync();
            const pageItemsById = new Map(pageItems.map((item) => [item._id, item]));
            for (const hit of page.hits) {
                const item = pageItemsById.get(hit.id);
                if (item !== undefined) {
                    ordered.push(item);
                    evidenceById.set(hit.id, { score: hit.score, matchedFields: hit.matchedFields });
                }
            }
            offset += page.hits.length;
            if (offset >= page.estimatedTotalHits) break;
        }
        // Only augment a successful ranked retrieval; dependency failures still fail closed.
        const deviceItems = await InventoryItemsCollection.find(
            {
                $and: [structuredSelector, deviceSearchSelector(textQuery) as Mongo.Selector<InventoryItem>],
            },
            { sort: { _id: 1 } }
        ).fetchAsync();
        const seen = new Set(ordered.map((item) => item._id));
        for (const item of deviceItems) {
            if (seen.has(item._id)) continue;
            seen.add(item._id);
            ordered.push(item);
            evidenceById.set(item._id, { score: 1, matchedFields: ['deviceDetails'] });
        }
    }

    const paths = await getInventoryItemPaths(ordered);
    return ordered.map((item) => {
        const evidence = evidenceById.get(item._id);
        return {
            ...item,
            item,
            path: paths.get(item._id) ?? [item],
            ...(evidence === undefined ? {} : { evidence }),
        };
    });
};

/** Resolve result paths in bounded Mongo batches instead of one ancestor walk per hit. */
const getInventoryItemPaths = async (items: InventoryItem[]): Promise<Map<string, InventoryItem[]>> => {
    const byId = new Map(items.map((item) => [item._id, item]));
    let pending = [...new Set(items.map((item) => item.containerId).filter((id): id is string => id !== undefined))];
    while (pending.length > 0) {
        const parents = await InventoryItemsCollection.find({ _id: { $in: pending } }).fetchAsync();
        for (const parent of parents) byId.set(parent._id, parent);
        pending = [
            ...new Set(
                parents
                    .map((parent) => parent.containerId)
                    .filter((id): id is string => id !== undefined && !byId.has(id))
            ),
        ];
    }

    return new Map(
        items.map((item) => {
            const path = [item];
            const visited = new Set([item._id]);
            let parentId = item.containerId;
            while (parentId !== undefined && !visited.has(parentId)) {
                const parent = byId.get(parentId);
                if (parent === undefined) break;
                path.unshift(parent);
                visited.add(parent._id);
                parentId = parent.containerId;
            }
            return [item._id, path];
        })
    );
};

/** Convert dependency failure into a stable client-visible Meteor error. */
export const searchInventoryMethod = async (fragments: SearchFragment[]): Promise<InventorySearchResult[]> => {
    try {
        return await searchInventory(fragments);
    } catch (error) {
        if (error instanceof InventorySearchUnavailableError) {
            throw new Meteor.Error('search-unavailable', 'The local inventory search service is unavailable.');
        }
        throw error;
    }
};

/** Return a server-originated, opaque run reference with the exact ordered result IDs. */
export const searchInventoryTracedMethod = async (fragments: SearchFragment[]): Promise<TracedInventorySearch> => {
    const runId = `srch-${Random.id(SEARCH_RUN_ID_LENGTH)}`;
    try {
        const results = await searchInventoryMethod(fragments);
        const resultIds = results.map((result) => result.item._id);
        const status = results.length === 0 ? 'empty' : 'success';
        recordSearchTrace({ runId, status, count: results.length, resultIds });
        logger.log('Inventory search run completed', { runId, status, count: results.length, resultIds });
        return { results, runId, count: results.length, resultIds, status };
    } catch (error) {
        const errorCode =
            error instanceof Meteor.Error && error.error === 'search-unavailable'
                ? 'search-unavailable'
                : 'search-failed';
        recordSearchTrace({ runId, status: 'error', count: 0, resultIds: [] });
        logger.warn('Inventory search run failed', { runId, status: 'error', count: 0, resultIds: [], errorCode });
        return { results: [], runId, count: 0, resultIds: [], status: 'error', errorCode };
    }
};

const getContainerScopeIds = async (containerRootId: string): Promise<string[]> => {
    const scopedContainerIds = new Set<string>([containerRootId]);
    let pendingContainerIds = [containerRootId];

    while (pendingContainerIds.length > 0) {
        const childContainers = await InventoryItemsCollection.find({
            containerId: { $in: pendingContainerIds },
            isContainer: true,
        }).fetchAsync();

        pendingContainerIds = childContainers
            .map((container) => container._id)
            .filter((containerId) => !scopedContainerIds.has(containerId));

        pendingContainerIds.forEach((containerId) => scopedContainerIds.add(containerId));
    }

    return Array.from(scopedContainerIds);
};

// Publications (server-side only)
if (Meteor.isServer) {
    /**
     * Publish all items in the inventory.
     *
     * @returns Cursor for all inventory items
     *
     * @remarks
     * This publication is used for the main inventory view and global search.
     * Items are published with all fields for complete data access.
     */
    Meteor.publish('items.all', function publishAllItems() {
        logger.log('Publishing items.all');
        return InventoryItemsCollection.find({});
    });

    /**
     * Publish items within a specific container (direct children only).
     *
     * @param containerId - ID of the parent container (null/undefined for root items)
     * @returns Cursor for items in the specified container
     *
     * @remarks
     * This publication is used for browsing a specific container's contents.
     * Pass null or undefined to get root-level items (no container).
     * Does NOT include descendants in sub-containers (non-recursive).
     */
    Meteor.publish('items.byContainer', function publishItemsByContainer(containerId: string | null | undefined) {
        logger.log('Publishing items.byContainer', { containerId });

        // Normalize containerId (treat null, undefined, and empty string as "no container")
        const normalizedContainerId =
            typeof containerId === 'undefined' || containerId === null || containerId === '' ? undefined : containerId;

        // Include all containers so scoped item views can still build breadcrumbs and parent labels.
        return InventoryItemsCollection.find({
            $or: [{ containerId: normalizedContainerId }, { isContainer: true }],
        });
    });

    /** Publish direct children for logical containers projected into their parent's view. */
    Meteor.publish('items.byContainers', function publishItemsByContainers(containerIds: unknown) {
        if (
            !Array.isArray(containerIds) ||
            containerIds.length > MAX_CONTAINER_SUBSCRIPTION_IDS ||
            containerIds.some((containerId) => typeof containerId !== 'string' || containerId === '')
        ) {
            throw new Meteor.Error('invalid-container-ids', 'Container IDs must be an array of non-empty strings.');
        }

        if (containerIds.length === 0) {
            this.ready();
            return;
        }

        return InventoryItemsCollection.find({ containerId: { $in: containerIds } });
    });

    /**
     * Publish items assigned any selected tag or a descendant tag.
     *
     * @param tagIds - Array of tag IDs to filter by
     * @returns Cursor for items with matching tags
     *
     * @remarks
     * Returns items that have AT LEAST ONE of the selected tags or their descendants.
     * Used for filtering items by tag selection.
     * Empty array returns no items.
     */
    Meteor.publish('items.byTags', async function publishItemsByTags(tagIds: string[]) {
        logger.log('Publishing items.byTags', { tagIds });

        if (!Array.isArray(tagIds) || tagIds.length === 0) {
            this.ready();
            return;
        }

        const matchingTagIds = tagIdsIncludingDescendants(
            tagIds,
            await TagsCollection.find({}, { fields: { parentTagId: 1 } }).fetchAsync()
        );
        return InventoryItemsCollection.find({
            $or: [{ tagIds: { $in: matchingTagIds } }, { isContainer: true }],
        });
    });

    /**
     * Publish a single item by its ID.
     *
     * @param itemId - ID of the item to publish
     * @returns Cursor for the specified item
     */
    Meteor.publish('items.byId', function publishItemById(itemId: string) {
        logger.log('Publishing items.byId', { itemId });

        if (typeof itemId !== 'string' || itemId.trim() === '') {
            this.ready();
            return;
        }

        return InventoryItemsCollection.find({ _id: itemId });
    });
}

export default asMeteorMethods(InventoryItemsCollection, {
    createItem: async (itemInput: RecordInput<InventoryItem>) => await createInventoryItem(itemInput),
    updateItem: updateInventoryItem,
    moveItem,
    deleteItem: deleteInventoryItem,
    lockItem: lockInventoryItem,
    unlockItem: unlockInventoryItem,
    getPath: getItemPath,
    search: searchInventoryMethod,
    searchTraced: searchInventoryTracedMethod,
    getSearchTrace,
});
