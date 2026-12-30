import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
    assertPhoneAppTarget,
    PHONE_APP_CONFIG_SHA256,
    shouldIncludeHostedPhoneAppTests,
} from './phone-app-target.mjs';
const valid = () => ({
    project: 'chromium',
    baseURL: 'http://localhost:3000',
    pageURL: null,
    configHash: PHONE_APP_CONFIG_SHA256,
    configPath: '/home/runner/work/my-inventory-app/my-inventory-app/playwright.config.js',
    cwd: '/home/runner/work/my-inventory-app/my-inventory-app',
    workers: 1,
    retries: 2,
    fullyParallel: false,
    forbidOnly: true,
    env: {
        PLAYWRIGHT_TEST: '1',
        GITHUB_WORKSPACE: '/home/runner/work/my-inventory-app/my-inventory-app',
        CI: 'true',
        GITHUB_ACTIONS: 'true',
        RUNNER_ENVIRONMENT: 'github-hosted',
        RUNNER_OS: 'Linux',
        GITHUB_REPOSITORY: 'Zodiase/my-inventory-app',
        GITHUB_WORKFLOW: 'App Tests',
        GITHUB_JOB: 'app-e2e',
        PHONE_APP_TEST_LANE: 'app-tests-owned-loopback-v1',
        PHONE_APP_TEST_PROJECT: 'chromium',
        PHONE_APP_TEST_HEAD: 'a'.repeat(40),
        GITHUB_SHA: 'b'.repeat(40),
        PHONE_APP_TEST_REVISION: 'b'.repeat(40),
        GITHUB_RUN_ID: '1',
        PHONE_APP_TEST_RUN: '1',
        GITHUB_RUN_ATTEMPT: '2',
        PHONE_APP_TEST_ATTEMPT: '2',
        INVENTORY_SEARCH_URL: 'http://127.0.0.1:7700',
        INVENTORY_SEARCH_API_KEY: 'inventory-search-ci-key-at-least-32-characters',
        INVENTORY_SEARCH_INDEX: 'inventory_app_e2e_chromium',
    },
});
for (const project of ['chromium', 'iPhone', 'iPad'])
    test(`${project} declared hosted route is a configuration candidate only`, () => {
        const p = valid();
        p.project = project;
        p.env.PHONE_APP_TEST_PROJECT = project;
        p.env.INVENTORY_SEARCH_INDEX = `inventory_app_e2e_${project}`;
        p.pageURL = 'http://localhost:3000/items/synthetic';
        assert.deepEqual(assertPhoneAppTarget(p), { laneChecked: true, runtimeOwnershipProven: false });
    });
for (const baseURL of [
    'http://household.invalid:3000',
    'http://localhost:3101',
    'http://127.0.0.1:3102',
    'http://remote:3000',
    'http://localhost:3000/other',
])
    test(`nonstandard base ${baseURL} is rejected`, () =>
        assert.throws(() => assertPhoneAppTarget({ ...valid(), baseURL })));
for (const key of [
    'PLAYWRIGHT_SKIP_WEBSERVER',
    'PLAYWRIGHT_APP_BASE_URL',
    'PLAYWRIGHT_APP_PORT',
    'PLAYWRIGHT_METEOR_LOCAL_DIR',
    'PLAYWRIGHT_WORKERS',
    'MONGO_URL',
    'MONGO_OPLOG_URL',
    'NAS_MONGO_URL',
    'METEOR_LOCAL_DIR',
    'ROOT_URL',
    'PORT',
    'E2E_RESET_DATABASE',
    'INVENTORY_AGENT_TOKEN',
    'NODE_OPTIONS',
    'NODE_PATH',
    'INVENTORY_SEARCH_OTHER',
])
    test(`${key} override rejects even when empty`, () => {
        const p = valid();
        p.env[key] = '';
        assert.throws(() => assertPhoneAppTarget(p));
    });
for (const key of [
    'CI',
    'GITHUB_ACTIONS',
    'RUNNER_ENVIRONMENT',
    'RUNNER_OS',
    'GITHUB_REPOSITORY',
    'GITHUB_WORKFLOW',
    'GITHUB_JOB',
    'PHONE_APP_TEST_LANE',
    'PHONE_APP_TEST_PROJECT',
    'PHONE_APP_TEST_HEAD',
    'PHONE_APP_TEST_REVISION',
    'PHONE_APP_TEST_RUN',
    'PHONE_APP_TEST_ATTEMPT',
    'INVENTORY_SEARCH_URL',
    'INVENTORY_SEARCH_API_KEY',
    'INVENTORY_SEARCH_INDEX',
])
    test(`${key} provenance drift is rejected without echoing data`, () => {
        const p = valid();
        p.env[key] = 'SYNTHETIC_CANARY';
        assert.throws(() => assertPhoneAppTarget(p), /^Error: Phone App hosted target rejected before mutation$/u);
    });
for (const key of ['configHash', 'configPath', 'workers', 'retries', 'fullyParallel', 'forbidOnly'])
    test(`${key} startup configuration drift rejects`, () => {
        const p = valid();
        p[key] = null;
        assert.throws(() => assertPhoneAppTarget(p));
    });
test('page navigation cannot redirect guarded helpers to another origin', () =>
    assert.throws(() =>
        assertPhoneAppTarget({ ...valid(), pageURL: 'http://household.invalid:3000/items/synthetic' })
    ));
test('rejection precedes the modeled reset/seed callback', () => {
    let mutations = 0;
    const p = valid();
    p.env.CI = 'false';
    assert.throws(() => {
        assertPhoneAppTarget(p);
        mutations++;
    });
    assert.equal(mutations, 0);
});
test('unproven or mismatched workspace cannot supply the expected source path', () => {
    for (const change of [
        (p) => {
            p.env.GITHUB_WORKSPACE = undefined;
        },
        (p) => {
            p.cwd = '/synthetic/foreign';
        },
        (p) => {
            p.configPath = undefined;
        },
    ]) {
        const p = valid();
        change(p);
        assert.throws(() => assertPhoneAppTarget(p));
    }
});

for (const marker of [undefined, '', '0', 'true', 'false', '2', '01'])
    test(`wrong or missing worker marker ${String(marker)} rejects before modeled mutation`, () => {
        const input = valid();
        if (marker === undefined) delete input.env.PLAYWRIGHT_TEST;
        else input.env.PLAYWRIGHT_TEST = marker;
        let mutations = 0;
        assert.throws(() => {
            assertPhoneAppTarget(input);
            mutations++;
        }, /^Error: Phone App hosted target rejected before mutation$/u);
        assert.equal(mutations, 0);
    });

for (const key of ['PLAYWRIGHT_TEST_MODE', 'PLAYWRIGHT_TESTS', 'PLAYWRIGHT_INTERNAL'])
    test(`worker marker does not admit another prefix override ${key}`, () => {
        const input = valid();
        input.env[key] = '1';
        assert.throws(() => assertPhoneAppTarget(input));
    });

test('clean local selection and the internal worker marker alone exclude hosted-only cases', () => {
    assert.equal(shouldIncludeHostedPhoneAppTests({}), false);
    assert.equal(shouldIncludeHostedPhoneAppTests({ PLAYWRIGHT_TEST: '1' }), false);
    assert.equal(shouldIncludeHostedPhoneAppTests({ PLAYWRIGHT_TEST: 'wrong' }), false);
});

for (const key of ['CI', 'GITHUB_ACTIONS', 'PHONE_APP_TEST_LANE', 'PHONE_APP_TEST_UNKNOWN'])
    for (const marker of [undefined, '', 'false', 'bad', 'true'])
        test(`${key} presence ${String(marker)} retains cases; malformed target remains rejected`, () => {
            const env = { PLAYWRIGHT_TEST: '1', [key]: marker };
            assert.equal(shouldIncludeHostedPhoneAppTests(env), true);
            assert.throws(() => assertPhoneAppTarget({ ...valid(), env }));
        });

test('valid marked lane retains cases and exact worker configuration remains only a candidate', () => {
    const input = valid();
    assert.equal(shouldIncludeHostedPhoneAppTests(input.env), true);
    assert.deepEqual(assertPhoneAppTarget(input), { laneChecked: true, runtimeOwnershipProven: false });
});

test('malformed selector input never silently drops the guarded cases', () => {
    for (const input of [null, undefined, false, 0, '']) assert.equal(shouldIncludeHostedPhoneAppTests(input), true);
});

test('root config integrity pin covers the complete actual file', () => {
    const bytes = readFileSync(new URL('../playwright.config.js', import.meta.url));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), PHONE_APP_CONFIG_SHA256);
});
