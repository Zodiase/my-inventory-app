/** Expected RED on exact f058e49: successful mutation lacks immutable prior/terminal history. */
const assert = require('node:assert/strict');
const { MongoClient } = require('/deps/mongodb');
const { createPreparedMutationPrototype } = require('/fixture/preparedMutationPrototype');
(async () => {
    const c = new MongoClient('mongodb://127.0.0.1:27017/?replicaSet=bd1fp&directConnection=true');
    await c.connect();
    try {
        const db = c.db('inventory_prepared_prototype_audit_red');
        const api = createPreparedMutationPrototype(c, db, { isolatedParticipants: true });
        await api.initialize();
        await api.execute({
            op: 'create',
            requestId: 'audit-red',
            source: { system: 'synthetic', reference: 'audit-red' },
            item: { name: 'Audit red', isContainer: false },
        });
        const count = await db.collection('prepared_evidence').countDocuments({ requestId: 'audit-red' });
        console.log(
            JSON.stringify({
                baseline: 'f058e49',
                completed: await db.collection('prepared_requests').countDocuments({ status: 'completed' }),
                immutableHistoryCount: count,
            })
        );
        assert(count > 0, 'Required immutable reservation/terminal history is absent');
    } finally {
        await c.close();
    }
})().catch(() => {
    console.error('EXPECTED_RED: completed mutation has no immutable history');
    process.exitCode = 1;
});
