/** Paired actual-resolver controls on a synthetic read-only store; no Mongo/client writes. */
const assert = require('node:assert/strict');
module.exports = async ({ createPreparedMutationPrototype, version, parseScopedMutation }) => {
    const checks = [];
    const fixture = (mode) => {
        const payload = {
            op: 'create',
            requestId: 'semantic-proof-' + mode,
            source: { system: 'synthetic', reference: 'semantic-proof' },
            item: { name: 'Synthetic proof', isContainer: false },
        };
        const parsed = parseScopedMutation(payload),
            token = 'nonsecret-synthetic-attempt',
            state = mode === 'completed' ? 'completed' : mode.startsWith('fenced') ? 'fenced' : 'prepared',
            active = mode !== 'prepared' && mode !== 'fenced-before';
        const scope = {
            schemaVersion: 1,
            claims: [{ key: JSON.stringify(['item', 'agent-' + version(mode)]), mode: 'write', expectedVersion: null }],
        };
        const receipt = {
            ok: true,
            result: { item: { _id: 'synthetic', name: 'Synthetic proof' }, version: 'synthetic' },
        };
        const intent = {
            _id: payload.requestId,
            protocolVersion: 2,
            payload,
            fingerprint: parsed.fingerprint,
            scope,
            scopeDigest: version(scope),
            generation: state === 'fenced' ? 2 : 1,
            revision: 4,
            state,
            createdAt: new Date(0),
            ...(active ? { activeAttempt: token } : {}),
            ...(state === 'completed' ? { receipt } : {}),
            ...(state === 'fenced'
                ? {
                      fenceReceipt: {
                          requestId: payload.requestId,
                          fingerprint: parsed.fingerprint,
                          generation: 2,
                          previousGeneration: 1,
                          state: 'fenced',
                          proof: 'intent-generation-cas',
                      },
                  }
                : {}),
        };
        const rows = new Map();
        const add = (kind, correlation, phase) => {
            const _id = JSON.stringify([payload.requestId, 1, kind, correlation]);
            rows.set(_id, {
                _id,
                protocolVersion: 2,
                evidenceSchema: 1,
                requestId: payload.requestId,
                fingerprint: parsed.fingerprint,
                scope,
                scopeDigest: version(scope),
                generation: 1,
                kind,
                phase,
                correlation,
                ...(kind !== 'prepared' && active ? { attemptCorrelation: version(token) } : {}),
                observation: 'Synthetic semantic proof',
                createdAt: new Date(0),
            });
        };
        add('prepared', 'prepared', 'prepare');
        if (active) add('begin_reserved', 'begin', 'begin');
        if (state === 'completed') add('completed', 'completed', 'domain');
        if (state === 'fenced') add('fenced', 'fenced', 'fence');
        const db = {
            databaseName: 'inventory_prepared_prototype_semantic',
            collection: (name) => ({
                findOne: async (filter) =>
                    name === 'prepared_capability'
                        ? { _id: 'protocol', protocolVersion: 2, evidenceSchema: 1, isolatedParticipants: true }
                        : name === 'prepared_intents'
                          ? intent
                          : name === 'prepared_requests'
                            ? state === 'completed'
                                ? {
                                      protocolVersion: 2,
                                      status: 'completed',
                                      admissionFingerprint: parsed.fingerprint,
                                      generation: 1,
                                      receipt,
                                  }
                                : null
                            : name === 'prepared_attempts'
                              ? {
                                    requestId: payload.requestId,
                                    generation: 1,
                                    token,
                                    state: state === 'prepared' ? 'reserved' : state,
                                }
                              : name === 'prepared_evidence'
                                ? rows.get(filter._id) || null
                                : null,
            }),
        };
        return {
            api: createPreparedMutationPrototype({}, db, { isolatedParticipants: true }),
            payload,
            rows,
            state,
            token,
        };
    };
    for (const mode of ['prepared', 'begin', 'completed', 'fenced-after', 'fenced-before']) {
        const f = fixture(mode);
        assert.equal((await f.api.inspect(f.payload)).state, f.state);
        checks.push(mode + ': valid required proofs accepted');
        const kind =
            mode === 'begin'
                ? 'begin_reserved'
                : mode.startsWith('fenced')
                  ? 'fenced'
                  : mode === 'completed'
                    ? 'completed'
                    : 'prepared';
        const row = [...f.rows.values()].find((e) => e.kind === kind),
            original = { ...row };
        for (const [name, mutate] of [
            [
                'wrong required phase',
                (r) => {
                    r.phase = r.phase === 'begin' ? 'domain' : 'begin';
                },
            ],
            [
                'wrong stable correlation',
                (r) => {
                    r.correlation = 'wrong';
                },
            ],
            [
                'wrong or unexpected attempt link',
                (r) => {
                    r.attemptCorrelation = version('different-attempt');
                },
            ],
        ]) {
            Object.assign(row, original);
            mutate(row);
            const saved = JSON.stringify([...f.rows]);
            await assert.rejects(f.api.inspect(f.payload), (e) => e.code === 'migration_required');
            assert.equal(JSON.stringify([...f.rows]), saved);
            checks.push(mode + ': ' + name + ' rejected without rewriting');
        }
        Object.assign(row, original);
        if (!Object.hasOwn(original, 'attemptCorrelation')) delete row.attemptCorrelation;
        assert.equal((await f.api.inspect(f.payload)).state, f.state);
        if (mode === 'begin' || mode === 'completed' || mode === 'fenced-after') {
            delete row.attemptCorrelation;
            await assert.rejects(f.api.inspect(f.payload), (e) => e.code === 'migration_required');
            checks.push(mode + ': missing required attempt rejected');
        }
    }
    return {
        passed: true,
        checks,
        limits: 'Actual factory/inspect resolver on synthetic read-only store; no Mongo/production data, no admin-security or transaction-fault claim',
    };
};
