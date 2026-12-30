import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';

// Existing locked app transitive dependency; no additional install or action.
const require = createRequire(new URL('../meteor-app/package.json', import.meta.url));
const { parse } = require(require.resolve('yaml'));
const workflow = parse(readFileSync(new URL('../.github/workflows/node.js.yml', import.meta.url), 'utf8'));
const clone = (value) => structuredClone(value);
const command = (job, name) => job.steps.find((s) => s.name === name)?.run;
const step = (job, name) => job.steps.find((s) => s.name === name);
const head = '${{ github.event.pull_request.head.sha || github.sha }}';
const suffix = '${{ env.CI_HEAD }}-${{ github.run_id }}-${{ github.run_attempt }}';

function validate(w) {
    const chromium = w.jobs['storybook-chromium'];
    const webkit = w.jobs['storybook-webkit'];
    const aggregate = w.jobs['storybook-e2e'];
    assert.deepEqual(chromium.strategy, { 'fail-fast': false, matrix: { shard: [1, 2] } });
    assert.equal(webkit.needs, undefined);
    assert.equal(webkit.if, undefined);
    for (const job of [chromium, webkit, aggregate]) {
        assert.equal(job['runs-on'], 'ubuntu-24.04');
        assert.equal(job['timeout-minutes'], 20);
        assert.equal(job.env.CI_HEAD, head);
        assert.equal(job.env.CI_REVISION, '${{ github.sha }}');
        assert.equal(job['continue-on-error'], undefined);
        assert.equal(job.steps[0].uses, 'actions/checkout@v7');
        assert.equal(job.steps[1].uses, 'actions/setup-node@v6');
        assert.equal(job.steps[1].with['node-version'], '22.x');
    }
    for (const [job, title, target] of [
        [chromium, 'Chromium', 'chromium-${{ matrix.shard }}'],
        [webkit, 'WebKit', 'webkit'],
    ]) {
        const runs = job.steps.map((s) => s.run).filter(Boolean);
        assert.equal(runs[0], 'npm ci --ignore-scripts');
        assert.equal(runs[1], 'npm ci --ignore-scripts --prefix meteor-app');
        const collect = runs[3];
        assert.match(collect, /--workers=1 --list --reporter=json/u);
        assert.match(collect, /\/all\.json/u);
        assert.match(collect, /\/selected\.json/u);
        assert.ok(collect.trimEnd().endsWith(`node scripts/storybook-ci-proof.mjs collect ${target}`));
        const seal = step(job, `Seal complete ${title} result`);
        assert.equal(seal.if, 'always()');
        assert.equal(seal.run, `node scripts/storybook-ci-proof.mjs seal ${target}`);
        const proof = step(job, `Retain ${title} coverage proof`);
        assert.equal(proof.if, 'always()');
        assert.equal(proof.uses, 'actions/upload-artifact@v6');
        assert.equal(proof.with.name, `storybook-${target}-${suffix}`);
        assert.equal(proof.with.path, `.ci-storybook/${target}/`);
        assert.equal(proof.with['include-hidden-files'], true);
        assert.equal(proof.with['if-no-files-found'], 'error');
        assert.equal(proof.with['retention-days'], 14);
        const diagnostics = step(job, `Retain ${title} failure diagnostics`);
        assert.equal(diagnostics.if, 'always()');
        assert.equal(diagnostics.with.name, `storybook-${target}-diagnostics-${suffix}`);
        assert.equal(diagnostics.with.path, 'test-results/\nplaywright-report/\n');
        assert.ok(job.steps.every((s) => s['continue-on-error'] === undefined));
    }
    assert.equal(
        command(chromium, 'Run Chromium shard'),
        'npm run test:e2e:storybook -- --project=storybook-chromium --workers=1 --shard=${{ matrix.shard }}/2 --reporter=line,json'
    );
    assert.equal(
        command(webkit, 'Run Storybook WebKit smoke'),
        'npx playwright test tests/e2e/storybook/ToggleRegression.webkit.spec.ts --project=storybook-webkit --workers=1 --reporter=line,json'
    );
    assert.equal(
        step(chromium, 'Run Chromium shard').env.PLAYWRIGHT_JSON_OUTPUT_FILE,
        '.ci-storybook/chromium-${{ matrix.shard }}/results.json'
    );
    assert.equal(
        step(webkit, 'Run Storybook WebKit smoke').env.PLAYWRIGHT_JSON_OUTPUT_FILE,
        '.ci-storybook/webkit/results.json'
    );
    assert.equal(aggregate.name, 'Storybook E2E');
    assert.equal(aggregate.if, 'always()');
    assert.deepEqual(aggregate.needs, ['storybook-chromium', 'storybook-webkit']);
    assert.equal(aggregate.env.CHROMIUM_RESULT, '${{ needs.storybook-chromium.result }}');
    assert.equal(aggregate.env.WEBKIT_RESULT, '${{ needs.storybook-webkit.result }}');
    for (const target of ['chromium-1', 'chromium-2', 'webkit']) {
        const download = step(aggregate, `Download ${target} coverage proof`);
        assert.equal(download.if, 'always()');
        assert.equal(download.uses, 'actions/download-artifact@v8');
        assert.equal(download.with.name, `storybook-${target}-${suffix}`);
        assert.equal(download.with.path, `.ci-storybook/${target}/`);
    }
    assert.equal(step(aggregate, 'Verify exact complete Storybook coverage').if, 'always()');
    assert.equal(
        command(aggregate, 'Verify exact complete Storybook coverage'),
        'node scripts/storybook-ci-proof.mjs aggregate'
    );
    assert.ok(w.jobs['quality-gate'].needs.includes('storybook-e2e'));
    assert.equal(w.jobs['quality-gate'].if, 'always()');
    assert.equal(w.jobs['quality-gate'].steps[0].env.STORYBOOK_E2E, '${{ needs.storybook-e2e.result }}');
}

test('parsed workflow keeps fixed isolation, coverage artifacts and stable required aggregate', () =>
    validate(workflow));
/** @type {Array<[string, (value: any) => void]>} */
const workflowMutations = [
    [
        'fail-fast',
        (w) => {
            w.jobs['storybook-chromium'].strategy['fail-fast'] = true;
        },
    ],
    [
        'missing shard',
        (w) => {
            w.jobs['storybook-chromium'].strategy.matrix.shard.pop();
        },
    ],
    [
        'budget growth',
        (w) => {
            w.jobs['storybook-chromium']['timeout-minutes'] = 25;
        },
    ],
    [
        'worker growth',
        (w) => {
            step(w.jobs['storybook-chromium'], 'Run Chromium shard').run = '--workers=2';
        },
    ],
    [
        'grep drop',
        (w) => {
            step(w.jobs['storybook-chromium'], 'Run Chromium shard').run += ' --grep smoke';
        },
    ],
    [
        'runtime retries override',
        (w) => {
            step(w.jobs['storybook-chromium'], 'Run Chromium shard').run += ' --retries=3';
        },
    ],
    [
        'conditional WebKit',
        (w) => {
            w.jobs['storybook-webkit'].needs = 'storybook-chromium';
        },
    ],
    [
        'skippable WebKit',
        (w) => {
            w.jobs['storybook-webkit'].if = 'success()';
        },
    ],
    [
        'missing aggregate always',
        (w) => {
            delete w.jobs['storybook-e2e'].if;
        },
    ],
    [
        'missing WebKit dependency',
        (w) => {
            w.jobs['storybook-e2e'].needs.pop();
        },
    ],
    [
        'partial aggregate',
        (w) => {
            step(w.jobs['storybook-e2e'], 'Verify exact complete Storybook coverage').if = 'success()';
        },
    ],
    [
        'cross-attempt artifact',
        (w) => {
            step(w.jobs['storybook-e2e'], 'Download webkit coverage proof').with.name = 'latest';
        },
    ],
    [
        'missing seal',
        (w) => {
            step(w.jobs['storybook-webkit'], 'Seal complete WebKit result').run = 'true';
        },
    ],
    [
        'hidden proof omission',
        (w) => {
            step(w.jobs['storybook-webkit'], 'Retain WebKit coverage proof').with['include-hidden-files'] = false;
        },
    ],
    [
        'missing artifact tolerated',
        (w) => {
            step(w.jobs['storybook-webkit'], 'Retain WebKit coverage proof').with['if-no-files-found'] = 'ignore';
        },
    ],
    [
        'wrong source',
        (w) => {
            w.jobs['storybook-webkit'].env.CI_HEAD = 'latest';
        },
    ],
    [
        'suppressed failure',
        (w) => {
            step(w.jobs['storybook-webkit'], 'Run Storybook WebKit smoke')['continue-on-error'] = true;
        },
    ],
    [
        'QG bypass',
        (w) => {
            w.jobs['quality-gate'].needs = [];
        },
    ],
];
for (const [name, mutate] of workflowMutations) {
    test(`YAML ${name} mutation rejected`, () => {
        const changed = clone(workflow);
        mutate(changed);
        assert.throws(() => validate(changed));
    });
}
