import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import ts from '/Volumes/Expansion/workspace/my-inventory-app/meteor-app/node_modules/typescript/lib/typescript.js';
const repo = '/private/tmp/inventory-bd-1fp-1',
    root = fs.mkdtempSync('/private/tmp/bd1fp-rs-');
fs.chmodSync(root, 0o755);
let rs, standalone, test;
const docker = (args, timeout = 30000) => {
    const r = spawnSync('/usr/local/bin/docker', args, { encoding: 'utf8', timeout });
    assert.equal(r.status, 0, 'Owned fixture Docker step failed');
    return r.stdout.trim();
};
const ownedVolumes = [];
const receipt = {
    root,
    source: spawnSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim(),
    uncommittedCandidate: true,
};
try {
    receipt.sourceHashes = Object.fromEntries(
        [
            'meteor-app/server/agent/scopedTransactionPrototype.ts',
            'meteor-app/server/agent/resourceScope.ts',
            'meteor-app/server/agent/service.ts',
            'scripts/support/scoped-commit-contract-red.cjs',
        ].map((file) => [
            file,
            crypto
                .createHash('sha256')
                .update(fs.readFileSync(path.join(repo, file)))
                .digest('hex'),
        ])
    );
    for (const f of ['service', 'resourceScope', 'scopedTransactionPrototype', 'deviceDetails']) {
        const p = path.join(repo, 'meteor-app', f === 'deviceDetails' ? 'imports/utility' : 'server/agent', f + '.ts');
        const s = fs.readFileSync(p, 'utf8').replaceAll('/imports/utility/deviceDetails', './deviceDetails');
        fs.writeFileSync(
            path.join(root, f + '.js'),
            ts.transpileModule(s, {
                compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
            }).outputText
        );
    }
    if (process.env.BD1FP_NEGATIVE_CONTROL === 'no-session') {
        const file = path.join(root, 'scopedTransactionPrototype.js');
        const old = fs.readFileSync(file, 'utf8');
        assert(old.includes('const opts = { session };'));
        fs.writeFileSync(file, old.replace('const opts = { session };', 'const opts = {};'));
        receipt.negativeControl = 'compiled-copy session propagation deliberately removed';
    }
    fs.copyFileSync(
        path.join(repo, 'scripts/support/scoped-commit-contract-red.cjs'),
        path.join(root, 'acceptance.cjs')
    );
    fs.copyFileSync(
        path.join(repo, 'scripts/support/scoped-commit-contract-child.cjs'),
        path.join(root, 'contract-child.cjs')
    );
    rs = docker([
        'run',
        '-d',
        '--rm',
        '--network',
        'none',
        '--name',
        'inventory-bd1fp-rs-test',
        '--label',
        'inventory.test.owner=bd-1fp.1',
        'mongo:4',
        'mongod',
        '--replSet',
        'bd1fp',
        '--bind_ip',
        '127.0.0.1',
        '--port',
        '27017',
    ]);
    let ready = false;
    for (let n = 0; n < 50; n++) {
        let r = spawnSync(
            '/usr/local/bin/docker',
            ['exec', rs, 'mongo', '--quiet', '--eval', 'db.adminCommand({ping:1}).ok'],
            { encoding: 'utf8', timeout: 5000 }
        );
        if (r.status === 0) {
            ready = true;
            break;
        }
        await new Promise((r) => setTimeout(r, 200));
    }
    assert(ready, 'Owned Mongo readiness failed');
    docker([
        'exec',
        rs,
        'mongo',
        '--quiet',
        '--eval',
        "rs.initiate({_id:'bd1fp',members:[{_id:0,host:'127.0.0.1:27017'}]})",
    ]);
    ready = false;
    for (let n = 0; n < 60; n++) {
        let r = spawnSync(
            '/usr/local/bin/docker',
            ['exec', rs, 'mongo', '--quiet', '--eval', 'db.isMaster().ismaster'],
            { encoding: 'utf8', timeout: 5000 }
        );
        if (r.stdout.trim() === 'true') {
            ready = true;
            break;
        }
        await new Promise((r) => setTimeout(r, 200));
    }
    assert(ready, 'Owned RS election failed');
    standalone = docker([
        'run',
        '-d',
        '--rm',
        '--network',
        'container:' + rs,
        '--name',
        'inventory-bd1fp-standalone-test',
        '--label',
        'inventory.test.owner=bd-1fp.1',
        'mongo:4',
        'mongod',
        '--bind_ip',
        '127.0.0.1',
        '--port',
        '27018',
    ]);
    for (let n = 0; n < 50; n++) {
        const r = spawnSync(
            '/usr/local/bin/docker',
            ['exec', standalone, 'mongo', '--port', '27018', '--quiet', '--eval', 'db.adminCommand({ping:1}).ok'],
            { encoding: 'utf8', timeout: 5000 }
        );
        if (r.status === 0) break;
        if (n === 49) throw Error('Standalone readiness');
        await new Promise((r) => setTimeout(r, 200));
    }
    test = docker([
        'create',
        '--network',
        'container:' + rs,
        '--read-only',
        '--name',
        'inventory-bd1fp-node-test',
        '--label',
        'inventory.test.owner=bd-1fp.1',
        '--mount',
        'type=bind,source=' + root + ',target=/fixture,readonly',
        '--mount',
        'type=bind,source=/Volumes/Expansion/workspace/my-inventory-app/meteor-app/node_modules,target=/deps,readonly',
        '--env',
        'NODE_PATH=/deps',
        '--env',
        'BD1FP_ONLY_ABORT=' + (process.env.BD1FP_NEGATIVE_CONTROL === 'no-session' ? '1' : '0'),
        '--entrypoint',
        'node',
        'inventory-release:4139bc8',
        '/fixture/acceptance.cjs',
    ]);
    const inspect = JSON.parse(docker(['inspect', rs, standalone, test]));
    assert(inspect.every((c) => Object.keys(c.HostConfig.PortBindings ?? {}).length === 0));
    assert.equal(inspect[0].HostConfig.NetworkMode, 'none');
    receipt.fixtureIds = { rs, standalone, test };
    receipt.runtime = inspect.map((c) => ({
        id: c.Id,
        image: c.Image,
        network: c.HostConfig.NetworkMode,
        bindings: c.HostConfig.PortBindings,
        mounts: c.Mounts.map((m) => ({ type: m.Type, name: m.Name, target: m.Destination, readWrite: m.RW })),
    }));
    for (const c of inspect) for (const m of c.Mounts) if (m.Type === 'volume') ownedVolumes.push(m.Name);
    const r = spawnSync('/usr/local/bin/docker', ['start', '-a', test], { encoding: 'utf8', timeout: 120000 });
    receipt.testExit = r.status;
    receipt.stdout = r.stdout.trim();
    receipt.stderr = r.stderr.trim();
    fs.writeFileSync('/private/tmp/bd1fp-contract-red-result.json', JSON.stringify(receipt, null, 2) + '\n');
    assert.equal(r.status, 1, 'Expected current c3 protocol characterization to remain RED');
    assert.equal(JSON.parse(r.stdout).allExpectedRed, true);
    receipt.expectedRed = true;
    console.log(r.stdout.trim());
} finally {
    for (const id of [test, standalone, rs].filter(Boolean)) {
        const r = spawnSync('/usr/local/bin/docker', ['rm', '-f', '-v', id], { encoding: 'utf8', timeout: 30000 });
        if (r.status !== 0 && !r.stderr.includes('No such container')) throw Error('Owned fixture cleanup failed');
    }
    for (const name of ownedVolumes)
        assert.notEqual(
            spawnSync('/usr/local/bin/docker', ['volume', 'inspect', name], { encoding: 'utf8' }).status,
            0,
            'Owned anonymous volume retained'
        );
    receipt.cleanup = { ownedFixturesRemoved: true, noPublishedPorts: true, noHouseholdConnections: true };
    receipt.cleanup.ownedAnonymousVolumesRemoved = ownedVolumes.length;
    fs.writeFileSync('/private/tmp/bd1fp-contract-red-harness-receipt.json', JSON.stringify(receipt, null, 2) + '\n');
}
