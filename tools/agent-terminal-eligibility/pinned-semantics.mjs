// Generated from pinned pure exports only; see SEMANTICS_PINS.json.
import { createHash } from 'node:crypto';
/**
 * Validation and canonical storage for optional device identifiers.
 * Shared by forms and write boundaries; explicit API patches preserve other
 * metadata. Identity bindings and physical containment are separate concerns.
 */
export const DEVICE_FIELD_LIMITS = { make: 200, model: 200, serialNumber: 500 };
export const MAX_MAC_ADDRESSES = 32;
export const MAX_MAC_LABEL_LENGTH = 100;
export const DEVICE_SCALARS = ['make', 'model', 'serialNumber'];
export class DeviceDetailsError extends Error {
    field;
    constructor(field, message) {
        super(message);
        this.field = field;
    }
}
export const canonicalMac = (value) => {
    if (!/^(?:[\da-f]{12}|(?:[\da-f]{2}:){5}[\da-f]{2}|(?:[\da-f]{2}-){5}[\da-f]{2}|(?:[\da-f]{4}\.){2}[\da-f]{4})$/iu.test(value.trim()))
        return undefined;
    return value.trim().replace(/[:.-]/gu, '').toUpperCase().match(/.{2}/gu)?.join(':');
};
/** Canonicalize only the four device fields, leaving unrelated properties intact. */
export const normalizeDeviceProperties = (input, allowClears = false) => {
    if (input === undefined)
        return undefined;
    if (typeof input !== 'object' || input === null || Array.isArray(input))
        throw new DeviceDetailsError('properties', 'Properties must be an object.');
    const properties = { ...input };
    for (const field of DEVICE_SCALARS) {
        const value = properties[field];
        if (value === undefined || (allowClears && value === null)) {
            Reflect.deleteProperty(properties, field);
            continue;
        }
        const max = DEVICE_FIELD_LIMITS[field];
        if (typeof value !== 'string' || value.length > max)
            throw new DeviceDetailsError(field, `${field === 'make' ? 'Manufacturer' : field === 'model' ? 'Model' : 'Serial number'} must be text of at most ${max} characters.`);
        if (value.trim() === '')
            Reflect.deleteProperty(properties, field);
        else
            properties[field] = value.trim();
    }
    const macs = properties.macAddresses;
    if (macs === undefined || (allowClears && macs === null))
        delete properties.macAddresses;
    else {
        if (!Array.isArray(macs) || macs.length > MAX_MAC_ADDRESSES)
            throw new DeviceDetailsError('macAddresses', 'Use at most 32 labeled MAC addresses.');
        properties.macAddresses = macs.map((entry, index) => {
            if (typeof entry !== 'object' ||
                entry === null ||
                Array.isArray(entry) ||
                Object.keys(entry).some((key) => !['label', 'address'].includes(key)))
                throw new DeviceDetailsError(`macAddresses.${index}.address`, 'Each MAC address needs an interface label and address.');
            const { label, address } = entry;
            if (typeof label !== 'string' || label.trim() === '' || label.length > MAX_MAC_LABEL_LENGTH)
                throw new DeviceDetailsError(`macAddresses.${index}.label`, 'Enter an interface label of at most 100 characters.');
            const normalized = typeof address === 'string' ? canonicalMac(address) : undefined;
            if (normalized === undefined)
                throw new DeviceDetailsError(`macAddresses.${index}.address`, 'Enter a valid 48-bit MAC address.');
            return { label: label.trim(), address: normalized };
        });
        if (macs.length === 0)
            delete properties.macAddresses;
    }
    return Object.keys(properties).length === 0 ? undefined : properties;
};
export const patchDeviceProperties = (before, patch) => {
    const normalized = normalizeDeviceProperties(patch, true);
    const properties = { ...before, ...normalized };
    for (const field of [...DEVICE_SCALARS, 'macAddresses']) {
        if (Object.hasOwn(patch, field) && normalized?.[field] === undefined)
            Reflect.deleteProperty(properties, field);
    }
    return Object.keys(properties).length === 0 ? undefined : properties;
};
export class AgentError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}
const LIMIT_ID = 200;
const LIMIT_NAME = 500;
const LIMIT_NOTE = 5000;
const LIMIT_REFERENCE = 2000;
const LIMIT_VERSION = 100;
const LIMIT_CHILDREN = 100;
const LIMIT_HIERARCHY = 1000;
const required = (value) => {
    if (value === undefined)
        throw new AgentError('invalid_input', 'Required field is missing');
    return value;
};
const fail = (code, message) => {
    throw new AgentError(code, message);
};
const object = (value) => {
    if (typeof value !== 'object' || value === null || Array.isArray(value))
        return fail('invalid_input', 'Expected an object');
    return value;
};
const keys = (value, allowed) => {
    if (Object.keys(value).some((key) => !allowed.includes(key)))
        fail('invalid_input', 'Unknown input field');
};
const string = (value, field, max = LIMIT_NAME) => {
    if (typeof value !== 'string' || value.trim() === '' || value.length > max)
        fail('invalid_input', `${field} must be a nonempty string of at most ${max} characters`);
};
const optionalDescription = (value) => {
    if (value !== undefined && (typeof value !== 'string' || value.length > LIMIT_NOTE))
        fail('invalid_input', 'description must be a string of at most 5000 characters');
};
const tagIds = (value) => {
    if (!Array.isArray(value) || value.length > LIMIT_CHILDREN)
        fail('invalid_input', 'tagIds must be an array of at most 100 distinct tag IDs');
    for (const id of value)
        string(id, 'tagIds entry', LIMIT_ID);
    if (new Set(value).size !== value.length)
        fail('invalid_input', 'tagIds must not contain duplicates');
};
export const parseRequest = (input) => {
    const r = object(input);
    const mutation = ['create', 'update', 'move', 'lock', 'unlock', 'bindIdentity', 'createTag'].includes(String(r.op));
    const fields = {
        create: ['item', 'externalIdentity'],
        createTag: ['tag'],
        getTag: ['tagId'],
        tags: ['parentTagId', 'name', 'after', 'limit'],
        taggedItems: ['tagId', 'after', 'limit'],
        update: ['itemId', 'expectedVersion', 'changes'],
        move: ['itemId', 'expectedVersion', 'containerId'],
        lock: ['itemId', 'expectedVersion'],
        unlock: ['itemId', 'expectedVersion'],
        bindIdentity: ['itemId', 'expectedVersion', 'externalIdentity'],
        status: ['requestId'],
        get: ['itemId'],
        lookup: ['name', 'externalIdentity'],
        search: ['query', 'after', 'limit', 'journalId'],
        history: ['itemId'],
        children: ['containerId', 'after', 'limit'],
        hierarchy: ['itemId', 'maxNodes'],
    };
    if (typeof r.op !== 'string' || !Object.hasOwn(fields, r.op))
        fail('invalid_input', 'Unknown operation');
    keys(r, ['op', ...(mutation ? ['requestId', 'source', 'note'] : []), ...fields[r.op]]);
    if (r.op === 'status')
        string(r.requestId, 'requestId', LIMIT_ID);
    if (mutation) {
        string(r.requestId, 'requestId', LIMIT_ID);
        const source = object(r.source);
        keys(source, ['system', 'reference']);
        string(source.system, 'source.system', LIMIT_ID);
        string(source.reference, 'source.reference', LIMIT_REFERENCE);
        if (r.note !== undefined)
            string(r.note, 'note', LIMIT_NOTE);
    }
    if (['get', 'history', 'update', 'move', 'lock', 'unlock', 'bindIdentity', 'hierarchy'].includes(String(r.op)))
        string(r.itemId, 'itemId', LIMIT_ID);
    if (['update', 'move', 'bindIdentity', 'lock', 'unlock'].includes(String(r.op)))
        string(r.expectedVersion, 'expectedVersion', LIMIT_VERSION);
    if (r.externalIdentity !== undefined) {
        const identity = object(r.externalIdentity);
        keys(identity, ['namespace', 'value']);
        string(identity.namespace, 'externalIdentity.namespace', LIMIT_ID);
        string(identity.value, 'externalIdentity.value', LIMIT_NAME);
    }
    if (r.op === 'bindIdentity' && r.externalIdentity === undefined)
        fail('invalid_input', 'externalIdentity is required');
    if (r.op === 'create') {
        const item = object(r.item);
        keys(item, ['name', 'description', 'isContainer', 'containerId', 'tagIds', 'properties']);
        if (item.tagIds !== undefined)
            tagIds(item.tagIds);
        string(item.name, 'item.name');
        optionalDescription(item.description);
        if (typeof item.isContainer !== 'boolean')
            fail('invalid_input', 'item.isContainer must be a boolean');
        if (item.containerId !== undefined)
            string(item.containerId, 'item.containerId', LIMIT_ID);
    }
    if (r.op === 'update') {
        const changes = object(r.changes);
        keys(changes, ['name', 'description', 'tagIds', 'properties']);
        if (changes.tagIds !== undefined)
            tagIds(changes.tagIds);
        if (Object.keys(changes).length === 0)
            fail('invalid_input', 'changes cannot be empty');
        if (changes.name !== undefined)
            string(changes.name, 'changes.name');
        optionalDescription(changes.description);
    }
    if (r.op === 'createTag') {
        const tag = object(r.tag);
        keys(tag, ['name', 'parentTagId']);
        string(tag.name, 'tag.name');
        if (tag.parentTagId !== undefined && tag.parentTagId !== '')
            string(tag.parentTagId, 'tag.parentTagId', LIMIT_ID);
    }
    if (['getTag', 'taggedItems'].includes(String(r.op)))
        string(r.tagId, 'tagId', LIMIT_ID);
    if (r.op === 'tags') {
        if (r.parentTagId !== undefined && r.parentTagId !== '')
            string(r.parentTagId, 'parentTagId', LIMIT_ID);
        if (r.name !== undefined)
            string(r.name, 'name');
    }
    if (r.op === 'move' && r.containerId !== null)
        string(r.containerId, 'containerId', LIMIT_ID);
    if (['children', 'tags', 'taggedItems', 'search'].includes(String(r.op))) {
        if (r.op === 'children' && r.containerId !== null)
            string(r.containerId, 'containerId', LIMIT_ID);
        if (r.after !== undefined)
            string(r.after, 'after', LIMIT_ID);
        if (r.limit !== undefined &&
            (typeof r.limit !== 'number' || !Number.isInteger(r.limit) || r.limit < 1 || r.limit > LIMIT_CHILDREN))
            fail('invalid_input', 'limit must be an integer from 1 to 100');
    }
    if (r.op === 'hierarchy' &&
        r.maxNodes !== undefined &&
        (typeof r.maxNodes !== 'number' ||
            !Number.isInteger(r.maxNodes) ||
            r.maxNodes < 1 ||
            r.maxNodes > LIMIT_HIERARCHY))
        fail('invalid_input', 'maxNodes must be an integer from 1 to 1000');
    if (r.op === 'lookup') {
        if ((r.name === undefined) === (r.externalIdentity === undefined))
            fail('invalid_input', 'Specify exactly one lookup selector');
        if (r.name !== undefined)
            string(r.name, 'name');
    }
    if (r.op === 'search') {
        string(r.query, 'query');
        if (r.journalId !== undefined)
            string(r.journalId, 'journalId', LIMIT_ID);
    }
    try {
        if (r.op === 'create')
            normalizeDeviceProperties(r.item.properties);
        if (r.op === 'update')
            normalizeDeviceProperties(r.changes.properties, true);
    }
    catch (error) {
        fail('invalid_input', error instanceof Error ? error.message : 'Invalid device details');
    }
    return r;
};
export const canonical = (value) => {
    if (value instanceof Date)
        return JSON.stringify(value.toISOString());
    if (Array.isArray(value))
        return `[${value.map(canonical).join(',')}]`;
    if (typeof value === 'object' && value !== null)
        return `{${Object.entries(value)
            .filter(([, v]) => v !== undefined)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
            .join(',')}}`;
    return JSON.stringify(value);
};
export const version = (item) => createHash('sha256').update(canonical(item)).digest('hex');
export const identityKey = (identity) => createHash('sha256').update(canonical(identity)).digest('hex');
export const snapshotSelector = (item) => ({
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
