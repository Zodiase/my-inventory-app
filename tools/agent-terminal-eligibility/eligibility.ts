/** Dormant pure stored-data checks. Semantic validity NEVER proves origin/durability. */
import { parseRequest, snapshotSelector, version } from './pinned-semantics.mjs';

type Row = Record<string, unknown>;
export type Eligibility =
    | { eligible: false; reason: 'invalid_stored_terminal' }
    | { eligible: true; kind: 'completed' | 'no_write_rejected'; sequence: number | null };
export interface Prefix {
    through: number;
    blockedAt: number | null;
    reason: 'gap' | 'duplicate' | 'ineligible' | 'malformed_sequence' | 'invalid_input' | null;
}
const mutations = ['create', 'update', 'move', 'lock', 'unlock', 'bindIdentity', 'createTag'];
const own = (x: Row, k: string): boolean => Object.hasOwn(x, k);
const record = (x: unknown): x is Row =>
    typeof x === 'object' &&
    x !== null &&
    !Array.isArray(x) &&
    (Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null);
const date = (x: unknown): x is Date =>
    x instanceof Date &&
    Object.getPrototypeOf(x) === Date.prototype &&
    Reflect.ownKeys(x).length === 0 &&
    Number.isFinite(Date.prototype.getTime.call(x));
const text = (x: unknown): x is string => typeof x === 'string' && x.trim().length > 0;
const digest = (x: unknown): boolean => typeof x === 'string' && /^[a-f0-9]{64}$/u.test(x);
const sequence = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0;
const keys = (x: Row, required: string[], optional: string[] = []): boolean =>
    required.every((k) => own(x, k)) && Object.keys(x).every((k) => [...required, ...optional].includes(k));

// Closed deserialized data only; bounded traversal rejects cycles/getters/symbols,
// nonfinite numbers. Opaque nested data objects retain their own enumerable values; no constructors or serialization methods are called.
function dataTree(input: unknown): boolean {
    let remaining = 100_000;
    const active = new Set<object>();
    function visit(x: unknown, depth: number): boolean {
        if (--remaining < 0 || depth > 64) return false;
        if (x === undefined || x === null || typeof x === 'string' || typeof x === 'boolean') return true;
        if (typeof x === 'number') return Number.isFinite(x);
        if (date(x)) return true;
        if (typeof x !== 'object' || x === null || x instanceof Date) return false;
        if (active.has(x) || Object.getOwnPropertySymbols(x).length > 0) return false;
        active.add(x);
        const descriptors = Object.getOwnPropertyDescriptors(x);
        const ok = Object.entries(descriptors).every(
            ([k, d]) =>
                (Array.isArray(x) && k === 'length') ||
                (Object.hasOwn(d, 'value') && (d.enumerable !== true || visit(d.value, depth + 1)))
        );
        active.delete(x);
        return ok;
    }
    return visit(input, 0);
}
function identities(x: unknown): boolean {
    if (!Array.isArray(x)) return false;
    const seen = new Set<string>();
    return x.every((i: unknown) => {
        if (!record(i) || !keys(i, ['namespace', 'value']) || !text(i.namespace) || !text(i.value)) return false;
        const key = version(i);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}
function itemReadback(x: unknown): x is Row & { item: Row; version: string } {
    if (!record(x) || !keys(x, ['item', 'version', 'externalIdentities']) || !record(x.item)) return false;
    const i = x.item;
    return (
        text(i._id) &&
        text(i.name) &&
        typeof i.isContainer === 'boolean' &&
        date(i.createdAt) &&
        date(i.modifiedAt) &&
        (i.locked === undefined || typeof i.locked === 'boolean') &&
        (i.containerId === undefined || text(i.containerId)) &&
        (i.description === undefined || typeof i.description === 'string') &&
        (i.properties === undefined || record(i.properties)) &&
        Array.isArray(i.tagIds) &&
        i.tagIds.every(text) &&
        new Set(i.tagIds).size === i.tagIds.length &&
        identities(x.externalIdentities) &&
        typeof x.version === 'string' &&
        x.version === version(i)
    );
}
function tagReadback(x: unknown): x is Row & { tag: Row; version: string } {
    if (!record(x) || !keys(x, ['tag', 'version']) || !record(x.tag)) return false;
    const t = x.tag;
    return (
        text(t._id) &&
        text(t.name) &&
        typeof t.parentTagId === 'string' &&
        date(t.createdAt) &&
        date(t.modifiedAt) &&
        Array.isArray(t.path) &&
        t.path.every((p: unknown) => record(p) && keys(p, ['_id', 'name']) && text(p._id) && text(p.name)) &&
        x.version === version(t)
    );
}
function releaseEvidence(e: Row): boolean {
    const rows = e.releaseObservations;
    if (!Array.isArray(rows) || rows.length < 1 || rows.length > 3) return false;
    if (!rows.every((r: unknown) => record(r) && typeof r.kind === 'string')) return false;
    const order = rows.map((r: Row) => r.kind).join(',');
    if (
        !['planned', 'planned,acknowledged', 'planned,owner-observed', 'planned,acknowledged,owner-observed'].includes(
            order
        )
    )
        return false;
    return rows.every((r: unknown) => {
        if (
            !record(r) ||
            !keys(r, ['id', 'kind', 'phase', 'requestId', 'terminalHash', 'attemptOrdinal', 'observedAt', 'fact']) ||
            !record(r.fact)
        )
            return false;
        if (
            r.id !== `${e._id}:release:1:${String(r.kind)}` ||
            r.phase !== 'owned-writer-release' ||
            r.requestId !== e._id ||
            r.terminalHash !== e.terminalHash ||
            r.attemptOrdinal !== 1 ||
            !date(r.observedAt)
        )
            return false;
        if (r.kind === 'planned')
            return keys(r.fact, ['selectorKind']) && r.fact.selectorKind === 'writer-and-request-id';
        if (r.kind === 'acknowledged')
            return keys(r.fact, ['deletedCount']) && [0, 1].includes(r.fact.deletedCount as number);
        return (
            keys(r.fact, ['owner']) &&
            typeof r.fact.owner === 'string' &&
            ['absent', 'different-request', 'same-request'].includes(r.fact.owner)
        );
    });
}
function noWrite(e: Row, r: Row): boolean {
    if (
        !keys(e, [
            '_id',
            'fingerprint',
            'request',
            'protocol',
            'status',
            'journalSequence',
            'createdAt',
            'itemId',
            'before',
            'rejectedAt',
            'noWrite',
            'terminalHash',
            'releaseObservations',
        ]) ||
        e.protocol !== 'agent-event-no-write/v1' ||
        !['lock', 'unlock'].includes(String(r.op)) ||
        !sequence(e.journalSequence) ||
        !date(e.rejectedAt) ||
        !itemReadback(e.before) ||
        !record(e.noWrite)
    )
        return false;
    const b = e.before,
        p = e.noWrite;
    if (e.itemId !== r.itemId || b.item._id !== e.itemId || b.version !== r.expectedVersion) return false;
    if (
        !keys(p, [
            'schema',
            'kind',
            'phase',
            'requestId',
            'fingerprint',
            'itemId',
            'operation',
            'expectedVersion',
            'selectorKind',
            'selectorHash',
            'desiredLocked',
            'attemptOrdinal',
            'acknowledged',
            'matchedCount',
            'upsertedCount',
            'adapterContract',
            'observedAt',
        ])
    )
        return false;
    if (
        p.schema !== 'lock-no-write-proof/v1' ||
        p.kind !== 'acknowledged-zero-match' ||
        p.phase !== 'lock-item-snapshot-cas' ||
        p.requestId !== e._id ||
        p.fingerprint !== e.fingerprint ||
        p.itemId !== e.itemId ||
        p.operation !== r.op ||
        p.expectedVersion !== r.expectedVersion ||
        p.selectorKind !== 'inventory-item-snapshot/v1' ||
        p.selectorHash !== version(snapshotSelector(b.item)) ||
        p.desiredLocked !== (r.op === 'lock') ||
        p.attemptOrdinal !== 1 ||
        p.acknowledged !== true ||
        p.matchedCount !== 0 ||
        p.upsertedCount !== 0 ||
        p.adapterContract !== 'meteor-update-matched/v1' ||
        !date(p.observedAt)
    )
        return false;
    const { terminalHash, releaseObservations: ignored, ...core } = e;
    return terminalHash === version(core) && releaseEvidence(e);
}
function completed(e: Row, r: Row): boolean {
    if (
        !keys(
            e,
            ['_id', 'fingerprint', 'request', 'status', 'createdAt', 'completedAt'],
            ['journalSequence', 'itemId', 'tagId', 'before', 'after', 'afterTag']
        ) ||
        !date(e.completedAt)
    )
        return false;
    if (r.op === 'createTag') {
        return (
            e.before === undefined &&
            e.after === undefined &&
            e.itemId === undefined &&
            tagReadback(e.afterTag) &&
            e.tagId === `agent-tag-${version(e._id)}` &&
            e.afterTag.tag._id === e.tagId
        );
    }
    if (e.tagId !== undefined || e.afterTag !== undefined || !itemReadback(e.after) || e.after.item._id !== e.itemId)
        return false;
    if (r.op === 'create') {
        if (e.before !== undefined || e.itemId !== `agent-${version(e._id)}`) return false;
    } else if (
        !itemReadback(e.before) ||
        e.itemId !== r.itemId ||
        e.before.item._id !== e.itemId ||
        e.before.version !== r.expectedVersion
    )
        return false;
    if (record(r.externalIdentity)) {
        const expected = version(r.externalIdentity);
        if (!(e.after.externalIdentities as Row[]).some((i) => version(i) === expected)) return false;
    }
    return true;
}
/** No brand/factory is returned: eligible data cannot authorize an operation. */
export function storedTerminalEligibility(input: unknown): Eligibility {
    try {
        if (
            !dataTree(input) ||
            !record(input) ||
            !text(input._id) ||
            !digest(input.fingerprint) ||
            !date(input.createdAt)
        )
            throw Error();
        const r = parseRequest(input.request);
        if (!mutations.includes(String(r.op)) || r.requestId !== input._id || version(r) !== input.fingerprint)
            throw Error();
        if (own(input, 'journalSequence') && input.journalSequence !== undefined && !sequence(input.journalSequence))
            throw Error();
        const valid =
            input.status === 'completed'
                ? completed(input, r)
                : input.status === 'no_write_rejected' && noWrite(input, r);
        if (!valid) throw Error();
        return {
            eligible: true,
            kind: input.status as 'completed' | 'no_write_rejected',
            sequence: sequence(input.journalSequence) ? input.journalSequence : null,
        };
    } catch {
        return { eligible: false, reason: 'invalid_stored_terminal' };
    }
}
/** Pure complete-snapshot calculation. The caller must supply a coherent ledger, not a filtered page. */
export function contiguousTerminalPrefix(input: unknown): Prefix {
    if (!Array.isArray(input)) return { through: 0, blockedAt: null, reason: 'invalid_input' };
    const groups = new Map<number, unknown[]>();
    for (const row of input) {
        if (!record(row)) return { through: 0, blockedAt: null, reason: 'invalid_input' };
        const descriptor = Object.getOwnPropertyDescriptor(row, 'journalSequence');
        if (descriptor && !Object.hasOwn(descriptor, 'value'))
            return { through: 0, blockedAt: null, reason: 'invalid_input' };
        if (!own(row, 'journalSequence') || row.journalSequence === undefined) {
            const legacy = storedTerminalEligibility(row);
            if (!legacy.eligible || legacy.kind !== 'completed' || legacy.sequence !== null)
                return { through: 0, blockedAt: null, reason: 'ineligible' };
            continue;
        }
        if (!sequence(row.journalSequence)) return { through: 0, blockedAt: null, reason: 'malformed_sequence' };
        const existing = groups.get(row.journalSequence) ?? [];
        existing.push(row);
        groups.set(row.journalSequence, existing);
    }
    if (!dataTree(input)) return { through: 0, blockedAt: null, reason: 'invalid_input' };
    let through = 0;
    for (const n of [...groups.keys()].sort((a, b) => a - b)) {
        if (n !== through + 1) return { through, blockedAt: through + 1, reason: 'gap' };
        const rows = groups.get(n)!;
        if (rows.length !== 1) return { through, blockedAt: n, reason: 'duplicate' };
        if (!storedTerminalEligibility(rows[0]).eligible) return { through, blockedAt: n, reason: 'ineligible' };
        through = n;
    }
    return { through, blockedAt: null, reason: null };
}
