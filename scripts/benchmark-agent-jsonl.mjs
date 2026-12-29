/** Synthetic startup-amortization benchmark; never contacts Docker or household data. */
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { fixture } from './support/agent-cli-fixture.mjs';
const count = 20;
const samples = [];
for (let repeat = 0; repeat < 3; repeat++) {
    const requests = Array.from({ length: count }, (_, index) => ({ op: 'get', itemId: `synthetic-${index}` }));
    const single = fixture();
    let start = performance.now();
    try {
        for (const request of requests) {
            const result = single.invoke(JSON.stringify(request));
            assert.equal(result.status, 0);
            assert.equal(JSON.parse(result.stdout).result.echo.itemId, request.itemId);
        }
        const singleMs = performance.now() - start;
        const singleStarts = single
            .events()
            .filter((event) => event.kind === 'compose' || event.kind === 'exec').length;
        const batch = fixture();
        try {
            start = performance.now();
            const result = batch.invoke(requests.map(JSON.stringify).join('\n'), ['--jsonl']);
            const batchMs = performance.now() - start;
            assert.equal(result.status, 0);
            const frames = result.stdout.trim().split('\n').map(JSON.parse);
            assert.deepEqual(
                frames.map((frame) => frame.response.result.echo),
                requests
            );
            const batchStarts = batch
                .events()
                .filter((event) => event.kind === 'compose' || event.kind === 'exec').length;
            assert.equal(singleStarts, count);
            assert.equal(batchStarts, 2);
            samples.push({
                repeat: repeat + 1,
                requests: count,
                singleMs,
                batchMs,
                speedup: singleMs / batchMs,
                singleDockerStarts: singleStarts,
                batchDockerStarts: batchStarts,
            });
        } finally {
            batch.close();
        }
    } finally {
        single.close();
    }
}
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
console.log(
    JSON.stringify(
        {
            kind: 'synthetic subprocess/startup benchmark',
            node: process.version,
            samples,
            medianSpeedup: median(samples.map((sample) => sample.speedup)),
            limitation:
                'Fake Docker runs the actual bridge with mocked fetch and persistent synthetic receipts. This measures startup amortization, not real Docker/Meteor throughput or household-write performance.',
        },
        null,
        2
    )
);
