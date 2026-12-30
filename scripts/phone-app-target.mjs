/** Test-lane configuration guard only. Flags and source pins are not OS ownership proof. */
export const PHONE_APP_CONFIG_SHA256 = '6b1c3d7bdf8fd7b6dda6f25a701025c8089ab64c3bddea5786a7258f6a5dc82d';
export function assertPhoneAppTarget(input) {
    const reject = () => {
        throw new Error('Phone App hosted target rejected before mutation');
    };
    const env = input.env;
    if (!['chromium', 'iPhone', 'iPad'].includes(input.project)) reject();
    if (input.baseURL !== 'http://localhost:3000') reject();
    if (input.pageURL !== null) {
        try {
            if (new URL(input.pageURL).origin !== 'http://localhost:3000') reject();
        } catch {
            reject();
        }
    }
    if (
        input.configHash !== PHONE_APP_CONFIG_SHA256 ||
        input.configPath !== `${env.GITHUB_WORKSPACE}/playwright.config.js` ||
        env.GITHUB_WORKSPACE !== '/home/runner/work/my-inventory-app/my-inventory-app' ||
        input.cwd !== env.GITHUB_WORKSPACE
    )
        reject();
    if (input.workers !== 1 || input.retries !== 2 || input.fullyParallel !== false || input.forbidOnly !== true)
        reject();
    if (
        env.CI !== 'true' ||
        env.GITHUB_ACTIONS !== 'true' ||
        env.RUNNER_ENVIRONMENT !== 'github-hosted' ||
        env.RUNNER_OS !== 'Linux'
    )
        reject();
    if (
        env.GITHUB_REPOSITORY !== 'Zodiase/my-inventory-app' ||
        env.GITHUB_WORKFLOW !== 'App Tests' ||
        env.GITHUB_JOB !== 'app-e2e'
    )
        reject();
    if (env.PHONE_APP_TEST_LANE !== 'app-tests-owned-loopback-v1' || env.PHONE_APP_TEST_PROJECT !== input.project)
        reject();
    if (!/^[a-f0-9]{40}$/u.test(env.PHONE_APP_TEST_HEAD ?? '') || !/^[a-f0-9]{40}$/u.test(env.GITHUB_SHA ?? ''))
        reject();
    if (
        env.PHONE_APP_TEST_REVISION !== env.GITHUB_SHA ||
        env.PHONE_APP_TEST_RUN !== env.GITHUB_RUN_ID ||
        env.PHONE_APP_TEST_ATTEMPT !== env.GITHUB_RUN_ATTEMPT
    )
        reject();
    if (
        ![env.GITHUB_RUN_ID, env.GITHUB_RUN_ATTEMPT].every(
            (x) => typeof x === 'string' && /^[1-9][0-9]{0,19}$/u.test(x)
        )
    )
        reject();
    if (
        env.INVENTORY_SEARCH_URL !== 'http://127.0.0.1:7700' ||
        env.INVENTORY_SEARCH_API_KEY !== 'inventory-search-ci-key-at-least-32-characters' ||
        env.INVENTORY_SEARCH_INDEX !== `inventory_app_e2e_${input.project}`
    )
        reject();
    const search = new Set(['INVENTORY_SEARCH_URL', 'INVENTORY_SEARCH_API_KEY', 'INVENTORY_SEARCH_INDEX']);
    for (const key of Object.keys(env)) {
        if (
            key.startsWith('PLAYWRIGHT_') ||
            key.startsWith('MONGO') ||
            key.startsWith('NAS_MONGO') ||
            (key.startsWith('INVENTORY_SEARCH_') && !search.has(key))
        )
            reject();
    }
    for (const key of [
        'METEOR_LOCAL_DIR',
        'ROOT_URL',
        'PORT',
        'E2E_RESET_DATABASE',
        'INVENTORY_AGENT_TOKEN',
        'NODE_OPTIONS',
        'NODE_PATH',
    ]) {
        if (env[key] !== undefined) reject();
    }
    return { laneChecked: true, runtimeOwnershipProven: false };
}
