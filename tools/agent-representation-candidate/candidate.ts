/** Unimported representation candidate only; never an origin or write authorization. */
import { types as utilTypes } from 'node:util';

export type Context = 'REQUEST_DATA' | 'STORED_ITEM' | 'STORED_LEDGER';
export type Reason =
    | 'plain_subset'
    | 'ledger_undefined_requires_codec_review'
    | 'unsupported_context'
    | 'unsupported_undefined'
    | 'unsupported_scalar'
    | 'unsupported_text'
    | 'unsupported_number'
    | 'unsupported_proxy'
    | 'unsupported_instance'
    | 'unsupported_date_shape'
    | 'unsupported_descriptor'
    | 'unsupported_symbol_key'
    | 'unsupported_reserved_key'
    | 'unsupported_array_shape'
    | 'unsupported_cycle'
    | 'traversal_limit';
export interface CandidateResult {
    contract: 'inventory-representation-candidate/v1';
    selectedCandidateOnly: true;
    runtimeProof: false;
    classification: 'CANDIDATE' | 'CANDIDATE_WITH_CONDITIONS' | 'UNSUPPORTED';
    reason: Reason;
    codecOptionDependent: boolean;
    requiredCodecReview: 'not_applicable' | 'none_for_selected_shape' | 'ledger_undefined_omission_and_version';
}
const contexts = ['REQUEST_DATA', 'STORED_ITEM', 'STORED_LEDGER'];
const ledgerOptional = new Set(['itemId', 'tagId', 'before', 'after', 'afterTag', 'journalSequence']);
const MAX_NODES = 10_000;
const MAX_KEYS = 4_096;
const MAX_DEPTH = 32;
function result(
    classification: CandidateResult['classification'],
    reason: Reason,
    codecOptionDependent = false
): CandidateResult {
    return Object.freeze({
        contract: 'inventory-representation-candidate/v1',
        selectedCandidateOnly: true,
        runtimeProof: false,
        classification,
        reason,
        codecOptionDependent,
        requiredCodecReview:
            classification === 'UNSUPPORTED'
                ? 'not_applicable'
                : codecOptionDependent
                  ? 'ledger_undefined_omission_and_version'
                  : 'none_for_selected_shape',
    });
}
function wellFormedUtf16(text: string): boolean {
    for (let i = 0; i < text.length; i++) {
        const unit = text.charCodeAt(i);
        if (unit >= 0xd800 && unit <= 0xdbff) {
            if (i + 1 >= text.length) return false;
            const next = text.charCodeAt(i + 1);
            if (next < 0xdc00 || next > 0xdfff) return false;
            i++;
        } else if (unit >= 0xdc00 && unit <= 0xdfff) return false;
    }
    return true;
}
/** No mutation, normalization, hashing, serialization, codec or environment calls. */
export function representationCandidate(value: unknown, context: unknown): CandidateResult {
    if (typeof context !== 'string' || !contexts.includes(context)) return result('UNSUPPORTED', 'unsupported_context');
    // Recognition only, not event schema/semantic eligibility. No accessor is read.
    const rootObject =
        typeof value === 'object' &&
        value !== null &&
        !utilTypes.isProxy(value) &&
        Object.getPrototypeOf(value) === Object.prototype;
    const status = rootObject ? Object.getOwnPropertyDescriptor(value, 'status') : undefined;
    const newMarkers = ['protocol', 'noWrite', 'terminalHash', 'releaseObservations', 'rejectedAt'];
    const legacyCompleted =
        context === 'STORED_LEDGER' &&
        rootObject &&
        status?.enumerable === true &&
        Object.hasOwn(status, 'value') &&
        status.value === 'completed' &&
        newMarkers.every((key) => !Object.hasOwn(value, key));
    let remaining = MAX_NODES;
    let explicitLedgerUndefined = false;
    const active = new Set<object>();
    function visit(input: unknown, depth: number, key?: string, parentArray = false): Reason | undefined {
        if (--remaining < 0 || depth > MAX_DEPTH) return 'traversal_limit';
        if (input === undefined) {
            if (legacyCompleted && depth === 1 && !parentArray && key !== undefined && ledgerOptional.has(key)) {
                explicitLedgerUndefined = true;
                return;
            }
            return 'unsupported_undefined';
        }
        if (typeof input === 'string') return wellFormedUtf16(input) ? undefined : 'unsupported_text';
        if (input === null || typeof input === 'boolean') return;
        if (typeof input === 'number')
            return Number.isFinite(input) && !Object.is(input, -0) ? undefined : 'unsupported_number';
        if (typeof input !== 'object') return 'unsupported_scalar';
        if (utilTypes.isProxy(input)) return 'unsupported_proxy';
        if (utilTypes.isDate(input)) {
            if (Object.getPrototypeOf(input) !== Date.prototype || Reflect.ownKeys(input).length !== 0)
                return 'unsupported_date_shape';
            return Number.isFinite(Date.prototype.getTime.call(input)) ? undefined : 'unsupported_date_shape';
        }
        const array = Array.isArray(input);
        if (Object.getPrototypeOf(input) !== (array ? Array.prototype : Object.prototype))
            return 'unsupported_instance';
        if (active.has(input)) return 'unsupported_cycle';
        const keys = Reflect.ownKeys(input);
        if (keys.length > MAX_KEYS) return 'traversal_limit';
        if (keys.some((k) => typeof k !== 'string')) return 'unsupported_symbol_key';
        if (array) {
            const length = Object.getOwnPropertyDescriptor(input, 'length')?.value;
            if (typeof length !== 'number' || length + 1 !== keys.length) return 'unsupported_array_shape';
            for (let i = 0; i < length; i++) if (!Object.hasOwn(input, String(i))) return 'unsupported_array_shape';
        }
        active.add(input);
        for (const key of keys as string[]) {
            if (array && key === 'length') continue;
            if (!wellFormedUtf16(key)) return 'unsupported_text';
            if (array && !/^(0|[1-9][0-9]*)$/u.test(key)) return 'unsupported_array_shape';
            if (
                key === '_bsontype' ||
                key.startsWith('$') ||
                key.startsWith('EJSON$') ||
                key.includes('\0') ||
                key.includes('.')
            )
                return 'unsupported_reserved_key';
            const descriptor = Object.getOwnPropertyDescriptor(input, key);
            if (!descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable)
                return 'unsupported_descriptor';
            const reason = visit(descriptor.value, depth + 1, key, array);
            if (reason !== undefined) return reason;
        }
        active.delete(input);
    }
    const reason = visit(value, 0);
    if (reason !== undefined) return result('UNSUPPORTED', reason);
    return explicitLedgerUndefined
        ? result('CANDIDATE_WITH_CONDITIONS', 'ledger_undefined_requires_codec_review', true)
        : result('CANDIDATE', 'plain_subset');
}
