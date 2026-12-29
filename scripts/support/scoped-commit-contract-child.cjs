/** Actual crash-boundary child for the disposable RED contract runner only. */
const { MongoClient } = require('/deps/mongodb');
const { createScopedTransactionPrototype } = require('/fixture/scopedTransactionPrototype');
(async () => {
    const client = new MongoClient('mongodb://127.0.0.1:27017/?replicaSet=bd1fp&directConnection=true');
    await client.connect();
    const adapter = createScopedTransactionPrototype(client, client.db(process.env.CONTRACT_DATABASE), {
        isolatedParticipants: true,
        hooks: {
            beforeCommit: async () => {
                process.send({ boundary: 'before-commit' });
                await new Promise(() => {});
            },
        },
    });
    await adapter.execute(JSON.parse(process.env.CONTRACT_REQUEST));
})().catch(() => process.exit(2));
