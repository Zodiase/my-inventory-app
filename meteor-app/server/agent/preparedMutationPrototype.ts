/** Durable PREPARE/BEGIN/fence experiment. No production import or public route. */
import { randomUUID } from 'node:crypto';

import type { ClientSession, Db, MongoClient } from 'mongodb';

import { createPreparedBackend } from './preparedMutationBackend';
import {
    deriveResourceScope,
    parseScopedMutation,
    type ResourceClaim,
    type ResourceScope,
    type ScopedMutation,
} from './resourceScope';
import { AgentError, createAgentService, version, type Event, type Response } from './service';

type Phase = 'prepare' | 'begin' | 'domain' | 'fence';
interface Context {
    requestId: string;
    fingerprint: string;
    generation?: number;
    scope?: ResourceScope;
    attemptCorrelation?: string;
}
interface HookView extends Context {
    phase: Phase;
}
interface Hooks {
    beforeCommit?: (view: HookView) => Promise<void>;
    afterCommit?: (view: HookView) => Promise<void>;
    afterPrepare?: (view: Context) => Promise<void>;
    afterBegin?: (view: Context) => Promise<void>;
    afterDomainSnapshot?: (view: Context) => Promise<void>;
    bodyEntered?: (view: Context) => Promise<void>;
    beforeEvidenceAppend?: (kind: string) => Promise<void>;
}
interface Owner {
    requestId: string;
    generation: number;
    mode: 'read' | 'write';
    scopeDigest: string;
}
interface ClaimDocument {
    _id: string;
    protocolVersion: typeof PROTOCOL;
    revision: number;
    owners: Owner[];
}
interface FenceReceipt {
    requestId: string;
    fingerprint: string;
    generation: number;
    previousGeneration: number;
    state: 'fenced';
    proof: 'intent-generation-cas';
}
interface Intent {
    _id: string;
    protocolVersion: typeof PROTOCOL;
    payload: unknown;
    fingerprint: string;
    scope: ResourceScope;
    scopeDigest: string;
    generation: number;
    revision: number;
    state: 'prepared' | 'completed' | 'fenced';
    activeAttempt?: string;
    createdAt: Date;
    terminalAt?: Date;
    receipt?: Response;
    fenceReceipt?: FenceReceipt;
}
interface Ledger extends Event {
    protocolVersion: number;
    admissionFingerprint: string;
    generation: number;
    scopeDigest: string;
    receipt?: Response;
}
interface Attempt {
    _id: string;
    requestId: string;
    generation: number;
    token: string;
    state: 'reserved' | 'completed' | 'fenced';
    createdAt: Date;
}
export interface PreparedView extends Context {
    state: 'prepared' | 'completed' | 'fenced' | 'absent';
    terminal: boolean;
    hasActiveAttempt: boolean;
    receipt?: Response;
    fenceReceipt?: FenceReceipt;
}
const PROTOCOL = 2;
const EVIDENCE_SCHEMA = 1;
const MAX_OBSERVATION = 500;
const EVIDENCE_TIMEOUT_MS = 5000;
type EvidenceKind =
    | 'phase_reserved'
    | 'prepared'
    | 'begin_reserved'
    | 'completed'
    | 'fenced'
    | 'outcome_unknown'
    | 'resolution_observed';
interface Evidence {
    _id: string;
    protocolVersion: number;
    evidenceSchema: number;
    requestId: string;
    fingerprint: string;
    generation: number;
    scopeDigest: string;
    scope: ResourceScope;
    kind: EvidenceKind;
    phase: Phase;
    correlation: string;
    attemptCorrelation?: string;
    observation: string;
    createdAt: Date;
}
const TUPLE_PARTS = 2;
const TAG_COLLATION_STRENGTH = 2;
const MAX_ID = 200;
const MAX_OWNERS = 64;
const MAX_CLAIMS = 2200;
const MAX_TRIES = 3;
const BACKOFF_MS = 25;
const MIN_WIRE = 7;
const DUPLICATE_KEY = 11000;
function fail(code: string, message: string): never {
    throw new AgentError(code, message);
}
const hash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const record = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
const integer = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
const closed = (value: Record<string, unknown>, keys: string[]): boolean =>
    Object.keys(value).every((k) => keys.includes(k));
const validClaim = (value: unknown): value is ResourceClaim => {
    if (
        !record(value) ||
        !closed(value, ['key', 'mode', 'expectedVersion']) ||
        typeof value.key !== 'string' ||
        !['read', 'write'].includes(String(value.mode))
    )
        return false;
    let tuple: unknown = null;
    try {
        tuple = JSON.parse(value.key);
    } catch {
        return false;
    }
    if (!Array.isArray(tuple) || tuple.length !== TUPLE_PARTS || JSON.stringify(tuple) !== value.key) return false;
    const [kind, id] = tuple as unknown[];
    if (
        typeof kind !== 'string' ||
        typeof id !== 'string' ||
        id.length > MAX_ID ||
        (id === '' && kind !== 'tag-siblings')
    )
        return false;
    if (kind === 'tag-siblings') return value.mode === 'write' && !Object.hasOwn(value, 'expectedVersion');
    if (kind === 'identity')
        return hash(id) && value.mode === 'write' && (value.expectedVersion === null || hash(value.expectedVersion));
    if (kind === 'item-identities') return hash(value.expectedVersion);
    if (kind === 'item')
        return (
            hash(value.expectedVersion) ||
            (value.mode === 'write' && value.expectedVersion === null && /^agent-[a-f0-9]{64}$/u.test(id))
        );
    if (kind === 'tag')
        return value.mode === 'read'
            ? hash(value.expectedVersion)
            : value.expectedVersion === null && /^agent-tag-[a-f0-9]{64}$/u.test(id);
    return false;
};
const validScope = (value: unknown): value is ResourceScope =>
    record(value) &&
    closed(value, ['schemaVersion', 'claims']) &&
    value.schemaVersion === 1 &&
    Array.isArray(value.claims) &&
    value.claims.length > 0 &&
    value.claims.length <= MAX_CLAIMS &&
    value.claims.every(validClaim) &&
    new Set(value.claims.map((x) => x.key)).size === value.claims.length;
const clean = <T>(input: T): T => {
    if (input instanceof Date) return input;
    if (Array.isArray(input)) return input.map(clean) as T;
    if (record(input))
        return Object.fromEntries(
            Object.entries(input)
                .filter(([, v]) => v !== undefined)
                .map(([k, v]) => [k, clean(v)])
        ) as T;
    return input;
};
const normalizeScope = (scope: ResourceScope): ResourceScope => ({
    schemaVersion: 1,
    claims: [...scope.claims].sort((a, b) => a.key.localeCompare(b.key)),
});
const context = (mutation: ScopedMutation): Context => ({
    requestId: mutation.request.requestId ?? fail('invalid_input', 'Missing original request ID'),
    fingerprint: mutation.fingerprint,
});
const validateIntent = (input: unknown): Intent => {
    if (
        !record(input) ||
        !closed(input, [
            '_id',
            'protocolVersion',
            'payload',
            'fingerprint',
            'scope',
            'scopeDigest',
            'generation',
            'revision',
            'state',
            'activeAttempt',
            'createdAt',
            'terminalAt',
            'receipt',
            'fenceReceipt',
        ]) ||
        input.protocolVersion !== PROTOCOL ||
        !validScope(input.scope) ||
        !hash(input.fingerprint) ||
        input.scopeDigest !== version(normalizeScope(input.scope)) ||
        !integer(input.generation) ||
        !integer(input.revision) ||
        !['prepared', 'completed', 'fenced'].includes(String(input.state)) ||
        !(input.createdAt instanceof Date) ||
        (input.activeAttempt !== undefined &&
            (typeof input.activeAttempt !== 'string' || input.activeAttempt.length === 0))
    )
        return fail('migration_required', 'Unreviewed durable intent schema');
    const parsed = parseScopedMutation(input.payload);
    if (parsed.request.requestId !== input._id || parsed.fingerprint !== input.fingerprint)
        fail('migration_required', 'Intent key/fingerprint does not match immutable payload');
    if (
        input.state === 'completed' &&
        (!record(input.receipt) || input.receipt.ok !== true || !record(input.receipt.result))
    )
        fail('migration_required', 'Completed intent lacks receipt');
    if (
        input.state === 'fenced' &&
        (!record(input.fenceReceipt) ||
            input.fenceReceipt.requestId !== input._id ||
            input.fenceReceipt.fingerprint !== input.fingerprint ||
            input.fenceReceipt.generation !== input.generation ||
            input.fenceReceipt.previousGeneration !== input.generation - 1 ||
            input.fenceReceipt.proof !== 'intent-generation-cas')
    )
        fail('migration_required', 'Fenced intent lacks positive receipt');
    return input as unknown as Intent;
};
const validateGuard = (input: unknown): ClaimDocument => {
    if (
        !record(input) ||
        !closed(input, ['_id', 'protocolVersion', 'revision', 'owners']) ||
        input.protocolVersion !== PROTOCOL ||
        typeof input._id !== 'string' ||
        !integer(input.revision) ||
        !Array.isArray(input.owners) ||
        input.owners.length > MAX_OWNERS
    )
        fail('migration_required', 'Unreviewed claim document');
    const ids = new Set<string>();
    for (const value of input.owners as unknown[]) {
        if (
            !record(value) ||
            !closed(value, ['requestId', 'generation', 'mode', 'scopeDigest']) ||
            typeof value.requestId !== 'string' ||
            value.requestId.length === 0 ||
            value.requestId.length > MAX_ID ||
            !integer(value.generation) ||
            !['read', 'write'].includes(String(value.mode)) ||
            !hash(value.scopeDigest) ||
            ids.has(value.requestId)
        )
            fail('migration_required', 'Unreviewed claim owner');
        ids.add(value.requestId);
    }
    return input as unknown as ClaimDocument;
};
export class PreparedOutcomeUnknown extends AgentError {
    readonly evidence: Context & { phase: Phase; phaseCorrelation?: string; auditPersistence: 'confirmed' | 'failed' };
    constructor(
        phase: Phase,
        ctx: Context,
        phaseCorrelation?: string,
        auditPersistence: 'confirmed' | 'failed' = 'confirmed'
    ) {
        super(
            'indeterminate',
            'Retain the original key and durable outcome evidence; do not rerun the body or use a new request ID'
        );
        this.evidence = { ...ctx, phase, phaseCorrelation, auditPersistence };
    }
}
const hasLabel = (value: unknown, name: string): boolean =>
    record(value) &&
    typeof value.hasErrorLabel === 'function' &&
    (value as { hasErrorLabel: (label: string) => unknown }).hasErrorLabel(name) === true;
const duplicate = (value: unknown): boolean => record(value) && value.code === DUPLICATE_KEY;

export interface PreparedMutationPrototype {
    initialize: () => Promise<void>;
    prepare: (input: unknown) => Promise<PreparedView>;
    execute: (input: unknown) => Promise<Response>;
    fence: (input: unknown) => Promise<PreparedView>;
    inspect: (input: unknown) => Promise<PreparedView>;
}
export const createPreparedMutationPrototype = (
    client: MongoClient,
    db: Db,
    options: { isolatedParticipants: boolean; hooks?: Hooks }
): PreparedMutationPrototype => {
    const intents = db.collection<Intent>('prepared_intents');
    const claims = db.collection<ClaimDocument>('prepared_claims');
    const ledger = db.collection<Ledger>('prepared_requests');
    const attempts = db.collection<Attempt>('prepared_attempts');
    const evidence = db.collection<Evidence>('prepared_evidence');
    const outbox = db.collection<{
        _id: string;
        protocolVersion: typeof PROTOCOL;
        state: 'pending';
        itemId?: string;
        tagId?: string;
    }>('prepared_outbox');
    const capability = db.collection<{
        _id: string;
        protocolVersion: number;
        isolatedParticipants: boolean;
        evidenceSchema: number;
    }>('prepared_capability');
    const names = [
        'prepared_items',
        'prepared_tags',
        'prepared_identities',
        'prepared_intents',
        'prepared_claims',
        'prepared_requests',
        'prepared_attempts',
        'prepared_outbox',
        'prepared_capability',
        'prepared_evidence',
    ];
    const namespace = (): void => {
        if (!db.databaseName.startsWith('inventory_prepared_prototype_') || !options.isolatedParticipants)
            fail('compatibility_required', 'Isolated version2 participating-writer namespace required');
    };
    const gate = async (session?: ClientSession): Promise<void> => {
        namespace();
        const cap = await capability.findOne({ _id: 'protocol' }, { session });
        if (
            cap?.protocolVersion !== PROTOCOL ||
            !cap.isolatedParticipants ||
            cap.evidenceSchema !== EVIDENCE_SCHEMA ||
            !closed({ ...cap }, ['_id', 'protocolVersion', 'isolatedParticipants', 'evidenceSchema'])
        )
            fail('compatibility_required', 'Version2 capability marker required');
    };
    const initialize = async (): Promise<void> => {
        namespace();
        const hello: Record<string, unknown> = await db.admin().command({ isMaster: 1 });
        if (
            typeof hello.setName !== 'string' ||
            typeof hello.logicalSessionTimeoutMinutes !== 'number' ||
            typeof hello.maxWireVersion !== 'number' ||
            hello.maxWireVersion < MIN_WIRE
        )
            fail('transactions_required', 'Replica-set transaction capability required');
        const cap = await capability.findOne({ _id: 'protocol' });
        if (cap !== null) await gate();
        if (cap === null) {
            for (const collection of await db.listCollections().toArray())
                if ((await db.collection(collection.name).countDocuments({})) > 0)
                    fail('migration_required', 'Nonempty unversioned prototype namespace');
        }
        for (const name of names) if (!(await db.listCollections({ name }).hasNext())) await db.createCollection(name);
        await db
            .collection('prepared_tags')
            .createIndex({ name: 1 }, { unique: true, collation: { locale: 'en', strength: TAG_COLLATION_STRENGTH } });
        if (cap === null) {
            try {
                await capability.insertOne(
                    {
                        _id: 'protocol',
                        protocolVersion: PROTOCOL,
                        isolatedParticipants: true,
                        evidenceSchema: EVIDENCE_SCHEMA,
                    },
                    { writeConcern: { w: 'majority' } }
                );
            } catch (cause) {
                if (!duplicate(cause)) throw cause;
            }
        }
        await gate();
    };
    const eventId = (ctx: Context, kind: EvidenceKind, correlation: string): string =>
        JSON.stringify([ctx.requestId, ctx.generation, kind, correlation]);
    const atomicEvidenceShape = (row: Evidence): boolean => {
        switch (row.kind) {
            case 'prepared':
                return (
                    row.phase === 'prepare' && row.correlation === 'prepared' && row.attemptCorrelation === undefined
                );
            case 'begin_reserved':
                return row.phase === 'begin' && row.correlation === 'begin' && hash(row.attemptCorrelation);
            case 'completed':
                return row.phase === 'domain' && row.correlation === 'completed' && hash(row.attemptCorrelation);
            case 'fenced':
                return (
                    row.phase === 'fence' &&
                    row.correlation === 'fenced' &&
                    (row.attemptCorrelation === undefined || hash(row.attemptCorrelation))
                );
            default:
                return true; // Observational events retain their phase-specific dynamic correlations.
        }
    };
    const validEvidence = (row: Evidence): boolean =>
        closed({ ...row }, [
            '_id',
            'protocolVersion',
            'evidenceSchema',
            'requestId',
            'fingerprint',
            'generation',
            'scopeDigest',
            'scope',
            'kind',
            'phase',
            'correlation',
            'attemptCorrelation',
            'observation',
            'createdAt',
        ]) &&
        row.protocolVersion === PROTOCOL &&
        row.evidenceSchema === EVIDENCE_SCHEMA &&
        typeof row.requestId === 'string' &&
        row.requestId.length > 0 &&
        row.requestId.length <= MAX_ID &&
        hash(row.fingerprint) &&
        integer(row.generation) &&
        validScope(row.scope) &&
        row.scopeDigest === version(normalizeScope(row.scope)) &&
        [
            'phase_reserved',
            'prepared',
            'begin_reserved',
            'completed',
            'fenced',
            'outcome_unknown',
            'resolution_observed',
        ].includes(row.kind) &&
        ['prepare', 'begin', 'domain', 'fence'].includes(row.phase) &&
        typeof row.correlation === 'string' &&
        row.correlation.length > 0 &&
        row.correlation.length <= MAX_ID &&
        (row.attemptCorrelation === undefined || hash(row.attemptCorrelation)) &&
        typeof row.observation === 'string' &&
        row.observation.length > 0 &&
        row.observation.length <= MAX_OBSERVATION &&
        row.createdAt instanceof Date &&
        Number.isFinite(row.createdAt.getTime()) &&
        atomicEvidenceShape(row) &&
        row._id ===
            eventId(
                { requestId: row.requestId, fingerprint: row.fingerprint, generation: row.generation },
                row.kind,
                row.correlation
            );
    const appendEvidence = async (
        ctx: Context,
        phase: Phase,
        entry: { kind: EvidenceKind; correlation: string; observation: string },
        session?: ClientSession
    ): Promise<void> => {
        const { kind, correlation, observation } = entry;
        if (ctx.scope === undefined || ctx.generation === undefined)
            fail('audit_unavailable', 'Evidence requires authoritative scope and generation');
        const row: Evidence = clean({
            _id: eventId(ctx, kind, correlation),
            protocolVersion: PROTOCOL,
            evidenceSchema: EVIDENCE_SCHEMA,
            requestId: ctx.requestId,
            fingerprint: ctx.fingerprint,
            generation: ctx.generation,
            scopeDigest: version(normalizeScope(ctx.scope)),
            scope: ctx.scope,
            kind,
            phase,
            correlation,
            attemptCorrelation: ctx.attemptCorrelation,
            observation,
            createdAt: new Date(),
        });
        await options.hooks?.beforeEvidenceAppend?.(kind);
        // Outside a transaction only: exact duplicate is idempotent, never an update/upsert.
        if (session === undefined) {
            const existing = await evidence.findOne({ _id: row._id }, { readConcern: { level: 'majority' } });
            if (existing !== null) {
                if (
                    !validEvidence(existing) ||
                    version({ ...existing, createdAt: null }) !== version({ ...row, createdAt: null })
                )
                    fail('migration_required', 'Immutable evidence identity conflicts');
                return;
            }
        }
        try {
            await evidence.insertOne(
                row,
                session !== undefined ? { session } : { writeConcern: { w: 'majority', wtimeout: EVIDENCE_TIMEOUT_MS } }
            );
        } catch (cause) {
            if (!duplicate(cause) || session !== undefined) throw cause;
            const existing = await evidence.findOne({ _id: row._id }, { readConcern: { level: 'majority' } });
            if (
                existing === null ||
                !validEvidence(existing) ||
                version({ ...existing, createdAt: null }) !== version({ ...row, createdAt: null })
            )
                fail('migration_required', 'Immutable evidence identity conflicts');
        }
    };
    const resolution = async (ctx: Context, phase: Phase, correlation: string, observation: string): Promise<void> => {
        try {
            await appendEvidence(ctx, phase, {
                kind: 'resolution_observed',
                correlation,
                observation,
            });
        } catch {
            throw new PreparedOutcomeUnknown(phase, ctx, correlation, 'failed');
        }
    };
    const observedUnknown = async (
        phase: Phase,
        ctx: Context,
        observation: string,
        correlation = randomUUID()
    ): Promise<PreparedOutcomeUnknown> => {
        let persisted = true;
        try {
            await appendEvidence(ctx, phase, {
                kind: 'outcome_unknown',
                correlation,
                observation,
            });
        } catch {
            persisted = false;
        }
        return new PreparedOutcomeUnknown(phase, ctx, correlation, persisted ? 'confirmed' : 'failed');
    };
    const reserveEvidence = async (ctx: Context, phase: Phase, correlation: string): Promise<void> => {
        try {
            await appendEvidence(ctx, phase, {
                kind: 'phase_reserved',
                correlation,
                observation: 'Outcome may be unacknowledged or unobserved after crash',
            });
        } catch {
            throw new PreparedOutcomeUnknown(phase, ctx, correlation, 'failed');
        }
    };
    const tx = async <T>(phase: Phase, ctx: Context, body: (session: ClientSession) => Promise<T>): Promise<T> => {
        for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
            const state = { commitStarted: false };
            const correlation = randomUUID();
            // Durable before any potentially ambiguous commit. For PREPARE the authoritative
            // footprint is derived inside its transaction, so reserve after body, before commit.
            if (phase === 'begin' || phase === 'domain') await reserveEvidence(ctx, phase, correlation);
            const session = client.startSession();
            try {
                session.startTransaction({
                    readConcern: { level: 'snapshot' },
                    writeConcern: { w: 'majority' },
                    readPreference: 'primary',
                });
                await gate(session);
                const result = await body(session);
                if (phase === 'prepare' || phase === 'fence') await reserveEvidence(ctx, phase, correlation);
                await options.hooks?.beforeCommit?.({ ...ctx, phase });
                state.commitStarted = true;
                await session.commitTransaction();
                await options.hooks?.afterCommit?.({ ...ctx, phase });
                return result;
            } catch (cause) {
                if (state.commitStarted) {
                    throw await observedUnknown(
                        phase,
                        ctx,
                        'Service observed commit/acknowledgment uncertainty; server outcome is not inferred',
                        correlation
                    );
                }
                if (session.inTransaction()) await session.abortTransaction();
                if (
                    phase !== 'domain' &&
                    attempt < MAX_TRIES &&
                    (hasLabel(cause, 'TransientTransactionError') || duplicate(cause))
                ) {
                    await new Promise((resolve) => setTimeout(resolve, BACKOFF_MS * attempt));
                    continue;
                }
                if (hasLabel(cause, 'TransientTransactionError') || duplicate(cause))
                    fail('resource_busy', 'Known-abort transaction retry budget exhausted; no domain body retry');
                throw cause;
            } finally {
                await session.endSession();
            }
        }
        return fail('resource_busy', 'Transaction budget exhausted');
    };
    const view = (intent: Intent): PreparedView => ({
        requestId: intent._id,
        fingerprint: intent.fingerprint,
        generation: intent.generation,
        scope: intent.scope,
        state: intent.state,
        terminal: intent.state !== 'prepared',
        hasActiveAttempt: intent.activeAttempt !== undefined,
        ...(intent.receipt === undefined ? {} : { receipt: { ...intent.receipt, replayed: true } }),
        ...(intent.fenceReceipt === undefined ? {} : { fenceReceipt: intent.fenceReceipt }),
    });
    const original = async (mutation: ScopedMutation, session?: ClientSession): Promise<Intent | undefined> => {
        const ctx = context(mutation);
        const opts = session === undefined ? { readConcern: { level: 'majority' as const } } : { session };
        const event = await ledger.findOne({ _id: ctx.requestId }, opts);
        const raw = await intents.findOne({ _id: ctx.requestId }, opts);
        if (raw === null) {
            if (event !== null) fail('migration_required', 'Ledger without versioned durable intent');
            return undefined;
        }
        const intent = validateIntent(raw);
        if (intent.fingerprint !== ctx.fingerprint) fail('conflict', 'Original key has different content');
        if (event !== null) {
            if (
                event.protocolVersion !== PROTOCOL ||
                event.status !== 'completed' ||
                event.admissionFingerprint !== ctx.fingerprint ||
                event.generation !== intent.generation ||
                intent.state !== 'completed' ||
                event.receipt === undefined ||
                version(event.receipt) !== version(intent.receipt)
            )
                fail('migration_required', 'Inconsistent terminal ledger/intent');
        } else if (intent.state === 'completed') fail('migration_required', 'Completed intent without atomic ledger');
        if (intent.activeAttempt !== undefined) {
            const generation = intent.state === 'fenced' ? intent.generation - 1 : intent.generation;
            const attempt = await attempts.findOne({ _id: JSON.stringify([intent._id, generation]) }, opts);
            const expectedState = intent.state === 'prepared' ? 'reserved' : intent.state;
            if (
                attempt?.requestId !== intent._id ||
                attempt.generation !== generation ||
                attempt.token !== intent.activeAttempt ||
                attempt.state !== expectedState
            )
                fail('migration_required', 'Active attempt reservation is missing or inconsistent');
        }
        const historyGeneration = intent.state === 'fenced' ? intent.generation - 1 : intent.generation;
        const required: Array<[EvidenceKind, string]> = [['prepared', 'prepared']];
        if (intent.activeAttempt !== undefined) required.push(['begin_reserved', 'begin']);
        if (intent.state !== 'prepared') required.push([intent.state, intent.state]);
        for (const [kind, correlation] of required) {
            const row = await evidence.findOne(
                { _id: eventId({ ...ctx, generation: historyGeneration }, kind, correlation) },
                opts
            );
            if (
                row === null ||
                !validEvidence(row) ||
                row.protocolVersion !== PROTOCOL ||
                row.evidenceSchema !== EVIDENCE_SCHEMA ||
                row.requestId !== intent._id ||
                row.fingerprint !== intent.fingerprint ||
                row.scopeDigest !== intent.scopeDigest ||
                row.generation !== historyGeneration ||
                row.kind !== kind ||
                row.correlation !== correlation ||
                !validScope(row.scope) ||
                version(normalizeScope(row.scope)) !== intent.scopeDigest ||
                (kind !== 'prepared' &&
                    row.attemptCorrelation !==
                        (intent.activeAttempt === undefined ? undefined : version(intent.activeAttempt)))
            )
                fail('migration_required', 'Immutable atomic history is missing or inconsistent');
        }
        return intent;
    };
    const scopeFor = async (mutation: ScopedMutation, session: ClientSession): Promise<ResourceScope> => {
        const backend = createPreparedBackend(db, session, {
            reserve: async () => fail('invalid_input', 'No audit reservation in scope reader'),
            complete: async () => fail('invalid_input', 'No completion in scope reader'),
        });
        const scope = await deriveResourceScope(mutation, {
            getItem: backend.get,
            getTag: backend.getTag,
            identities: backend.identities,
            identityOwner: backend.resolve,
        });
        if (mutation.request.op === 'createTag' && !scope.claims.some((c) => c.key === '["tag-siblings",""]'))
            scope.claims.push({ key: '["tag-siblings",""]', mode: 'write' });
        const result = normalizeScope(scope);
        if (!validScope(result)) fail('migration_required', 'Derived footprint exceeds reviewed schema/capacity');
        return result;
    };
    const ownership = async (intent: Intent, session: ClientSession): Promise<void> => {
        for (const claim of intent.scope.claims) {
            const raw = await claims.findOne({ _id: claim.key }, { session });
            if (raw === null) fail('migration_required', 'Durable intent lost a claim');
            const guard = validateGuard(raw);
            if (
                !guard.owners.some(
                    (o) =>
                        o.requestId === intent._id &&
                        o.generation === intent.generation &&
                        o.mode === claim.mode &&
                        o.scopeDigest === intent.scopeDigest
                )
            )
                fail('migration_required', 'Durable generation ownership missing');
        }
    };
    const grant = async (intent: Intent, session: ClientSession): Promise<void> => {
        for (const claim of intent.scope.claims) {
            const raw = await claims.findOne({ _id: claim.key }, { session });
            const owners = raw === null ? [] : validateGuard(raw).owners;
            for (const owner of owners) {
                const priorRaw = await intents.findOne({ _id: owner.requestId }, { session });
                if (priorRaw === null) fail('migration_required', 'Orphan resource owner');
                const prior = validateIntent(priorRaw);
                if (
                    prior.state !== 'prepared' ||
                    prior.generation !== owner.generation ||
                    prior.scopeDigest !== owner.scopeDigest ||
                    !prior.scope.claims.some((c) => c.key === claim.key && c.mode === owner.mode)
                )
                    fail('migration_required', 'Claim owner intent inconsistent');
                if (owner.mode === 'write' || claim.mode === 'write')
                    fail('resource_busy', 'Overlapping durable resource ownership');
            }
            if (owners.length >= MAX_OWNERS) fail('resource_busy', 'Claim owner capacity exhausted; no eviction');
            const next: Owner = {
                requestId: intent._id,
                generation: intent.generation,
                mode: claim.mode,
                scopeDigest: intent.scopeDigest,
            };
            if (raw === null)
                await claims.insertOne(
                    { _id: claim.key, protocolVersion: PROTOCOL, revision: 1, owners: [next] },
                    { session }
                );
            else {
                const result = await claims.updateOne(
                    { _id: claim.key, revision: raw.revision },
                    { $set: { owners: [...owners, next] }, $inc: { revision: 1 } },
                    { session }
                );
                if (result.matchedCount !== 1) fail('resource_busy', 'Claim grant changed');
            }
        }
    };
    const release = async (intent: Intent, session: ClientSession): Promise<void> => {
        await ownership(intent, session);
        for (const claim of intent.scope.claims) {
            const raw = await claims.findOne({ _id: claim.key }, { session });
            if (raw === null) fail('migration_required', 'Claim disappeared');
            const guard = validateGuard(raw);
            const result = await claims.updateOne(
                { _id: claim.key, revision: guard.revision },
                {
                    $set: {
                        owners: guard.owners.filter(
                            (o) => !(o.requestId === intent._id && o.generation === intent.generation)
                        ),
                    },
                    $inc: { revision: 1 },
                },
                { session }
            );
            if (result.matchedCount !== 1) fail('resource_busy', 'Claim release changed');
        }
    };
    const prepareIntent = async (mutation: ScopedMutation): Promise<Intent> => {
        const ctx = context(mutation);
        namespace();
        const prepared = await tx('prepare', ctx, async (session) => {
            const existing = await original(mutation, session);
            if (existing !== undefined) {
                ctx.scope = existing.scope;
                ctx.generation = existing.generation;
                if (existing.state === 'prepared') await ownership(existing, session);
                return existing;
            }
            for (const id of mutation.dependsOnRequestIds) {
                const event = await ledger.findOne({ _id: id }, { session });
                if (event === null) fail('dependency_pending', 'Dependency is incomplete');
                if (event.protocolVersion !== PROTOCOL || event.status !== 'completed' || event.receipt === undefined)
                    fail('migration_required', 'Unreviewed dependency ledger');
                const dependencyRaw = await intents.findOne({ _id: id }, { session });
                if (dependencyRaw === null) fail('migration_required', 'Dependency lacks atomic terminal intent');
                const dependency = validateIntent(dependencyRaw);
                if (
                    dependency.state !== 'completed' ||
                    dependency.generation !== event.generation ||
                    dependency.fingerprint !== event.admissionFingerprint ||
                    version(dependency.receipt) !== version(event.receipt)
                )
                    fail('migration_required', 'Dependency terminal evidence is inconsistent');
            }
            const scope = await scopeFor(mutation, session);
            ctx.scope = scope;
            ctx.generation = 1;
            const payload = {
                ...mutation.request,
                ...(mutation.dependsOnRequestIds.length === 0
                    ? {}
                    : { dependsOnRequestIds: mutation.dependsOnRequestIds }),
            };
            const intent: Intent = {
                _id: ctx.requestId,
                protocolVersion: PROTOCOL,
                payload,
                fingerprint: ctx.fingerprint,
                scope,
                scopeDigest: version(scope),
                generation: 1,
                revision: 1,
                state: 'prepared',
                createdAt: new Date(),
            };
            await intents.insertOne(clean(intent), { session });
            await grant(intent, session);
            await appendEvidence(
                ctx,
                'prepare',
                {
                    kind: 'prepared',
                    correlation: 'prepared',
                    observation: 'Durable intent and resource ownership reserved atomically',
                },
                session
            );
            return intent;
        });
        ctx.generation = prepared.generation;
        ctx.scope = prepared.scope;
        const confirmed = await original(mutation).catch(async () => {
            throw await observedUnknown('prepare', ctx, 'Service could not confirm original PREPARE outcome');
        });
        if (confirmed?.generation !== prepared.generation || confirmed.scopeDigest !== prepared.scopeDigest)
            throw await observedUnknown('prepare', ctx, 'Service could not confirm matching PREPARE ownership');
        await resolution(
            ctx,
            'prepare',
            'ownership-confirmed',
            'Original intent and ownership outcome positively observed'
        );
        return confirmed;
    };
    const prepare = async (input: unknown): Promise<PreparedView> =>
        view(await prepareIntent(parseScopedMutation(input)));
    const inspect = async (input: unknown): Promise<PreparedView> => {
        const mutation = parseScopedMutation(input);
        await gate();
        const intent = await original(mutation);
        return intent === undefined
            ? { ...context(mutation), state: 'absent', terminal: false, hasActiveAttempt: false }
            : view(intent);
    };
    const fence = async (input: unknown): Promise<PreparedView> => {
        const mutation = parseScopedMutation(input);
        const ctx = context(mutation);
        namespace();
        await tx('fence', ctx, async (session) => {
            const intent = await original(mutation, session);
            if (intent === undefined) fail('indeterminate', 'Absence is not abort proof; no intent to fence');
            ctx.generation = intent.generation;
            ctx.scope = intent.scope;
            if (intent.state !== 'prepared') return;
            if (intent.activeAttempt !== undefined) ctx.attemptCorrelation = version(intent.activeAttempt);
            await ownership(intent, session);
            const receipt: FenceReceipt = {
                requestId: intent._id,
                fingerprint: intent.fingerprint,
                generation: intent.generation + 1,
                previousGeneration: intent.generation,
                state: 'fenced',
                proof: 'intent-generation-cas',
            };
            const changed = await intents.updateOne(
                {
                    _id: intent._id,
                    state: 'prepared',
                    generation: intent.generation,
                    revision: intent.revision,
                    fingerprint: intent.fingerprint,
                    scopeDigest: intent.scopeDigest,
                },
                {
                    $set: {
                        state: 'fenced',
                        generation: intent.generation + 1,
                        terminalAt: new Date(),
                        fenceReceipt: receipt,
                    },
                    $inc: { revision: 1 },
                },
                { session }
            );
            if (changed.matchedCount !== 1) fail('resource_busy', 'Positive fence lost generation CAS');
            await appendEvidence(
                ctx,
                'fence',
                {
                    kind: 'fenced',
                    correlation: 'fenced',
                    observation: 'Positive generation CAS and claim release committed atomically',
                },
                session
            );
            await release(intent, session);
            if (intent.activeAttempt !== undefined)
                await attempts.updateOne(
                    { _id: JSON.stringify([intent._id, intent.generation]), token: intent.activeAttempt },
                    { $set: { state: 'fenced' } },
                    { session }
                );
        });
        const result = await inspect(input).catch(async () => {
            throw await observedUnknown('fence', ctx, 'Service could not confirm original fence outcome');
        });
        await resolution(
            ctx,
            'fence',
            'fence-confirmed',
            'Original key terminal outcome positively observed after fence'
        );
        return result;
    };
    // Domain wiring follows the approved durable single-invocation BEGIN contract.
    const execute = async (input: unknown): Promise<Response> => {
        const mutation = parseScopedMutation(input);
        const prepared = await prepareIntent(mutation);
        const ctx: Context = {
            ...context(mutation),
            generation: prepared.generation,
            scope: prepared.scope,
            ...(prepared.activeAttempt !== undefined ? { attemptCorrelation: version(prepared.activeAttempt) } : {}),
        };
        if (prepared.state === 'completed') {
            await resolution(ctx, 'domain', 'replay-confirmed', 'Completed original receipt observed; body not rerun');
            return { ...(prepared.receipt ?? fail('migration_required', 'Missing completed receipt')), replayed: true };
        }
        if (prepared.state === 'fenced') return fail('fenced', 'Positive fence is terminal; no automatic body rerun');
        if (prepared.activeAttempt !== undefined)
            throw await observedUnknown(
                'domain',
                ctx,
                'New invocation cannot resume durable attempt; original body outcome unresolved'
            );
        await options.hooks?.afterPrepare?.(ctx);
        const token = randomUUID();
        ctx.attemptCorrelation = version(token);
        try {
            await tx('begin', ctx, async (session) => {
                const intent = await original(mutation, session);
                if (
                    intent?.state !== 'prepared' ||
                    intent.generation !== prepared.generation ||
                    intent.scopeDigest !== prepared.scopeDigest
                )
                    fail('fenced', 'BEGIN no longer owns prepared generation');
                if (intent.activeAttempt !== undefined)
                    throw await observedUnknown(
                        'begin',
                        ctx,
                        'Another durable BEGIN reservation exists; this invocation cannot resume it'
                    );
                await ownership(intent, session);
                const result = await intents.updateOne(
                    {
                        _id: intent._id,
                        state: 'prepared',
                        generation: intent.generation,
                        revision: intent.revision,
                        fingerprint: intent.fingerprint,
                        scopeDigest: intent.scopeDigest,
                        activeAttempt: { $exists: false },
                    },
                    { $set: { activeAttempt: token }, $inc: { revision: 1 } },
                    { session }
                );
                if (result.matchedCount !== 1) fail('resource_busy', 'BEGIN ownership CAS lost');
                await appendEvidence(
                    ctx,
                    'begin',
                    {
                        kind: 'begin_reserved',
                        correlation: 'begin',
                        observation: 'Single-invocation authorization reserved; crash never authorizes resumption',
                    },
                    session
                );
                await attempts.insertOne(
                    {
                        _id: JSON.stringify([intent._id, intent.generation]),
                        requestId: intent._id,
                        generation: intent.generation,
                        token,
                        state: 'reserved',
                        createdAt: new Date(),
                    },
                    { session }
                );
            });
        } catch (cause) {
            if (cause instanceof PreparedOutcomeUnknown && cause.evidence.auditPersistence === 'failed') throw cause;
            const resolved = await original(mutation).catch(() => undefined);
            if (resolved?.state === 'completed' && resolved.receipt !== undefined)
                return { ...resolved.receipt, replayed: true };
            if (resolved?.state === 'fenced') return fail('fenced', 'Positive fence won BEGIN');
            if (
                !(cause instanceof PreparedOutcomeUnknown) ||
                cause.evidence.phase !== 'begin' ||
                resolved?.state !== 'prepared' ||
                resolved.generation !== prepared.generation ||
                resolved.activeAttempt !== token
            )
                throw cause;
            await resolution(
                ctx,
                'begin',
                cause.evidence.phaseCorrelation ?? 'begin-confirmed',
                'Same invocation positively confirmed its BEGIN after observed uncertainty'
            );
        }
        const confirmed = await original(mutation).catch(async () => {
            throw await observedUnknown('begin', ctx, 'Service could not confirm original BEGIN outcome');
        });
        if (
            confirmed?.state !== 'prepared' ||
            confirmed.generation !== prepared.generation ||
            confirmed.activeAttempt !== token
        )
            throw await observedUnknown('begin', ctx, 'Service could not confirm matching current BEGIN authorization');
        await options.hooks?.afterBegin?.(ctx);
        try {
            return await tx('domain', ctx, async (session) => {
                const intent = await original(mutation, session);
                if (
                    intent?.state !== 'prepared' ||
                    intent.generation !== prepared.generation ||
                    intent.activeAttempt !== token ||
                    intent.scopeDigest !== prepared.scopeDigest
                )
                    fail('fenced', 'Body lost original generation/attempt');
                await ownership(intent, session);
                const scope = await scopeFor(mutation, session);
                if (version(scope) !== intent.scopeDigest)
                    fail('scope_changed', 'Authoritative footprint drifted; no unclaimed effects allowed');
                await options.hooks?.afterDomainSnapshot?.(ctx);
                const touched = await intents.updateOne(
                    {
                        _id: intent._id,
                        state: 'prepared',
                        generation: intent.generation,
                        revision: intent.revision,
                        activeAttempt: token,
                        fingerprint: intent.fingerprint,
                        scopeDigest: intent.scopeDigest,
                    },
                    { $inc: { revision: 1 } },
                    { session }
                );
                if (touched.matchedCount !== 1) fail('fenced', 'Body modifying intent CAS failed');
                await options.hooks?.bodyEntered?.(ctx);
                const backend = createPreparedBackend(db, session, {
                    reserve: async (event) => {
                        await ledger.insertOne(
                            clean({
                                ...event,
                                protocolVersion: PROTOCOL,
                                admissionFingerprint: mutation.fingerprint,
                                generation: intent.generation,
                                scopeDigest: intent.scopeDigest,
                            }),
                            { session }
                        );
                        return event;
                    },
                    complete: async (event) => {
                        const result = await ledger.updateOne(
                            { _id: event._id, status: 'pending', generation: intent.generation },
                            { $set: { ...clean(event) } },
                            { session }
                        );
                        if (result.matchedCount !== 1) fail('conflict', 'Atomic ledger completion failed');
                    },
                });
                const response = clean(await createAgentService(backend)(mutation.request));
                await ledger.updateOne(
                    { _id: intent._id, status: 'completed', generation: intent.generation },
                    { $set: { receipt: response } },
                    { session }
                );
                await outbox.insertOne(
                    clean({
                        _id: intent._id,
                        protocolVersion: PROTOCOL,
                        state: 'pending' as const,
                        ...('item' in response.result
                            ? { itemId: response.result.item._id }
                            : 'tag' in response.result
                              ? { tagId: response.result.tag._id }
                              : fail('migration_required', 'Unexpected mutation receipt shape')),
                    }),
                    { session }
                );
                const terminal = await intents.updateOne(
                    {
                        _id: intent._id,
                        state: 'prepared',
                        generation: intent.generation,
                        activeAttempt: token,
                        revision: intent.revision + 1,
                    },
                    { $set: { state: 'completed', terminalAt: new Date(), receipt: response }, $inc: { revision: 1 } },
                    { session }
                );
                if (terminal.matchedCount !== 1) fail('fenced', 'Final intent CAS failed');
                await appendEvidence(
                    ctx,
                    'domain',
                    {
                        kind: 'completed',
                        correlation: 'completed',
                        observation: 'Domain, ledger, outbox and claim release committed atomically',
                    },
                    session
                );
                await release(intent, session);
                await attempts.updateOne(
                    { _id: JSON.stringify([intent._id, intent.generation]), token },
                    { $set: { state: 'completed' } },
                    { session }
                );
                return response;
            });
        } catch (cause) {
            if (cause instanceof PreparedOutcomeUnknown && cause.evidence.auditPersistence === 'failed') throw cause;
            const resolved = await inspect(input).catch(() => undefined);
            if (resolved?.state === 'completed' && resolved.receipt !== undefined) {
                await resolution(
                    ctx,
                    'domain',
                    cause instanceof PreparedOutcomeUnknown
                        ? (cause.evidence.phaseCorrelation ?? 'completed')
                        : 'completed',
                    'Majority-visible completed receipt resolved the original outcome without body retry'
                );
                return resolved.receipt;
            }
            if (resolved?.state === 'fenced') return fail('fenced', 'Positive fence won; no body rerun');
            if (cause instanceof AgentError && ['scope_changed', 'migration_required', 'fenced'].includes(cause.code))
                throw cause;
            if (cause instanceof PreparedOutcomeUnknown) throw cause;
            throw await observedUnknown(
                'domain',
                ctx,
                'Service could not positively resolve original domain outcome after failure'
            );
        }
    };
    return { initialize, prepare, execute, fence, inspect };
};
