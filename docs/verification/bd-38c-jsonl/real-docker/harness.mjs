import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import ts from '/Volumes/Expansion/workspace/my-inventory-app/meteor-app/node_modules/typescript/lib/typescript.js';
const repo = '/private/tmp/inventory-bd-38c',
    root = fs.mkdtempSync('/private/tmp/bd38c-real-');
fs.chmodSync(root, 0o700);
fs.mkdirSync(path.join(root, 'code'), { mode: 0o755 });
for (const file of ['service', 'http', 'tagHierarchy', 'deviceDetails']) {
    const source = fs.readFileSync(
        path.join(
            repo,
            'meteor-app',
            file === 'service' || file === 'http' ? 'server/agent' : 'imports/utility',
            file + '.ts'
        ),
        'utf8'
    );
    fs.writeFileSync(
        path.join(root, 'code', file + '.js'),
        ts.transpileModule(source.replace('/imports/utility/deviceDetails', './deviceDetails'), {
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
        }).outputText,
        { mode: 0o644 }
    );
}
const tests = fs.readFileSync(path.join(repo, 'scripts/agent-interface.test.mjs'), 'utf8');
const fixture = tests.slice(tests.indexOf('function fixture()'), tests.indexOf('\nconst source ='));
fs.writeFileSync(
    path.join(root, 'code/server.cjs'),
    `const assert=require('node:assert/strict');const http=require('node:http');const {createAgentService,version,identityKey,AgentError}=require('./service');const {tagIdsIncludingDescendants}=require('./tagHierarchy');const {createAgentHandler}=require('./http');\n${fixture}\n(async()=>{const f=fixture();await f.execute({op:'create',requestId:'real-seed',source:{system:'synthetic',reference:'real-docker-proof'},item:{name:'Synthetic bench device',isContainer:false}});let injected=false;const unlock=f.backend.unlock;f.backend.unlock=async id=>{await unlock(id);if(id==='real-persist-500'&&!injected){injected=true;throw Error('synthetic post-completion unlock failure')}};const requests=[];const handler=createAgentHandler(process.env.INVENTORY_AGENT_TOKEN,async request=>{requests.push({op:request.op,requestId:request.requestId,name:request.name});return f.execute(request)});http.createServer((req,res)=>{if(req.url==='/metrics'){res.end(JSON.stringify({requests,items:f.items.size,events:[...f.events.values()].map(e=>({id:e._id,status:e.status}))}));return}handler(req,res)}).listen(3000,'127.0.0.1')})().catch(()=>process.exit(1));`,
    { mode: 0o644 }
);
const image = 'sha256:1898d4a5faea00281665b4292384302bde068ebbb1cd953148dadcf09b24f56d';
const compose = {
    name: 'inventory-bd38c-real',
    services: {
        meteorapp: {
            image,
            pull_policy: 'never',
            entrypoint: ['node', '/fixture/server.cjs'],
            network_mode: 'none',
            read_only: true,
            environment: { INVENTORY_AGENT_TOKEN: '${BD38C_SYNTHETIC_TOKEN}' },
            volumes: [{ type: 'bind', source: path.join(root, 'code'), target: '/fixture', read_only: true }],
            labels: { 'inventory.test.owner': 'bd-38c-real-proof' },
        },
    },
};
fs.writeFileSync(path.join(root, 'docker-compose.yml'), JSON.stringify(compose, null, 2));
fs.writeFileSync(path.join(root, '.env'), 'BD38C_SYNTHETIC_TOKEN=' + crypto.randomBytes(32).toString('hex') + '\n', {
    mode: 0o600,
});
const docker = (args, input) => {
    const r = spawnSync('/usr/local/bin/docker', args, { input, encoding: 'utf8', timeout: 60000 });
    assert.equal(r.status, 0, 'Docker fixture operation failed');
    return r.stdout;
};
const cp = ['compose', '--project-directory', root, '-f', path.join(root, 'docker-compose.yml')];
let id;
const receipt = {
    source: spawnSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim(),
    base: '4139bc8d0b8472a58b2993410695814446f5413d',
    fixture:
        'actual Docker + compiled current HTTP/service + synthetic in-memory backend; not Meteor/Mongo or durability',
    network: 'none; zero published ports; synthetic token stays in fixture environment',
    image,
    root,
    checks: {},
};
try {
    docker([...cp, 'up', '-d', '--no-build', '--pull', 'never']);
    id = docker([...cp, 'ps', '--status', 'running', '-q', 'meteorapp']).trim();
    assert.match(id, /^[a-f0-9]{64}$/);
    for (let n = 0; n < 30; n++) {
        const r = spawnSync(
            '/usr/local/bin/docker',
            [
                'exec',
                id,
                'node',
                '-e',
                "fetch('http://127.0.0.1:3000/metrics').then(r=>r.json()).then(x=>process.stdout.write(JSON.stringify({ready:x.items===1}))).catch(()=>process.exit(1))",
            ],
            { encoding: 'utf8', timeout: 3000 }
        );
        if (r.status === 0 && JSON.parse(r.stdout).ready) break;
        if (n === 29) throw Error('Fixture readiness failed');
    }
    const c = JSON.parse(docker(['inspect', id]))[0];
    assert.equal(c.HostConfig.NetworkMode, 'none');
    assert.equal(Object.keys(c.HostConfig.PortBindings ?? {}).length, 0);
    receipt.containerId = id;
    const cli = path.join(repo, 'scripts/inventory-agent.mjs');
    const invoke = (rows, batch = true, mutation = false) => {
        const args = [
            cli,
            '--project-dir',
            root,
            ...(batch ? ['--jsonl'] : []),
            ...(mutation ? ['--allow-mutation'] : []),
        ];
        const t = performance.now();
        const r = spawnSync('/opt/homebrew/bin/node', args, {
            input: rows.map(JSON.stringify).join('\n') + '\n',
            encoding: 'utf8',
            timeout: 60000,
        });
        return {
            status: r.status,
            elapsedMs: performance.now() - t,
            frames: r.stdout.trim().split('\n').filter(Boolean).map(JSON.parse),
        };
    };
    const source = { system: 'synthetic', reference: 'real-docker-proof' };
    const create = {
        op: 'create',
        requestId: 'real-normal-create',
        source,
        item: {
            name: 'Synthetic batch-created',
            isContainer: false,
            properties: { model: 'Harbor ZX-04', serialNumber: '00001234' },
        },
    };
    const out = invoke(
        [create, { op: 'get', itemId: 'no-such-synthetic-record' }, { op: 'lookup', name: 'Synthetic batch-created' }],
        true,
        true
    );
    assert.equal(out.status, 1);
    assert.equal(out.frames.length, 3);
    assert.equal(out.frames[0].response.result.item.properties.serialNumber, '00001234');
    assert.equal(out.frames[1].status, 404);
    assert.equal(out.frames[2].response.result.items.length, 1);
    receipt.checks.createKnownRejectionContinuation = true;
    const replay = invoke([create], true, true);
    assert.equal(replay.status, 0);
    assert.equal(replay.frames[0].response.replayed, true);
    assert.equal(replay.frames[0].response.result.item._id, out.frames[0].response.result.item._id);
    receipt.checks.originalIdReplay = true;
    const persisted = {
        ...create,
        requestId: 'real-persist-500',
        item: { name: 'Synthetic after-write error', isContainer: false },
    };
    const stop = invoke([persisted, { op: 'lookup', name: 'must-not-run-after-500' }], true, true);
    assert.equal(stop.status, 75);
    assert.equal(stop.frames.length, 1);
    assert.equal(stop.frames[0].status, 500);
    assert.equal(stop.frames[0].response.error.code, 'internal_error');
    assert.equal(stop.frames[0].error.code, 'response_uncertain');
    const replay500 = invoke([persisted], true, true);
    assert.equal(replay500.status, 0);
    assert.equal(replay500.frames[0].response.replayed, true);
    const metrics = JSON.parse(
        docker([
            'exec',
            id,
            'node',
            '-e',
            "fetch('http://127.0.0.1:3000/metrics').then(r=>r.text()).then(x=>process.stdout.write(x))",
        ])
    );
    assert(!metrics.requests.some((r) => r.name === 'must-not-run-after-500'));
    assert.equal(metrics.items, 3);
    assert(metrics.events.every((e) => e.status === 'completed'));
    receipt.checks.actualPostCompletion500StopsAndSameIdReplay = true;
    const n = 10,
        samples = [];
    const query = { op: 'lookup', name: 'Synthetic bench device' };
    const countExec = (start, end) =>
        docker([
            'events',
            '--since',
            start,
            '--until',
            end,
            '--filter',
            'container=' + id,
            '--filter',
            'event=exec_create',
            '--format',
            '{{json .}}',
        ])
            .trim()
            .split('\n')
            .filter(Boolean).length;
    for (let trial = 0; trial < 3; trial++) {
        let start = new Date().toISOString(),
            t = performance.now();
        for (let i = 0; i < n; i++) {
            const r = invoke([query], false);
            assert.equal(r.status, 0);
            assert.equal(r.frames[0].result.items.length, 1);
        }
        let elapsed = performance.now() - t,
            end = new Date().toISOString();
        const singleExec = countExec(start, end);
        start = new Date().toISOString();
        const r = invoke(Array(n).fill(query));
        end = new Date().toISOString();
        assert.equal(r.status, 0);
        assert.equal(r.frames.length, n);
        assert(r.frames.every((f) => f.response.result.items.length === 1));
        const batchExec = countExec(start, end);
        assert.equal(singleExec, n);
        assert.equal(batchExec, 1);
        samples.push({
            trial: trial + 1,
            requests: n,
            singleMs: elapsed,
            batchMs: r.elapsedMs,
            singleDockerExecEvents: singleExec,
            batchDockerExecEvents: batchExec,
            speedup: elapsed / r.elapsedMs,
        });
    }
    receipt.benchmark = {
        samples,
        medianSpeedup: samples.map((x) => x.speedup).sort((a, b) => a - b)[1],
        launchAccounting:
            'Daemon exec_create events measured10 versus1 per trial. CLI source starts10 Compose exec processes versus one Compose ps + one Docker exec for JSONL.',
        limits: 'Docker-only synthetic in-memory HTTP/service. No Meteor/Mongo, search provider, household data, restart durability or production-throughput claim.',
    };
    receipt.passed = true;
} finally {
    if (id) {
        docker([...cp, 'down', '--remove-orphans']);
        receipt.cleanup = {
            ownedContainerAbsent:
                spawnSync('/usr/local/bin/docker', ['inspect', id], { encoding: 'utf8' }).status !== 0,
            noVolumesCreated: true,
        };
    }
    fs.rmSync(path.join(root, '.env'), { force: true });
    receipt.syntheticCredentialFileRemoved = true;
    fs.writeFileSync('/private/tmp/bd38c-real-proof-receipt.json', JSON.stringify(receipt, null, 2) + '\n');
}
console.log(JSON.stringify(receipt));
