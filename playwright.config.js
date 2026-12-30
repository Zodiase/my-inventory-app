/**
 * Orchestrates Playwright projects and their local Meteor and Storybook servers.
 * The servers stay loopback-only so remote development must use an explicit
 * trusted tunnel; test behavior and application fixtures belong in the specs.
 */
import { defineConfig, devices } from '@playwright/test';
import { shouldIncludeHostedPhoneAppTests } from './scripts/phone-app-target.mjs';

const localPhoneAppTestIgnore = shouldIncludeHostedPhoneAppTests(process.env)
    ? []
    : [/tests\/e2e\/app\/phone-form-actions\.spec\.ts$/];

const cliArgs = process.argv.slice(2);
const cliArgText = cliArgs.join(' ');
const selectedProjects = cliArgs.flatMap((arg, index) => {
    if (arg.startsWith('--project=')) {
        return [arg.slice('--project='.length)];
    }

    if (arg === '--project' && cliArgs[index + 1]) {
        return [cliArgs[index + 1]];
    }

    return [];
});
const appProjects = new Set(['chromium', 'iPad', 'iPhone']);
const hasAppTestPath = cliArgText.includes('tests/e2e/app');
const hasStorybookTestPath = cliArgText.includes('tests/e2e/storybook');
const isAppOnlyRun =
    (hasAppTestPath && !hasStorybookTestPath) ||
    (selectedProjects.length > 0 && selectedProjects.every((project) => appProjects.has(project)));
const isStorybookOnlyRun =
    (hasStorybookTestPath && !hasAppTestPath) ||
    (selectedProjects.length > 0 &&
        selectedProjects.every((project) => ['storybook-chromium', 'storybook-webkit'].includes(project)));
const appPort = process.env.PLAYWRIGHT_APP_PORT ?? '3000';
const appBaseURL = process.env.PLAYWRIGHT_APP_BASE_URL ?? `http://localhost:${appPort}`;
const externalSearchConfiguration = [
    process.env.INVENTORY_SEARCH_URL,
    process.env.INVENTORY_SEARCH_API_KEY,
    process.env.INVENTORY_SEARCH_INDEX,
];
if (externalSearchConfiguration.some(Boolean) && !externalSearchConfiguration.every(Boolean)) {
    throw new Error(
        'Set INVENTORY_SEARCH_URL, INVENTORY_SEARCH_API_KEY, and INVENTORY_SEARCH_INDEX together for Playwright.'
    );
}
const usesExternalSearch = externalSearchConfiguration.every(Boolean);
const searchUrl = process.env.INVENTORY_SEARCH_URL ?? 'http://127.0.0.1:7700';
const searchApiKey = process.env.INVENTORY_SEARCH_API_KEY ?? 'inventory-search-playwright-key-at-least-32-characters';
const searchIndex = process.env.INVENTORY_SEARCH_INDEX ?? 'inventory_app_e2e_local';
const meteorLocalDir =
    process.env.PLAYWRIGHT_METEOR_LOCAL_DIR === undefined
        ? ''
        : ` METEOR_LOCAL_DIR=${JSON.stringify(process.env.PLAYWRIGHT_METEOR_LOCAL_DIR)}`;

const appWebServer = {
    command: `env -u MONGO_URL -u NAS_MONGO_URL E2E_RESET_DATABASE=1${meteorLocalDir} meteor run --port 127.0.0.1:${appPort}`,
    url: appBaseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 120 * 1000, // 2 minutes for Meteor to start
    stdout: 'pipe',
    stderr: 'pipe',
    cwd: './meteor-app',
    env: {
        // Public synthetic credential for this disposable, loopback-only test app.
        INVENTORY_AGENT_TOKEN: 'inventory-playwright-synthetic-agent-token',
        INVENTORY_SEARCH_URL: searchUrl,
        INVENTORY_SEARCH_API_KEY: searchApiKey,
        INVENTORY_SEARCH_INDEX: searchIndex,
    },
};

const searchWebServer = {
    command:
        'docker run --rm --name inventory-playwright-search -p 127.0.0.1:7700:7700 -e MEILI_ENV -e MEILI_NO_ANALYTICS -e MEILI_MASTER_KEY getmeili/meilisearch:v1.37.0',
    url: `${searchUrl.replace(/\/$/u, '')}/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 120 * 1000,
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
        MEILI_ENV: 'production',
        MEILI_NO_ANALYTICS: 'true',
        MEILI_MASTER_KEY: searchApiKey,
    },
};

const storybookWebServer = {
    command: 'npm run storybook',
    url: 'http://localhost:6006',
    reuseExistingServer: !process.env.CI,
    timeout: 120 * 1000,
    stdout: 'pipe',
    stderr: 'pipe',
    cwd: './meteor-app',
};

const webServer = [
    ...(isStorybookOnlyRun ? [] : [...(usesExternalSearch ? [] : [searchWebServer]), appWebServer]),
    ...(isAppOnlyRun ? [] : [storybookWebServer]),
];

/**
 * Playwright configuration for testing the Meteor inventory app.
 *
 * See https://playwright.dev/docs/test-configuration
 */
export default defineConfig({
    testDir: './tests/e2e',

    /* App E2E tests share a single Meteor database and reset it between tests. */
    /* Keep runs serial by default unless explicitly overridden. */
    fullyParallel: false,

    /* Fail the build on CI if you accidentally left test.only in the source code */
    forbidOnly: !!process.env.CI,

    /* Retry on CI only */
    retries: process.env.CI ? 2 : 0,

    /* Shared DB reset helpers are not safe under parallel workers. */
    workers: process.env.PLAYWRIGHT_WORKERS ? Number(process.env.PLAYWRIGHT_WORKERS) : 1,

    /* Reporter to use */
    reporter: 'html',

    /* Shared settings for all the projects below */
    use: {
        /* Base URL to use in actions like `await page.goto('/')` */
        baseURL: appBaseURL,

        /* Collect trace when retrying the failed test */
        trace: 'on-first-retry',

        /* Take screenshot on failure */
        screenshot: 'only-on-failure',

        /* Video on first retry */
        video: 'retain-on-failure',
    },

    /* Configure projects for major browsers and mobile devices */
    projects: [
        {
            name: 'chromium',
            testIgnore: [/tests\/e2e\/storybook\/.*\.spec\.ts/, ...localPhoneAppTestIgnore],
            use: { ...devices['Desktop Chrome'] },
        },
        {
            name: 'iPad',
            testIgnore: [
                /tests\/e2e\/storybook\/.*\.spec\.ts/,
                /tests\/e2e\/app\/import-export\.spec\.ts/,
                ...localPhoneAppTestIgnore,
            ],
            use: {
                ...devices['iPad Pro 11'],
                hasTouch: true,
            },
        },
        {
            name: 'iPhone',
            testIgnore: [
                /tests\/e2e\/storybook\/.*\.spec\.ts/,
                /tests\/e2e\/app\/import-export\.spec\.ts/,
                ...localPhoneAppTestIgnore,
            ],
            use: {
                ...devices['iPhone 13'],
                hasTouch: true,
            },
        },
        /* Storybook component testing project */
        {
            name: 'storybook-chromium',
            use: {
                ...devices['Desktop Chrome'],
                baseURL: process.env.STORYBOOK_BASE_URL ?? 'http://localhost:6006',
            },
            testMatch: /tests\/e2e\/storybook\/.*\.spec\.ts/,
            testIgnore: /.*\.webkit\.spec\.ts/,
        },
        {
            name: 'storybook-webkit',
            use: {
                ...devices['Desktop Safari'],
                baseURL: process.env.STORYBOOK_BASE_URL ?? 'http://localhost:6006',
            },
            testMatch: /tests\/e2e\/storybook\/.*\.webkit\.spec\.ts/,
        },
    ],

    /* Run your local dev servers before starting the tests */
    // Skip webServer if PLAYWRIGHT_SKIP_WEBSERVER is set (for running tests against already-running servers)
    ...(process.env.PLAYWRIGHT_SKIP_WEBSERVER
        ? {}
        : {
              webServer,
          }),
});
