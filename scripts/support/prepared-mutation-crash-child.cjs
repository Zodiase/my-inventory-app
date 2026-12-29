/** Actual disposable process crash boundary; no production entry point. */
const { MongoClient } = require('/deps/mongodb');
const { createPreparedMutationPrototype } = require('/fixture/preparedMutationPrototype');
(async () => {
    const client = new MongoClient('mongodb://127.0.0.1:27017/?replicaSet=bd1fp&directConnection=true');
    await client.connect();
    const wait = async () => {
        process.send({ boundary: process.env.CRASH_BOUNDARY });
        await new Promise(() => {});
    };
    const api = createPreparedMutationPrototype(client, client.db(process.env.CRASH_DATABASE), {
        isolatedParticipants: true,
        hooks: {
            afterBegin: async () => {
                if (process.env.CRASH_BOUNDARY === 'before-body') await wait();
            },
            bodyEntered: async () => {
                process.send({ body: true });
            },
            beforeCommit: async (view) => {
                if (view.phase === 'domain' && process.env.CRASH_BOUNDARY === 'after-body') await wait();
            },
        },
    });
    await api.execute(JSON.parse(process.env.CRASH_REQUEST));
})().catch(() => process.exit(2));
