import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
const repo = '/private/tmp/inventory-bd-1fp-1',
    require = createRequire(import.meta.url),
    ts = require(repo + '/meteor-app/node_modules/typescript');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'semantic-history-proof-'));
try {
    const hashes = {};
    for (const f of [
        'service',
        'resourceScope',
        'preparedMutationPrototype',
        'preparedMutationBackend',
        'deviceDetails',
    ]) {
        const p = repo + '/meteor-app/' + (f === 'deviceDetails' ? 'imports/utility/' : 'server/agent/') + f + '.ts';
        let source = fs.readFileSync(p, 'utf8');
        if (process.env.PROOF_BASELINE === '86425ad' && f === 'preparedMutationPrototype') {
            const r = spawnSync(
                'git',
                ['-C', repo, 'show', '86425ad:meteor-app/server/agent/preparedMutationPrototype.ts'],
                { encoding: 'utf8' }
            );
            if (r.status !== 0) throw Error('Historical source unavailable');
            source = r.stdout;
        }
        hashes[f] = crypto.createHash('sha256').update(source).digest('hex');
        fs.writeFileSync(
            root + '/' + f + '.js',
            ts.transpileModule(source.replaceAll('/imports/utility/deviceDetails', './deviceDetails'), {
                compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
            }).outputText
        );
    }
    const run = require(repo + '/scripts/support/prepared-history-proof.cjs');
    const result = await run({
        ...require(root + '/preparedMutationPrototype.js'),
        ...require(root + '/service.js'),
        ...require(root + '/resourceScope.js'),
    });
    console.log(JSON.stringify({ ...result, sourceHashes: hashes }));
} finally {
    fs.rmSync(root, { recursive: true, force: true });
}
