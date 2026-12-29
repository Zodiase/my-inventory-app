// Fixed local PURE/MEMORY runner. No caller-selected command, source, URI or native mode.
const path = require('node:path');
const { spawnSync } = require('node:child_process');
if (process.argv.length !== 2) {
    process.stderr.write('Source-tools runner accepts no arguments.\n');
    process.exit(2);
}
const root = path.resolve(__dirname, '../..');
try {
    require('./compiler.cjs').loadCompiler();
} catch {
    process.stderr.write(
        'Source-tools dependency check failed; expected declared project dependencies are missing or changed.\n'
    );
    process.exit(2);
}
const env = { TZ: 'UTC', LANG: 'C', NODE_DISABLE_COMPILE_CACHE: '1' };
function execute(args) {
    const result = spawnSync(process.execPath, args, {
        cwd: root,
        env,
        stdio: 'inherit',
        timeout: 60_000,
        killSignal: 'SIGTERM',
    });
    if (result.error || result.signal || result.status !== 0) {
        process.stderr.write('Fixed source-tools check failed or exceeded its deadline.\n');
        process.exit(result.status && result.status > 0 ? result.status : 1);
    }
}
execute([path.join(root, 'tools/agent-terminal-eligibility/build-semantics.cjs'), '--check']);
execute([
    '--test',
    path.join(root, 'tools/agent-terminal-eligibility/eligibility.test.mjs'),
    path.join(root, 'tools/agent-memory-plumbing/plumbing.test.mjs'),
    path.join(root, 'tools/agent-composition-characterization/composition.test.mjs'),
    path.join(root, 'tools/agent-representation-candidate/candidate.test.mjs'),
    path.join(root, 'tools/agent-representation-candidate/crossgate.test.mjs'),
]);
