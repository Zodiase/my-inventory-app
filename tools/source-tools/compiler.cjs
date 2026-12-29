// Developer source-tools dependency gate; no app/driver/server import or fallback.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '../..');
const pins = require('./COMPILER_PINS.json');
const functional = require('./FUNCTIONAL_PINS.json');
const compilerPaths = [
    'meteor-app/package.json',
    'meteor-app/package-lock.json',
    'meteor-app/node_modules/typescript/package.json',
    'meteor-app/node_modules/typescript/lib/typescript.js',
];
const functionalPaths = [
    'tools/agent-terminal-eligibility/eligibility.ts',
    'tools/agent-terminal-eligibility/pinned-semantics.mjs',
    'tools/agent-memory-plumbing/plumbing.ts',
    'tools/agent-representation-candidate/candidate.ts',
];
function verifyFunctionalSources() {
    if (JSON.stringify(Object.keys(functional.files).sort()) !== JSON.stringify([...functionalPaths].sort()))
        throw Error('Source-tools fixed component list mismatch.');
    for (const relative of functionalPaths) {
        const bytes = fs.readFileSync(path.join(root, relative)),
            pin = functional.files[relative];
        if (bytes.length !== pin.bytes || createHash('sha256').update(bytes).digest('hex') !== pin.sha256)
            throw Error('Source-tools accepted component bytes drifted.');
    }
}
function loadCompiler() {
    verifyFunctionalSources();
    if (JSON.stringify(Object.keys(pins.files).sort()) !== JSON.stringify([...compilerPaths].sort()))
        throw Error('Source-tools fixed dependency list mismatch.');
    for (const [relative, pin] of Object.entries(pins.files)) {
        const bytes = fs.readFileSync(path.join(root, relative));
        if (bytes.length !== pin.bytes || createHash('sha256').update(bytes).digest('hex') !== pin.sha256)
            throw Error('Source-tools dependency provenance mismatch; review the pinned project dependencies.');
    }
    const app = JSON.parse(fs.readFileSync(path.join(root, 'meteor-app/package.json'), 'utf8'));
    const lock = JSON.parse(fs.readFileSync(path.join(root, 'meteor-app/package-lock.json'), 'utf8'));
    const installed = JSON.parse(
        fs.readFileSync(path.join(root, 'meteor-app/node_modules/typescript/package.json'), 'utf8')
    );
    if (
        app.devDependencies?.typescript !== lock.packages?.['']?.devDependencies?.typescript ||
        installed.version !== pins.typescriptVersion ||
        installed.version !== lock.packages?.['node_modules/typescript']?.version
    )
        throw Error('Source-tools TypeScript declaration/lock/version mismatch.');
    const compiler = require(path.join(root, 'meteor-app/node_modules/typescript'));
    if (compiler.version !== pins.typescriptVersion) throw Error('Source-tools compiler version mismatch.');
    return compiler;
}
module.exports = { loadCompiler, verifyFunctionalSources };
