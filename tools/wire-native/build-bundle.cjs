'use strict';
/** Explicit LOCAL compilation/copy only. Default call has no fs/compiler/dependency access. */
function buildBundle(options = {}) {
    if (options.prepare !== true) return { status: 'not-built' };
    const { ownerValid, NativeHeld } = require('./gate.cjs');
    if (!ownerValid(options.owner) || Object.keys(options).some((k) => !['prepare', 'owner'].includes(k)))
        throw new NativeHeld('invalid_build');
    const fs = require('node:fs'),
        path = require('node:path'),
        crypto = require('node:crypto');
    const repo = path.resolve(__dirname, '../..'),
        deps = '/Volumes/Expansion/workspace/my-inventory-app/meteor-app/node_modules',
        out = '/private/tmp/inventory-wire-w0-bundle-' + options.owner;
    const versions = {
        mongodb: '4.17.2',
        bson: '4.7.2',
        'mongodb-connection-string-url': '2.6.0',
        socks: '2.8.9',
        buffer: '5.7.1',
        'whatwg-url': '11.0.0',
        'ip-address': '10.2.0',
        'smart-buffer': '4.2.0',
        'base64-js': '1.5.1',
        ieee754: '1.2.1',
        tr46: '3.0.0',
        'webidl-conversions': '7.0.0',
        punycode: '2.3.1',
    };
    const source = {},
        files = {};
    const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
    const { PINS } = require('../wire-w0/config.cjs');
    const pinnedSources = {
        'tools/wire-codec/codec.cjs': PINS.codec,
        'meteor-app/server/agent/preparedMutationPrototype.ts': PINS.writerSource,
    };
    for (const [name, expected] of Object.entries(pinnedSources))
        if (hash(fs.readFileSync(path.join(repo, name))) !== expected) throw new NativeHeld('source_drift');
    for (const [name, expected] of [
        ['mongodb', PINS.driver],
        ['bson', PINS.bson],
    ])
        if (hash(fs.readFileSync(path.join(deps, name, 'package.json'))) !== expected)
            throw new NativeHeld('dependency_drift');
    if (fs.existsSync(out)) throw new NativeHeld('build_path_exists');
    fs.mkdirSync(out, { mode: 0o700 });
    const put = (relative, bytes) => {
        if (relative.includes('..') || path.isAbsolute(relative)) throw new NativeHeld('invalid_build_path');
        const target = path.join(out, relative);
        fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
        fs.writeFileSync(target, bytes, { flag: 'wx', mode: 0o400 });
        files[relative] = { bytes: bytes.length, sha256: hash(bytes) };
    };
    const copy = (from, to) => {
        const stat = fs.lstatSync(from);
        if (!stat.isFile() || stat.isSymbolicLink()) throw new NativeHeld('unreviewed_build_file');
        const bytes = fs.readFileSync(from);
        source[path.relative(repo, from)] = hash(bytes);
        put(to, bytes);
    };
    for (const folder of ['wire-codec', 'wire-w0', 'wire-native'])
        for (const name of fs.readdirSync(path.join(repo, 'tools', folder)).sort())
            if (name.endsWith('.cjs') && !name.endsWith('.test.cjs') && name !== 'build-bundle.cjs')
                copy(path.join(repo, 'tools', folder, name), 'tools/' + folder + '/' + name);
    const ts = require(deps + '/typescript');
    for (const name of [
        'service',
        'resourceScope',
        'preparedMutationPrototype',
        'preparedMutationBackend',
        'deviceDetails',
    ]) {
        const from = path.join(
                repo,
                'meteor-app',
                name === 'deviceDetails' ? 'imports/utility' : 'server/agent',
                name + '.ts'
            ),
            text = fs.readFileSync(from, 'utf8');
        source[path.relative(repo, from)] = hash(Buffer.from(text));
        const js = ts.transpileModule(text.replaceAll('/imports/utility/deviceDetails', './deviceDetails'), {
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
        }).outputText;
        put('compiled/' + name + '.js', Buffer.from(js));
    }
    const walk = (from, to) => {
        for (const item of fs.readdirSync(from, { withFileTypes: true })) {
            if (item.isSymbolicLink()) throw new NativeHeld('unreviewed_build_symlink');
            if (item.isDirectory()) walk(path.join(from, item.name), to + '/' + item.name);
            else if (/\.(js|cjs|json)$/u.test(item.name)) copy(path.join(from, item.name), to + '/' + item.name);
        }
    };
    for (const [name, version] of Object.entries(versions)) {
        const root = path.join(deps, name),
            meta = JSON.parse(fs.readFileSync(root + '/package.json', 'utf8'));
        if (meta.version !== version) throw new NativeHeld('dependency_drift');
        copy(root + '/package.json', 'node_modules/' + name + '/package.json');
        for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
            if (entry.isSymbolicLink()) throw new NativeHeld('unreviewed_build_symlink');
            if (entry.isDirectory() && ['lib', 'build', 'dist'].includes(entry.name))
                walk(root + '/' + entry.name, 'node_modules/' + name + '/' + entry.name);
            else if (entry.isFile() && (/\.(js|cjs)$/u.test(entry.name) || /^licen[cs]e/iu.test(entry.name)))
                copy(root + '/' + entry.name, 'node_modules/' + name + '/' + entry.name);
        }
    }
    put(
        'w0-entry.cjs',
        Buffer.from(
            "'use strict';\nPromise.resolve(require('./tools/wire-native/entry.cjs').cli(process.argv.slice(2))).then(result=>{if(result.status==='held')process.exitCode=78;else if(result.status==='baseline')process.stdout.write(JSON.stringify(result)+'\\n');}).catch(()=>{process.exitCode=78;});\n"
        )
    );
    put(
        'inert-anchor.cjs',
        Buffer.from(
            "'use strict';\nPromise.resolve(require('./tools/wire-native/entry.cjs').cli(process.argv.slice(2))).then(result=>{if(result.status==='held')process.exitCode=78;else if(result.status==='baseline')process.stdout.write(JSON.stringify(result)+'\\n');}).catch(()=>{process.exitCode=78;});\n"
        )
    );
    const manifest = {
        kind: 'W0_LOCAL_BUNDLE_SOURCE_ONLY',
        base: '52fef8acf26602fbb9fde33443309c41123b0bad',
        owner: options.owner,
        versions,
        pins: PINS,
        compilerVersion: ts.version,
        source,
        files,
        activation: 'HELD; native CLI has no approved contract',
        secretsOrEnvironmentCopied: false,
    };
    const bytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
    fs.writeFileSync(out + '/manifest.json', bytes, { flag: 'wx', mode: 0o400 });
    const freeze = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const p = dir + '/' + entry.name;
            if (entry.isDirectory()) freeze(p);
            else fs.chmodSync(p, 0o444);
        }
        fs.chmodSync(dir, 0o555);
    };
    freeze(out);
    return {
        status: 'built-local-only',
        root: out,
        manifestSha256: hash(bytes),
        fileCount: Object.keys(files).length,
        bytes: Object.values(files).reduce((n, f) => n + f.bytes, 0),
        runtimeExecuted: false,
    };
}
module.exports = { buildBundle };
