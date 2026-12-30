/** Exact-head collection/result accounting for the fixed Storybook CI jobs. */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const TARGETS = Object.freeze(['chromium-1', 'chromium-2', 'webkit']);
const VERSION = '1.56.1';
const SKIPS = new Set([
    'c38cf90533ce8f2661e5-6f54f4bef721a53d18b7|storybook/ItemForm.spec.ts|should validate name length limit',
    '115dcaacce525c978ec4-3c3453066e5aca9909c3|storybook/TouchButton.spec.ts|should meet minimum touch target size (44x44px)',
    '115dcaacce525c978ec4-3867abeb785b2679d94f|storybook/TouchButton.spec.ts|should display loading state',
]);
const fail = () => {
    throw new Error('Storybook CI coverage proof rejected');
};
const demand = (value) => {
    if (!value) fail();
};
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const hash = (value) => createHash('sha256').update(value).digest('hex');
const projectFor = (target) => (target === 'webkit' ? 'storybook-webkit' : 'storybook-chromium');
const shardFor = (target) => (target === 'webkit' ? null : { current: Number(target.at(-1)), total: 2 });

export function metadata(env) {
    const value = {
        schema: 1,
        head: env.CI_HEAD,
        revision: env.CI_REVISION,
        run: env.GITHUB_RUN_ID,
        attempt: env.GITHUB_RUN_ATTEMPT,
    };
    demand([value.head, value.revision].every((s) => typeof s === 'string' && /^[a-f0-9]{40}$/u.test(s)));
    demand([value.run, value.attempt].every((s) => typeof s === 'string' && /^[1-9][0-9]{0,19}$/u.test(s)));
    return value;
}

/** Native JSON reporter fields only; never evaluate report text or raw errors. */
export function rows(report, project, shard, list) {
    demand(report?.config?.version === VERSION && report.config.workers === 1);
    demand(equal(report.config.shard, shard));
    demand(Array.isArray(report.errors) && report.errors.length === 0);
    const config = report.config.projects?.find((p) => p.name === project);
    demand(config?.retries === 2 && config.repeatEach === 1);
    demand(Array.isArray(report.suites));
    const found = [];
    function visit(suites, parents) {
        for (const suite of suites) {
            demand(typeof suite.title === 'string' && Array.isArray(suite.specs));
            const titles = [...parents, suite.title];
            for (const spec of suite.specs) {
                demand(typeof spec.id === 'string' && spec.id.length > 0);
                demand(typeof spec.file === 'string' && /^storybook\/[^/]+\.spec\.ts$/u.test(spec.file));
                demand(Number.isSafeInteger(spec.line) && spec.line > 0);
                demand(Number.isSafeInteger(spec.column) && spec.column > 0 && typeof spec.title === 'string');
                demand(Array.isArray(spec.tests) && spec.tests.length === 1);
                const test = spec.tests[0];
                demand(test.projectName === project && test.projectId === project);
                const declaredSkip =
                    project === 'storybook-chromium' && SKIPS.has(`${spec.id}|${spec.file}|${spec.title}`);
                demand(test.expectedStatus === (declaredSkip ? 'skipped' : 'passed'));
                demand(Array.isArray(test.results));
                if (list) demand(test.results.length === 0);
                found.push({
                    key: JSON.stringify([project, spec.id, spec.file, spec.line, spec.column, ...titles, spec.title]),
                    expectedStatus: test.expectedStatus,
                    test,
                    ok: spec.ok,
                });
            }
            if (suite.suites !== undefined) {
                demand(Array.isArray(suite.suites));
                visit(suite.suites, titles);
            }
        }
    }
    visit(report.suites, []);
    demand(found.length > 0 && new Set(found.map((x) => x.key)).size === found.length);
    return found.sort((a, b) => a.key.localeCompare(b.key));
}

const identities = (found) => found.map(({ key, expectedStatus }) => ({ key, expectedStatus }));

export function collection(meta, target, all, selected) {
    demand(TARGETS.includes(target));
    const project = projectFor(target);
    const complete = identities(rows(all, project, null, true));
    const chosen = identities(rows(selected, project, shardFor(target), true));
    const completeMap = new Map(complete.map((x) => [x.key, x.expectedStatus]));
    demand(chosen.every((x) => completeMap.get(x.key) === x.expectedStatus));
    if (target === 'webkit') demand(equal(complete, chosen) && complete.length === 2);
    else demand(complete.filter((x) => x.expectedStatus === 'skipped').length === SKIPS.size);
    return { metadata: meta, target, project, shard: shardFor(target), complete, selected: chosen };
}

export function result(proof, raw) {
    demand(TARGETS.includes(proof.target));
    const report = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const actual = rows(report, projectFor(proof.target), shardFor(proof.target), false);
    demand(equal(identities(actual), proof.selected));
    let passed = 0;
    let skipped = 0;
    let flaky = 0;
    for (const row of actual) {
        const { test } = row;
        demand(row.ok === true && test.results.length >= 1 && test.results.length <= 3);
        demand(test.results.every((r, i) => r.retry === i));
        if (row.expectedStatus === 'skipped') {
            demand(test.status === 'skipped' && test.results.length === 1 && test.results[0].status === 'skipped');
            skipped++;
        } else {
            const last = test.results.at(-1);
            demand(last.status === 'passed' && Array.isArray(last.errors) && last.errors.length === 0 && !last.error);
            demand(test.results.slice(0, -1).every((r) => ['failed', 'timedOut'].includes(r.status)));
            demand(test.status === (test.results.length === 1 ? 'expected' : 'flaky'));
            if (test.results.length > 1) flaky++;
            else passed++;
        }
    }
    demand(report.stats?.expected === passed && report.stats.skipped === skipped);
    demand(report.stats.flaky === flaky && report.stats.unexpected === 0);
    return { passed, flaky, skipped, total: actual.length };
}

export function aggregate(meta, bundles, jobs) {
    demand(jobs.chromium === 'success' && jobs.webkit === 'success');
    demand(Array.isArray(bundles) && bundles.length === TARGETS.length);
    const indexed = new Map();
    const totals = [];
    for (const bundle of bundles) {
        const { proof, seal, raw, all, selected } = bundle;
        demand(TARGETS.includes(proof.target) && !indexed.has(proof.target));
        demand(equal(proof.metadata, meta) && equal(seal.metadata, meta));
        demand(seal.target === proof.target && seal.reportSha256 === hash(raw));
        demand(seal.collectionSha256 === hash(JSON.stringify(proof)));
        demand(proof.project === projectFor(proof.target) && equal(proof.shard, shardFor(proof.target)));
        demand(equal(proof, collection(meta, proof.target, all, selected)));
        const counts = result(proof, raw);
        demand(equal(counts, seal.counts));
        indexed.set(proof.target, proof);
        totals.push({ target: proof.target, ...counts });
    }
    const one = indexed.get('chromium-1');
    const two = indexed.get('chromium-2');
    const webkit = indexed.get('webkit');
    demand(equal(one.complete, two.complete));
    const union = [...one.selected, ...two.selected].sort((a, b) => a.key.localeCompare(b.key));
    demand(new Set(union.map((x) => x.key)).size === union.length && equal(union, one.complete));
    demand(equal(webkit.selected, webkit.complete));
    return { metadata: meta, chromiumSelected: union.length, webkitSelected: webkit.selected.length, totals };
}

function main() {
    const [mode, target, ...extra] = process.argv.slice(2);
    demand(extra.length === 0 && (mode === 'aggregate' ? target === undefined : TARGETS.includes(target)));
    const meta = metadata(process.env);
    const dir = (name) => resolve('.ci-storybook', name);
    const read = (name, file) => readFileSync(resolve(dir(name), file), 'utf8');
    const json = (name, file) => JSON.parse(read(name, file));
    const write = (name, file, value) =>
        writeFileSync(resolve(dir(name), file), `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' });
    if (mode === 'collect') {
        write(
            target,
            'collection.json',
            collection(meta, target, json(target, 'all.json'), json(target, 'selected.json'))
        );
    } else if (mode === 'seal') {
        const proof = json(target, 'collection.json');
        demand(equal(proof.metadata, meta) && proof.target === target);
        const raw = read(target, 'results.json');
        write(target, 'seal.json', {
            metadata: meta,
            target,
            reportSha256: hash(raw),
            collectionSha256: hash(JSON.stringify(proof)),
            counts: result(proof, raw),
        });
    } else if (mode === 'aggregate') {
        const summary = aggregate(
            meta,
            TARGETS.map((name) => ({
                proof: json(name, 'collection.json'),
                seal: json(name, 'seal.json'),
                raw: read(name, 'results.json'),
                all: json(name, 'all.json'),
                selected: json(name, 'selected.json'),
            })),
            { chromium: process.env.CHROMIUM_RESULT, webkit: process.env.WEBKIT_RESULT }
        );
        console.log(JSON.stringify(summary));
    } else fail();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        main();
    } catch {
        console.error('Storybook CI coverage proof rejected');
        process.exitCode = 1;
    }
}
