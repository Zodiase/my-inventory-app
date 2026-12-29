/**
 * Source-only admission prototype for bd-1fp.1. Not registered by the HTTP service.
 * A transaction-bound adapter must own snapshots, guard writes and ledger writes;
 * pure admission is not a substitute for atomic Mongo persistence.
 */
import {
    AgentError,
    identityKey,
    parseRequest,
    version,
    type Identity,
    type Item,
    type Request,
    type Tag,
} from './service';

export interface ScopedMutation {
    request: Request;
    dependsOnRequestIds: string[];
    fingerprint: string;
}
export interface ResourceClaim {
    key: string;
    mode: 'read' | 'write';
    /** Hash of authoritative state; null means absent. Omitted only for predicate guard keys. */
    expectedVersion?: string | null;
}
export interface ResourceScope {
    schemaVersion: 1;
    claims: ResourceClaim[];
}
export interface ScopeSnapshot {
    getItem: (id: string) => Promise<Item | undefined>;
    getTag: (id: string) => Promise<Tag | undefined>;
    identityOwner: (identity: Identity) => Promise<string | undefined>;
    identities: (itemId: string) => Promise<Identity[]>;
}
export interface AdmissionRecord {
    requestId: string;
    fingerprint: string;
    status: 'pending' | 'completed' | 'indeterminate';
    scope?: unknown;
}
const MAX_DEPENDENCIES = 100;
const MAX_REQUEST_ID = 200;
const MAX_ANCESTORS = 1000;
const RESOURCE_KEY_PARTS = 2;
const mutations = new Set(['create', 'update', 'move', 'lock', 'unlock', 'bindIdentity', 'createTag']);
const fail = (code: string, message: string): never => {
    throw new AgentError(code, message);
};
const required = <T>(value: T | undefined): T => value ?? fail('invalid_input', 'Missing mutation field');
export const resourceKey = (kind: string, id: string): string => JSON.stringify([kind, id]);

/** Strip only the proposed dependency field; existing strict parser rejects caller scopes. */
export const parseScopedMutation = (input: unknown): ScopedMutation => {
    if (typeof input !== 'object' || input === null || Array.isArray(input))
        return fail('invalid_input', 'Expected a mutation object');
    const { dependsOnRequestIds, ...body } = input as Record<string, unknown>;
    const request = parseRequest(body);
    if (!mutations.has(request.op)) return fail('invalid_input', 'Resource admission accepts mutations only');
    if (
        dependsOnRequestIds !== undefined &&
        (!Array.isArray(dependsOnRequestIds) || dependsOnRequestIds.length > MAX_DEPENDENCIES)
    )
        return fail('invalid_input', 'Expected at most 100 dependency request IDs');
    const dependencies = dependsOnRequestIds === undefined ? [] : Array.from(dependsOnRequestIds as unknown[]);
    if (
        dependencies.some(
            (id) => typeof id !== 'string' || id.length === 0 || id.length > MAX_REQUEST_ID || id === request.requestId
        )
    )
        return fail('invalid_input', 'Invalid dependency request ID');
    const unique = [...new Set(dependencies as string[])].sort();
    return {
        request,
        dependsOnRequestIds: unique,
        // Preserve legacy replay fingerprints when no dependencies were declared.
        fingerprint: version(unique.length === 0 ? request : { ...request, dependsOnRequestIds: unique }),
    };
};

/** All resources and preconditions come from this server-held snapshot, never caller lists. */
export const deriveResourceScope = async (
    mutation: ScopedMutation,
    snapshot: ScopeSnapshot
): Promise<ResourceScope> => {
    const r = mutation.request;
    const claims = new Map<string, ResourceClaim>();
    const claim = (kind: string, id: string, mode: ResourceClaim['mode'], state: unknown): void => {
        const key = resourceKey(kind, id);
        const expectedVersion = state === undefined ? null : version(state);
        const prior = claims.get(key);
        if (prior !== undefined && prior.expectedVersion !== expectedVersion)
            fail('conflict', 'Resource changed while deriving scope');
        claims.set(key, { key, mode: prior?.mode === 'write' ? 'write' : mode, expectedVersion });
    };
    const parentChain = async (start: string | undefined, movingId?: string): Promise<void> => {
        const visited = new Set<string>();
        let id = start;
        while (id !== undefined) {
            if (id === movingId || visited.has(id)) fail('invalid_input', 'Circular container hierarchy');
            if (visited.size >= MAX_ANCESTORS) fail('invalid_input', 'Container hierarchy exceeds planning bound');
            visited.add(id);
            const item = await snapshot.getItem(id);
            if (item?.isContainer !== true) fail('invalid_input', 'Container ancestor is missing or invalid');
            claim('item', id, 'read', item);
            id = required(item).containerId;
        }
    };
    const tag = async (id: string): Promise<void> => {
        const value = await snapshot.getTag(id);
        if (value === undefined) fail('invalid_input', 'Assigned tag is missing');
        claim('tag', id, 'read', value);
    };
    const requestId = required(r.requestId);
    const itemId = r.op === 'create' ? `agent-${version(requestId)}` : r.itemId;
    if (r.op === 'createTag') {
        const id = `agent-tag-${version(requestId)}`;
        const existing = await snapshot.getTag(id);
        if (existing !== undefined) fail('conflict', 'Create tag ID already exists');
        claim('tag', id, 'write', undefined);
        const parent = r.tag?.parentTagId ?? '';
        if (parent !== '') await tag(parent);
        // A guard for the parent's sibling-name predicate prevents duplicate-name phantoms.
        // Name existence validation itself still belongs inside the adapter transaction.
        const key = resourceKey('tag-siblings', parent);
        claims.set(key, { key, mode: 'write' });
    } else {
        const id = required(itemId);
        const before = await snapshot.getItem(id);
        if (r.op === 'create') {
            if (before !== undefined) fail('conflict', 'Create item ID already exists');
        } else if (before === undefined || version(before) !== r.expectedVersion) {
            fail('conflict', 'Item version changed or item is missing');
        }
        claim('item', id, r.op === 'bindIdentity' ? 'read' : 'write', before);
        const identities = await snapshot.identities(id);
        claim(
            'item-identities',
            id,
            r.externalIdentity === undefined ? 'read' : 'write',
            [...identities].sort((a, b) => identityKey(a).localeCompare(identityKey(b)))
        );
        if (r.op === 'create') await parentChain(r.item?.containerId);
        if (r.op === 'move') {
            if (before?.locked === true) fail('conflict', 'Item is locked');
            await parentChain(before?.containerId, id);
            await parentChain(r.containerId ?? undefined, id);
        }
        for (const id of r.item?.tagIds ?? r.changes?.tagIds ?? []) await tag(id);
        if (r.externalIdentity !== undefined) {
            const owner = await snapshot.identityOwner(r.externalIdentity);
            if (owner !== undefined && (r.op === 'create' || owner !== id))
                fail('conflict', 'Identity belongs to another item');
            claim('identity', identityKey(r.externalIdentity), 'write', owner);
        }
    }
    return { schemaVersion: 1, claims: [...claims.values()].sort((a, b) => a.key.localeCompare(b.key)) };
};

export const scopesOverlap = (left: ResourceScope, right: ResourceScope): boolean => {
    const claims = new Map(left.claims.map((claim) => [claim.key, claim]));
    return right.claims.some((claim) => {
        const other = claims.get(claim.key);
        return other !== undefined && (other.mode === 'write' || claim.mode === 'write');
    });
};

const isHash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const isResourceClaim = (value: unknown): value is ResourceClaim => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const claim = value as Record<string, unknown>;
    if (
        Object.keys(claim).some((field) => !['key', 'mode', 'expectedVersion'].includes(field)) ||
        typeof claim.key !== 'string' ||
        (claim.mode !== 'read' && claim.mode !== 'write')
    )
        return false;
    let tuple: unknown = null;
    try {
        tuple = JSON.parse(claim.key);
    } catch {
        return false;
    }
    if (!Array.isArray(tuple) || tuple.length !== RESOURCE_KEY_PARTS || JSON.stringify(tuple) !== claim.key)
        return false;
    const [kind, id] = tuple as unknown[];
    if (
        typeof kind !== 'string' ||
        typeof id !== 'string' ||
        id.length > MAX_REQUEST_ID ||
        (id === '' && kind !== 'tag-siblings')
    )
        return false;
    if (kind === 'tag-siblings') return claim.mode === 'write' && !Object.hasOwn(claim, 'expectedVersion');
    if (kind === 'identity')
        return (
            isHash(id) && claim.mode === 'write' && (claim.expectedVersion === null || isHash(claim.expectedVersion))
        );
    if (kind === 'item-identities') return isHash(claim.expectedVersion);
    if (kind === 'item')
        return (
            isHash(claim.expectedVersion) ||
            (claim.mode === 'write' && claim.expectedVersion === null && /^agent-[a-f0-9]{64}$/u.test(id))
        );
    if (kind === 'tag')
        return claim.mode === 'read'
            ? isHash(claim.expectedVersion)
            : claim.expectedVersion === null && /^agent-tag-[a-f0-9]{64}$/u.test(id);
    return false;
};
const isResourceScope = (value: unknown): value is ResourceScope => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const candidate = value as Record<string, unknown>;
    if (
        Object.keys(candidate).some((field) => !['schemaVersion', 'claims'].includes(field)) ||
        candidate.schemaVersion !== 1 ||
        !Array.isArray(candidate.claims) ||
        candidate.claims.length === 0
    )
        return false;
    const keys = new Set<string>();
    return candidate.claims.every((claim: unknown) => {
        if (!isResourceClaim(claim) || keys.has(claim.key)) return false;
        keys.add(claim.key);
        return true;
    });
};

/** Evaluate only a trusted durable ledger snapshot inside the future admission transaction. */
export const assessAdmission = (
    mutation: ScopedMutation,
    scope: ResourceScope,
    records: readonly AdmissionRecord[]
): 'admit' | 'replay' => {
    const previous = records.find((record) => record.requestId === mutation.request.requestId);
    if (previous !== undefined) {
        if (previous.fingerprint !== mutation.fingerprint) fail('conflict', 'Request ID has different content');
        if (previous.status === 'completed') return 'replay';
        return fail('indeterminate', 'Existing request requires reconciliation, not resubmission');
    }
    for (const id of mutation.dependsOnRequestIds) {
        if (records.find((record) => record.requestId === id)?.status !== 'completed')
            fail('dependency_pending', 'A declared dependency is missing or incomplete');
    }
    for (const record of records) {
        if (record.status === 'completed') continue;
        if (!isResourceScope(record.scope))
            return fail('migration_required', 'An unresolved legacy request has no reviewed resource scope');
        if (scopesOverlap(scope, record.scope))
            fail('resource_busy', 'An unresolved request overlaps this resource scope');
    }
    return 'admit';
};
