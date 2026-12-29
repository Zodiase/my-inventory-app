'use strict';
const fs = require('node:fs'),
    path = require('node:path'),
    crypto = require('node:crypto'),
    cp = require('node:child_process'),
    vm = require('node:vm');
const root = '/private/tmp/inventory-bd-1fp-wire-activation',
    base = '/private/tmp/inventory-bd-1fp-wire-resource-repair';
const evidence = root + '/docs/verification/bd-1fp-resource-contract/w0-source-activation';
const receipt = JSON.parse(fs.readFileSync(evidence + '/BUILD_RECEIPT.json'));
const old = '/private/tmp/inventory-wire-w0-bundle-7981cb9c-c349-49c6-9ba4-93f2ffad447c';
const hash = (b) => crypto.createHash('sha256').update(b).digest('hex');
const assert = require('node:assert/strict');
const raw = fs.readFileSync(receipt.root + '/manifest.json', 'utf8'),
    m = JSON.parse(raw),
    om = JSON.parse(fs.readFileSync(old + '/manifest.json'));
assert.equal(hash(raw), receipt.manifestSha256);
const { verifyPayload } = require(root + '/tools/wire-integration/payload.cjs');
const verify = verifyPayload(
    raw,
    {
        read: (n) => fs.readFileSync(receipt.root + '/' + n),
        stat: (n) => {
            const s = fs.lstatSync(receipt.root + '/' + n);
            return { file: s.isFile(), symlink: s.isSymbolicLink(), writable: !!(s.mode & 0o222) };
        },
    },
    { owner: m.owner, bundleManifest: receipt.manifestSha256 }
);
const changed = [];
assert.deepEqual(Object.keys(m.files), Object.keys(om.files));
let syntax = 0,
    total = 0;
for (const [n, meta] of Object.entries(m.files)) {
    const b = fs.readFileSync(receipt.root + '/' + n),
        s = fs.lstatSync(receipt.root + '/' + n);
    assert.equal(hash(b), meta.sha256);
    assert.equal(s.mode & 0o777, 0o444);
    total += b.length;
    if (hash(b) !== hash(fs.readFileSync(old + '/' + n))) changed.push(n);
    if (/\.(js|cjs)$/.test(n)) {
        if (/^export\s/m.test(b.toString())) new vm.SourceTextModule(b.toString(), { identifier: n });
        else new vm.Script(b.toString(), { filename: n });
        syntax++;
    }
}
assert.deepEqual(changed, ['tools/wire-integration/record.cjs']);
let dirs = 0;
function walk(d) {
    assert.equal(fs.lstatSync(d).mode & 0o777, 0o555);
    dirs++;
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) if (ent.isDirectory()) walk(d + '/' + ent.name);
}
walk(receipt.root);
let sourceMappings = 0;
for (const [n, h] of Object.entries(m.source)) {
    const p = n.startsWith('tools/') || n.startsWith('meteor-app/') ? path.join(root, n) : path.resolve(root, n);
    assert.equal(hash(fs.readFileSync(p)), h);
    sourceMappings++;
}
const protections = JSON.parse(
    fs.readFileSync(base + '/docs/verification/bd-1fp-resource-contract/w0-resource-roundtrip-repair/MANIFEST.json')
);
const protectedFiles = {};
for (const group of ['editedSource', 'protectedSource', 'artifactMappings'])
    for (const [n, h] of Object.entries(protections[group])) {
        if (n === 'tools/wire-integration/record.cjs') continue;
        assert.equal(hash(fs.readFileSync(root + '/' + n)), h);
        protectedFiles[n] = h;
    }
assert.equal(
    hash(fs.readFileSync(root + '/tools/wire-native/gate.cjs')),
    hash(fs.readFileSync(base + '/tools/wire-native/gate.cjs'))
);
const delta = cp.execFileSync('/usr/bin/git', ['diff', '--', 'tools/wire-integration/record.cjs'], {
    cwd: root,
    encoding: 'utf8',
});
assert(delta.includes('+const ACTIVE_APPROVAL = Object.freeze({'));
assert(!delta.includes('+const ACTIVE_W0'));
const out = {
    scope: 'LOCAL_SOURCE_ARTIFACT_ONLY',
    base: '55b4ea563084d6a4136bf8a25a45845e6d461ee6',
    manifestSha256: receipt.manifestSha256,
    payloadFiles: verify.fileCount,
    payloadBytes: total,
    sourceMappings,
    hostRuntimeMappings: Object.keys(verify.sources).length,
    changedPayload: changed,
    syntaxChecks: syntax,
    readonlyDirectories: dirs,
    protectedFiles,
    source: m.source,
    compiledFilesUnchanged: Object.keys(m.files).filter((n) => n.startsWith('compiled/')),
    historicalGateUnchanged: true,
    registryAccessed: false,
    runtimeExecuted: false,
};
fs.writeFileSync(evidence + '/ARTIFACT_VERIFICATION.json', JSON.stringify(out, null, 2) + '\n');
console.log(JSON.stringify({ ...out, protectedFiles: Object.keys(protectedFiles).length, source: undefined }));
