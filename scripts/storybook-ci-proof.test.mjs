import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { aggregate, collection, metadata, result } from './storybook-ci-proof.mjs';

const meta = metadata({
    CI_HEAD: 'a'.repeat(40),
    CI_REVISION: 'b'.repeat(40),
    GITHUB_RUN_ID: '10',
    GITHUB_RUN_ATTEMPT: '2',
});
const hash = (s) => createHash('sha256').update(s).digest('hex');
const clone = (x) => structuredClone(x);
const jobs = { chromium: 'success', webkit: 'success' };
function report(project, shard, entries, runtime = false) {
    const specs = entries.map(([id, title, file = 'storybook/Example.spec.ts', skip = false], index) => ({
        id,
        title,
        file,
        line: index + 1,
        column: 1,
        ok: true,
        tests: [
            {
                projectName: project,
                projectId: project,
                expectedStatus: skip ? 'skipped' : 'passed',
                status: skip ? 'skipped' : 'expected',
                results: runtime ? [{ retry: 0, status: skip ? 'skipped' : 'passed', errors: [] }] : [],
            },
        ],
    }));
    return {
        config: { version: '1.56.1', workers: 1, shard, projects: [{ name: project, retries: 2, repeatEach: 1 }] },
        errors: [],
        suites: [{ title: 'Example', specs }],
        stats: {
            expected: runtime ? entries.filter((x) => !x[3]).length : 0,
            skipped: runtime ? entries.filter((x) => x[3]).length : entries.length,
            unexpected: 0,
            flaky: 0,
        },
    };
}
const entries = [
    ['one', 'normal one'],
    ['two', 'normal two'],
    [
        'c38cf90533ce8f2661e5-6f54f4bef721a53d18b7',
        'should validate name length limit',
        'storybook/ItemForm.spec.ts',
        true,
    ],
    [
        '115dcaacce525c978ec4-3c3453066e5aca9909c3',
        'should meet minimum touch target size (44x44px)',
        'storybook/TouchButton.spec.ts',
        true,
    ],
    [
        '115dcaacce525c978ec4-3867abeb785b2679d94f',
        'should display loading state',
        'storybook/TouchButton.spec.ts',
        true,
    ],
];
function seal(bundle) {
    bundle.seal = {
        metadata: clone(meta),
        target: bundle.proof.target,
        collectionSha256: hash(JSON.stringify(bundle.proof)),
        reportSha256: hash(bundle.raw),
        counts: result(bundle.proof, bundle.raw),
    };
    return bundle;
}
function fixture() {
    const full = report('storybook-chromium', null, entries);
    return ['chromium-1', 'chromium-2', 'webkit'].map((target, index) => {
        const webkit = target === 'webkit';
        const project = webkit ? 'storybook-webkit' : 'storybook-chromium';
        const shard = webkit ? null : { current: index + 1, total: 2 };
        const all = webkit
            ? report(project, null, [
                  ['w1', 'smoke one'],
                  ['w2', 'smoke two'],
              ])
            : clone(full);
        const selected = clone(all);
        selected.config.shard = shard;
        if (!webkit) selected.suites[0].specs = selected.suites[0].specs.filter((_, i) => i % 2 === index);
        const runtime = clone(selected);
        for (const spec of runtime.suites[0].specs) {
            const t = spec.tests[0];
            t.results = [{ retry: 0, status: t.expectedStatus === 'skipped' ? 'skipped' : 'passed', errors: [] }];
        }
        runtime.stats.expected = runtime.suites[0].specs.filter((s) => s.tests[0].expectedStatus === 'passed').length;
        runtime.stats.skipped = runtime.suites[0].specs.length - runtime.stats.expected;
        return seal({ all, selected, proof: collection(meta, target, all, selected), raw: JSON.stringify(runtime) });
    });
}
function mutateRaw(bundle, change) {
    const raw = JSON.parse(bundle.raw);
    change(raw);
    bundle.raw = JSON.stringify(raw);
    bundle.seal.reportSha256 = hash(bundle.raw);
}

test('complete disjoint Chromium and independent WebKit plus exact declared skips pass', () => {
    const out = aggregate(meta, fixture(), jobs);
    assert.equal(out.chromiumSelected, 5);
    assert.equal(out.webkitSelected, 2);
    assert.equal(
        out.totals.reduce((n, x) => n + x.skipped, 0),
        3
    );
});
test('configured retry final success is accepted and flaky count is explicit', () => {
    const bundles = fixture();
    mutateRaw(bundles[0], (r) => {
        r.suites[0].specs[0].tests[0].results = [
            { retry: 0, status: 'timedOut', errors: [{}] },
            { retry: 1, status: 'passed', errors: [] },
        ];
        r.suites[0].specs[0].tests[0].status = 'flaky';
        r.stats.expected--;
        r.stats.flaky++;
    });
    seal(bundles[0]);
    assert.equal(aggregate(meta, bundles, jobs).totals[0].flaky, 1);
});
for (const state of ['failure', 'cancelled', 'skipped', 'pending', undefined]) {
    for (const role of ['chromium', 'webkit']) {
        test(`${role} ${String(state)} blocks aggregate even with complete files`, () => {
            assert.throws(() => aggregate(meta, fixture(), { ...jobs, [role]: state }));
        });
    }
}
for (const field of ['head', 'revision', 'run', 'attempt']) {
    test(`stale ${field} cannot cross source/run/retry boundary`, () => {
        const bundles = fixture();
        bundles[0].proof.metadata[field] += '1';
        assert.throws(() => aggregate(meta, bundles, jobs));
    });
}
/** @type {Array<[string, (value: any) => void]>} */
const invalidBundleCases = [
    ['omitted artifact', (b) => b.pop()],
    [
        'duplicate target',
        (b) => {
            b[1] = clone(b[0]);
        },
    ],
    [
        'missing seal',
        (b) => {
            delete b[0].seal;
        },
    ],
    [
        'raw hash drift',
        (b) => {
            b[0].raw += ' ';
        },
    ],
    [
        'collection hash drift',
        (b) => {
            b[0].proof.selected.pop();
        },
    ],
    [
        'project metadata drift',
        (b) => {
            b[0].proof.project = 'storybook-webkit';
        },
    ],
    [
        'shard metadata drift',
        (b) => {
            b[0].proof.shard.current = 2;
        },
    ],
    [
        'incomplete collection',
        (b) => {
            b[0].all.suites[0].specs.pop();
        },
    ],
    [
        'selected source drift',
        (b) => {
            b[0].selected.suites[0].specs[0].title = 'different';
        },
    ],
];
for (const [name, change] of invalidBundleCases) {
    test(`${name} fails closed`, () => {
        const bundles = fixture();
        change(bundles);
        assert.throws(() => aggregate(meta, bundles, jobs));
    });
}
/** @type {Array<[string, (value: any) => void]>} */
const invalidResultCases = [
    [
        'missing result',
        (r) => {
            r.suites[0].specs.pop();
        },
    ],
    [
        'duplicate result',
        (r) => {
            r.suites[0].specs.push(clone(r.suites[0].specs[0]));
        },
    ],
    [
        'same count wrong identity',
        (r) => {
            r.suites[0].specs[0].id = 'wrong';
        },
    ],
    [
        'wrong project',
        (r) => {
            r.suites[0].specs[0].tests[0].projectName = 'storybook-webkit';
        },
    ],
    [
        'interrupted',
        (r) => {
            r.suites[0].specs[0].tests[0].results[0].status = 'interrupted';
        },
    ],
    [
        'runtime skip',
        (r) => {
            r.suites[0].specs[0].tests[0].results[0].status = 'skipped';
        },
    ],
    [
        'unexpected declared skip',
        (r) => {
            r.suites[0].specs[0].tests[0].expectedStatus = 'skipped';
        },
    ],
    [
        'new skip status',
        (r) => {
            r.suites[0].specs[0].tests[0].status = 'skipped';
        },
    ],
    [
        'empty attempt',
        (r) => {
            r.suites[0].specs[0].tests[0].results = [];
        },
    ],
    [
        'retry gap',
        (r) => {
            r.suites[0].specs[0].tests[0].results[0].retry = 1;
        },
    ],
    [
        'passed with error',
        (r) => {
            r.suites[0].specs[0].tests[0].results[0].errors = [{}];
        },
    ],
    [
        'global setup error',
        (r) => {
            r.errors = [{}];
        },
    ],
    [
        'inconsistent totals',
        (r) => {
            r.stats.expected++;
        },
    ],
    [
        'runner version drift',
        (r) => {
            r.config.version = 'next';
        },
    ],
    [
        'worker drift',
        (r) => {
            r.config.workers = 2;
        },
    ],
    [
        'retries drift',
        (r) => {
            r.config.projects[0].retries = 3;
        },
    ],
    [
        'shard drift',
        (r) => {
            r.config.shard.current = 2;
        },
    ],
];
for (const [name, change] of invalidResultCases) {
    test(`${name} cannot be sealed or aggregated`, () => {
        const bundles = fixture();
        mutateRaw(bundles[0], change);
        assert.throws(() => result(bundles[0].proof, bundles[0].raw));
        assert.throws(() => aggregate(meta, bundles, jobs));
    });
}
test('overlapping selected identities fail despite individually valid reports and seals', () => {
    const bundles = fixture();
    const b = bundles[1];
    b.selected = clone(bundles[0].selected);
    b.selected.config.shard.current = 2;
    b.proof = collection(meta, 'chromium-2', b.all, b.selected);
    const raw = JSON.parse(bundles[0].raw);
    raw.config.shard.current = 2;
    b.raw = JSON.stringify(raw);
    seal(b);
    assert.throws(() => aggregate(meta, bundles, jobs));
});
test('missing coverage fails despite valid reports and seals', () => {
    const bundles = fixture();
    const b = bundles[0];
    b.selected.suites[0].specs.shift();
    b.proof = collection(meta, 'chromium-1', b.all, b.selected);
    const raw = JSON.parse(b.raw);
    raw.suites[0].specs.shift();
    raw.stats.expected--;
    b.raw = JSON.stringify(raw);
    seal(b);
    assert.throws(() => aggregate(meta, bundles, jobs));
});
test('invalid head/run metadata is rejected without printing supplied data', () => {
    assert.throws(() => metadata({ CI_HEAD: 'SYNTHETIC_CANARY' }), /^Error: Storybook CI coverage proof rejected$/u);
});
