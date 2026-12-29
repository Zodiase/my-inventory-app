/** In-memory preparation only. No native constructor, raw bridge, proof or IO port. */
import { types as utilTypes } from 'node:util';

export type Data = Record<string, unknown>;
type Role = 'items' | 'events' | 'locks';
type Stage = 'cas' | 'terminal' | 'readback' | 'delete' | 'owner';
export type Fault =
    | 'none'
    | 'throw'
    | 'unacknowledged'
    | 'malformed'
    | 'concern'
    | 'wrong-readback'
    | 'throw-after-apply'
    | 'zero-match'
    | 'matched-no-modification';
export type Outcome =
    | { state: 'held'; runtimeProof: false }
    | { state: 'denied'; runtimeProof: false }
    | { state: 'uncertain'; runtimeProof: false; stage: Stage }
    | { state: 'observed-memory'; runtimeProof: false; stage: Stage; value: unknown };
interface Call {
    role: Role;
    method: 'updateOne' | 'findOne' | 'deleteOne';
    filter: Data;
    update?: Data;
    options: Data;
}
interface State {
    client: object;
    session: object;
    database: object;
    collections: Record<Role, object>;
    original: Data;
    faults: Partial<Record<Stage, Fault>>;
    item: Data;
    event: Data;
    owner: string | null;
    casMatched: 0 | 1;
    calls: Call[];
    used: Set<string>;
    terminalConfirmed: Map<string, Data>;
}
interface Context {
    original: Data;
    terminal: Data;
    beforeItem: Data;
    requestId: string;
    itemId: string;
    modifiedAt: Date;
    desiredLocked: boolean;
}
const faultSets: Record<Stage, readonly string[]> = {
    cas: [
        'none',
        'throw',
        'concern',
        'unacknowledged',
        'malformed',
        'throw-after-apply',
        'zero-match',
        'matched-no-modification',
    ],
    terminal: ['none', 'throw', 'concern', 'unacknowledged', 'malformed', 'throw-after-apply', 'zero-match'],
    readback: ['none', 'throw', 'concern', 'unacknowledged', 'malformed', 'wrong-readback'],
    delete: ['none', 'throw', 'concern', 'unacknowledged', 'malformed', 'throw-after-apply', 'zero-match'],
    owner: ['none', 'throw', 'concern', 'unacknowledged', 'malformed', 'wrong-readback'],
};
const states = new WeakMap<object, State>();
const sessions = new WeakMap<object, object>();
const clients = new WeakSet<object>();
const databases = new WeakMap<object, object>();
const collections = new WeakMap<object, { client: object; database: object; role: Role }>();
function owned(s: State, role: Role): boolean {
    const c = collections.get(s.collections[role]);
    return (
        clients.has(s.client) &&
        databases.get(s.database) === s.client &&
        c?.client === s.client &&
        c.database === s.database &&
        c.role === role &&
        sessions.get(s.session) === s.client
    );
}
const held: Outcome = Object.freeze({ state: 'held', runtimeProof: false });
const denied: Outcome = Object.freeze({ state: 'denied', runtimeProof: false });
const object = (x: unknown): x is Data =>
    typeof x === 'object' && x !== null && !Array.isArray(x) && Object.getPrototypeOf(x) === Object.prototype;
const text = (x: unknown): x is string => typeof x === 'string' && x.length > 0;
const validDate = (x: unknown): x is Date =>
    x instanceof Date &&
    !utilTypes.isProxy(x) &&
    Object.getPrototypeOf(x) === Date.prototype &&
    Reflect.ownKeys(x).length === 0 &&
    Number.isFinite(Date.prototype.getTime.call(x));
function data(input: unknown): boolean {
    const seen = new Set<object>();
    let budget = 100_000;
    function visit(x: unknown, depth: number): boolean {
        if (--budget < 0 || depth > 64) return false;
        if (x === undefined || x === null || typeof x === 'string' || typeof x === 'boolean') return true;
        if (typeof x === 'number') return Number.isFinite(x);
        if (typeof x === 'object' && x !== null && utilTypes.isProxy(x)) return false;
        if (x instanceof Date) return validDate(x);
        if (Array.isArray(x) && Object.getPrototypeOf(x) !== Array.prototype) return false;
        if (!object(x) && !Array.isArray(x)) return false;
        if (seen.has(x) || Object.getOwnPropertySymbols(x).length) return false;
        seen.add(x);
        const ok = Object.entries(Object.getOwnPropertyDescriptors(x)).every(
            ([key, d]) =>
                (Array.isArray(x) && key === 'length') ||
                (Object.hasOwn(d, 'value') && d.enumerable && visit(d.value, depth + 1))
        );
        seen.delete(x);
        return ok;
    }
    return visit(input, 0);
}
function clone<T>(x: T): T {
    return structuredClone(x);
}
function equal(a: unknown, b: unknown): boolean {
    if (a instanceof Date || b instanceof Date)
        return validDate(a) && validDate(b) && Date.prototype.getTime.call(a) === Date.prototype.getTime.call(b);
    if (a === b) return true;
    if (Array.isArray(a) || Array.isArray(b)) {
        if (!Array.isArray(a) || !Array.isArray(b)) return false;
        // Include length, index presence and admitted extra properties, including nested arrays.
        const keys = Reflect.ownKeys(a);
        return (
            keys.length === Reflect.ownKeys(b).length &&
            keys.every((key) => Object.hasOwn(b, key) && equal(Reflect.get(a, key), Reflect.get(b, key)))
        );
    }
    if (!object(a) || !object(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && equal(a[k], b[k]));
}
function exact(x: Data, keys: string[]): boolean {
    return Object.keys(x).length === keys.length && keys.every((k) => Object.hasOwn(x, k));
}
function result(x: unknown): x is Data {
    return (
        data(x) &&
        object(x) &&
        exact(x, ['acknowledged', 'matchedCount', 'modifiedCount', 'upsertedCount', 'upsertedId']) &&
        x.acknowledged === true &&
        [0, 1].includes(x.matchedCount as number) &&
        [0, 1].includes(x.modifiedCount as number) &&
        Number(x.modifiedCount) <= Number(x.matchedCount) &&
        x.upsertedCount === 0 &&
        x.upsertedId === null
    );
}
function deleteResult(x: unknown): x is Data {
    return (
        data(x) &&
        object(x) &&
        exact(x, ['acknowledged', 'deletedCount']) &&
        x.acknowledged === true &&
        [0, 1].includes(x.deletedCount as number)
    );
}
function writeOptions(s: State): Data {
    return { session: s.session, writeConcern: { w: 'majority', journal: true } };
}
function updateOptions(s: State): Data {
    return { ...writeOptions(s), upsert: false };
}
function readOptions(s: State): Data {
    return { session: s.session, readPreference: 'primary', readConcern: { level: 'majority' } };
}
function context(input: unknown): Context | undefined {
    if (
        !data(input) ||
        !object(input) ||
        !exact(input, ['original', 'terminal', 'beforeItem', 'modifiedAt', 'desiredLocked']) ||
        !object(input.original) ||
        !object(input.terminal) ||
        !object(input.beforeItem) ||
        !validDate(input.modifiedAt) ||
        typeof input.desiredLocked !== 'boolean'
    )
        return;
    const o = input.original,
        t = input.terminal,
        b = input.beforeItem;
    const immutable = ['_id', 'fingerprint', 'journalSequence', 'request', 'before', 'itemId', 'createdAt'];
    const mutable = ['status', 'protocol', 'rejectedAt', 'noWrite', 'terminalHash', 'releaseObservations'];
    if (!exact(t, [...immutable, ...mutable])) return;
    if (!object(o.before) || !equal(o.before.item, b)) return;
    if (
        !text(o._id) ||
        !text(o.itemId) ||
        !text(o.fingerprint) ||
        !Number.isSafeInteger(o.journalSequence) ||
        Number(o.journalSequence) < 1 ||
        o.status !== 'pending' ||
        b._id !== o.itemId
    )
        return;
    for (const field of ['_id', 'fingerprint', 'journalSequence', 'request', 'before', 'itemId', 'createdAt'])
        if (!Object.hasOwn(o, field) || !Object.hasOwn(t, field) || !equal(o[field], t[field])) return;
    if (t.status !== 'no_write_rejected') return;
    return {
        original: clone(o),
        terminal: clone(t),
        beforeItem: clone(b),
        requestId: o._id,
        itemId: o.itemId,
        modifiedAt: clone(input.modifiedAt),
        desiredLocked: input.desiredLocked,
    };
}
// Exact pinned selector expression body, with a local Data signature only.
const snapshotSelector = (item: Data): Data => ({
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
/** Closed fixed-memory fixture seed. No clients, callbacks, URI, credentials or custom constructors accepted. */
export function createMemoryFixture(
    mode: unknown,
    input?: unknown
): { fixture: object; session: object; client: object } | Outcome {
    if (mode !== 'FIXED_MEMORY_TEST_ONLY') return held;
    if (
        !data(input) ||
        !object(input) ||
        !exact(input, ['item', 'event', 'owner', 'casMatched', 'faults']) ||
        !object(input.item) ||
        !object(input.event) ||
        !object(input.faults) ||
        (input.owner !== null && !text(input.owner)) ||
        ![0, 1].includes(input.casMatched as number) ||
        Object.keys(input.faults).some((k) => !['cas', 'terminal', 'readback', 'delete', 'owner'].includes(k)) ||
        Object.entries(input.faults).some(
            ([stage, value]) => typeof value !== 'string' || !faultSets[stage as Stage].includes(value)
        )
    )
        return denied;
    const client = Object.freeze({ kind: 'memory-client' }),
        session = Object.freeze({ kind: 'memory-session' }),
        fixture = Object.freeze({ kind: 'memory-fixture' });
    clients.add(client);
    sessions.set(session, client);
    const database = Object.freeze({ kind: 'memory-db' });
    databases.set(database, client);
    const roleCollections = {} as Record<Role, object>;
    for (const role of ['items', 'events', 'locks'] as const) {
        const collection = Object.freeze({ kind: 'memory-collection', role });
        roleCollections[role] = collection;
        collections.set(collection, { client, database, role });
    }
    states.set(fixture, {
        client,
        session,
        database,
        collections: roleCollections,
        original: clone(input.event),
        faults: clone(input.faults),
        item: clone(input.item),
        event: clone(input.event),
        owner: input.owner,
        casMatched: input.casMatched as 0 | 1,
        calls: [],
        used: new Set(),
        terminalConfirmed: new Map(),
    });
    return Object.freeze({ fixture, session, client });
}
function preserveOptions(options: Data, s: State): Data {
    return { ...clone({ ...options, session: undefined }), session: s.session };
}
// These are the ONLY ports. They are private, fixed functions with no injected callbacks.
async function memoryUpdate(
    s: State,
    role: 'items' | 'events',
    filter: Data,
    update: Data,
    options: Data,
    stage: 'cas' | 'terminal'
): Promise<unknown> {
    s.calls.push({
        role,
        method: 'updateOne',
        filter: clone(filter),
        update: clone(update),
        options: preserveOptions(options, s),
    });
    const fault = s.faults[stage] ?? 'none';
    if (fault === 'throw' || fault === 'concern') throw Error('MOCK-CANARY-ERROR');
    if (fault === 'malformed') return { acknowledged: true, matchedCount: '0', extra: 'MOCK-CANARY-RESULT' };
    if (fault === 'unacknowledged')
        return { acknowledged: false, matchedCount: 0, modifiedCount: 0, upsertedCount: 0, upsertedId: null };
    if (fault === 'matched-no-modification')
        return { acknowledged: true, matchedCount: 1, modifiedCount: 0, upsertedCount: 0, upsertedId: null };
    const matched =
        fault === 'zero-match'
            ? 0
            : role === 'items'
              ? s.casMatched
              : equal(s.event._id, filter._id) &&
                  equal(s.event.fingerprint, filter.fingerprint) &&
                  equal(s.event.journalSequence, filter.journalSequence) &&
                  s.event.status === 'pending'
                ? 1
                : 0;
    if (matched === 1 && object(update.$set)) {
        if (role === 'items') s.item = { ...s.item, ...clone(update.$set) };
        else s.event = { ...s.event, ...clone(update.$set) };
    }
    if (fault === 'throw-after-apply') throw Error('MOCK-CANARY-AFTER-APPLY');
    return { acknowledged: true, matchedCount: matched, modifiedCount: matched, upsertedCount: 0, upsertedId: null };
}
async function memoryRead(
    s: State,
    role: 'items' | 'events' | 'locks',
    filter: Data,
    options: Data,
    stage: 'readback' | 'owner'
): Promise<unknown> {
    s.calls.push({ role, method: 'findOne', filter: clone(filter), options: preserveOptions(options, s) });
    const fault = s.faults[stage] ?? 'none';
    if (fault === 'throw' || fault === 'concern') throw Error('MOCK-CANARY-READ');
    if (fault === 'malformed' || fault === 'unacknowledged') return { invalid: 'MOCK-CANARY-READ' };
    if (fault === 'wrong-readback') return { _id: 'different', requestId: 'different' };
    if (role === 'locks') return s.owner === null ? null : { _id: 'writer', requestId: s.owner };
    return clone(role === 'items' ? s.item : s.event);
}
async function memoryDelete(s: State, filter: Data, options: Data): Promise<unknown> {
    s.calls.push({ role: 'locks', method: 'deleteOne', filter: clone(filter), options: preserveOptions(options, s) });
    const fault = s.faults.delete ?? 'none';
    if (fault === 'throw' || fault === 'concern') throw Error('MOCK-CANARY-DELETE');
    if (fault === 'malformed') return { acknowledged: true, deletedCount: '1', extra: 'MOCK-CANARY-DELETE' };
    if (fault === 'unacknowledged') return { acknowledged: false, deletedCount: 0 };
    const count = fault !== 'zero-match' && s.owner === filter.requestId && filter._id === 'writer' ? 1 : 0;
    if (count === 1) s.owner = null;
    if (fault === 'throw-after-apply') throw Error('MOCK-CANARY-AFTER-DELETE');
    return { acknowledged: true, deletedCount: count };
}
const uncertain = (stage: Stage): Outcome => ({ state: 'uncertain', runtimeProof: false, stage });
const observed = (stage: Stage, value: unknown): Outcome => ({
    state: 'observed-memory',
    runtimeProof: false,
    stage,
    value,
});
export interface MemoryPlumbing {
    state: 'memory-only';
    snapshotCas: (input: unknown) => Promise<Outcome>;
    terminalWriteAndReadback: (input: unknown) => Promise<Outcome>;
    readItem: (input: unknown) => Promise<Outcome>;
    releaseAndObserve: (input: unknown) => Promise<Outcome>;
}
/** Any default/native mode is held BEFORE reading caller properties or building ports. */
export function prepareMemoryPlumbing(mode: unknown, fixture?: unknown, session?: unknown): MemoryPlumbing | Outcome {
    if (mode !== 'FIXED_MEMORY_TEST_ONLY') return held;
    if (typeof fixture !== 'object' || fixture === null || typeof session !== 'object' || session === null)
        return denied;
    const s = states.get(fixture);
    if (
        !s ||
        !clients.has(s.client) ||
        sessions.get(session) !== s.client ||
        session !== s.session ||
        !(['items', 'events', 'locks'] as const).every((role) => owned(s, role))
    )
        return denied;
    function enter(input: unknown, stage: Stage): Context | undefined {
        const c = context(input);
        if (!c || !equal(c.original, s!.original)) return;
        const key = c.requestId + ':' + stage;
        if (s!.used.has(key)) return;
        s!.used.add(key);
        return c;
    }
    return Object.freeze({
        state: 'memory-only',
        async snapshotCas(input: unknown): Promise<Outcome> {
            const c = enter(input, 'cas');
            if (!c) return denied;
            try {
                const raw = await memoryUpdate(
                    s,
                    'items',
                    snapshotSelector(c.beforeItem),
                    { $set: { locked: c.desiredLocked, modifiedAt: c.modifiedAt } },
                    updateOptions(s),
                    'cas'
                );
                return result(raw) ? observed('cas', clone(raw)) : uncertain('cas');
            } catch {
                return uncertain('cas');
            }
        },
        async readItem(input: unknown): Promise<Outcome> {
            const c = enter(input, 'readback');
            if (!c) return denied;
            try {
                const row = await memoryRead(s, 'items', { _id: c.itemId }, readOptions(s), 'readback');
                return object(row) && row._id === c.itemId ? observed('readback', clone(row)) : uncertain('readback');
            } catch {
                return uncertain('readback');
            }
        },
        async terminalWriteAndReadback(input: unknown): Promise<Outcome> {
            const c = enter(input, 'terminal');
            if (!c) return denied;
            try {
                const filter = {
                    _id: c.requestId,
                    status: 'pending',
                    fingerprint: c.original.fingerprint,
                    journalSequence: c.original.journalSequence,
                    request: c.original.request,
                    before: c.original.before,
                    itemId: c.itemId,
                    createdAt: c.original.createdAt,
                };
                const { _id, fingerprint, journalSequence, request, before, itemId, createdAt, ...fields } = c.terminal;
                const raw = await memoryUpdate(s, 'events', filter, { $set: fields }, updateOptions(s), 'terminal');
                if (!result(raw) || raw.matchedCount !== 1) return uncertain('terminal');
                const row = await memoryRead(
                    s,
                    'events',
                    {
                        _id: c.requestId,
                        fingerprint: c.original.fingerprint,
                        journalSequence: c.original.journalSequence,
                    },
                    readOptions(s),
                    'readback'
                );
                if (!equal(row, c.terminal)) return uncertain('terminal');
                s.terminalConfirmed.set(c.requestId, clone(c.terminal));
                return observed('terminal', { raw: clone(raw), readback: clone(row) });
            } catch {
                return uncertain('terminal');
            }
        },
        async releaseAndObserve(input: unknown): Promise<Outcome> {
            const c = context(input);
            if (!c || !equal(c.original, s.original) || !equal(s.terminalConfirmed.get(c.requestId), c.terminal))
                return denied;
            const entered = enter(input, 'delete');
            if (!entered) return denied;
            let raw: unknown;
            let deleteKnown = false;
            try {
                raw = await memoryDelete(s, { _id: 'writer', requestId: c.requestId }, writeOptions(s));
                deleteKnown = deleteResult(raw);
            } catch {
                /* one follow-up observation, never retry delete */
            }
            let row: unknown;
            try {
                row = await memoryRead(s, 'locks', { _id: 'writer' }, readOptions(s), 'owner');
            } catch {
                return uncertain('owner');
            }
            const validOwner =
                row === null ||
                (object(row) && exact(row, ['_id', 'requestId']) && row._id === 'writer' && text(row.requestId));
            if (!deleteKnown || !validOwner) return uncertain('delete');
            if (row !== null && (row as Data).requestId === c.requestId) return uncertain('owner');
            return observed('delete', { raw: clone(raw), owner: row === null ? 'absent' : 'different-request' });
        },
    } as MemoryPlumbing);
}
/** Test-only inspection of fixture-owned synthetic command DATA, never diagnostic logs. */
export function inspectMemoryFixture(fixture: unknown): unknown {
    if (typeof fixture !== 'object' || fixture === null) return denied;
    const s = states.get(fixture);
    if (!s) return denied;
    return {
        calls: s.calls.map((c) => ({
            ...clone({ ...c, options: { ...c.options, session: undefined } }),
            options: { ...clone({ ...c.options, session: undefined }), session: s.session },
        })),
        owner: s.owner,
        item: clone(s.item),
        event: clone(s.event),
    };
}
/** Only fixed-role/count metadata; no selectors, requests, payloads or error text. */
export function memoryMetadata(fixture: unknown): unknown {
    if (typeof fixture !== 'object' || fixture === null) return denied;
    const s = states.get(fixture);
    if (!s) return denied;
    return {
        runtimeProof: false,
        mode: 'fixed-memory',
        calls: s.calls.map((c) => ({ role: c.role, method: c.method })),
        logicalCasCalls: s.calls.filter((c) => c.role === 'items' && c.method === 'updateOne').length,
        internalWireCount: 'UNMEASURED',
    };
}
