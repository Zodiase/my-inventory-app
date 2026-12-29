'use strict';
const { assertNative, closed, digest } = require('./record.cjs');
const { NativeHeld, shaValid } = require('../wire-native/gate.cjs');
const { SOCKET, sterileEnv } = require('../wire-native/docker.cjs');
const { PINS } = require('../wire-w0/config.cjs');
const { validateOwnership } = require('./ownership.cjs');
const SETTINGS = '/Users/xh/Library/Group Containers/group.com.docker/settings-store.json';
function assertCommand(cap, exe, args, options) {
    if (
        exe !== '/usr/local/bin/docker' ||
        options.shell !== false ||
        args[0] !== '--host' ||
        args[1] !== SOCKET ||
        args[2] !== '--config' ||
        args[3] !== `/private/tmp/inventory-wire-w0-control-${cap.owner}/docker-config`
    )
        throw new NativeHeld('fixed_command');
    const a = args.slice(4);
    if (cap.phase() === 'cleanup') {
        if (
            !(
                (['container', 'volume'].includes(a[0]) && a[1] === 'inspect') ||
                a[0] === 'stop' ||
                a[0] === 'rm' ||
                (a[0] === 'volume' && a[1] === 'rm')
            )
        )
            throw new NativeHeld('cleanup_operation');
        cap.assertCleanupTarget(a.at(-1));
    } else cap.assertRun();
}
function createNativePorts(cap) {
    assertNative(cap);
    if (cap.surface !== 'host') throw new NativeHeld('port_surface');
    cap.assertRun(); // Before loading fs, process or timers or performing a probe.
    const fs = require('node:fs/promises'),
        path = require('node:path');
    const root = `/private/tmp/inventory-wire-w0-control-${cap.owner}`,
        bundleRoot = `/private/tmp/inventory-wire-w0-bundle-${cap.owner}`;
    const exec = require('./fixed-process.cjs').boundedExecutor({
        spawn: require('node:child_process').spawn,
        timers: { set: setTimeout, clear: clearTimeout },
    });
    const run = async (exe, args) => {
        assertNative(cap);
        const r = await exec(exe, args, { shell: false, env: sterileEnv(), timeoutMs: 20000, maxBytes: 1048576 });
        if (r.status !== 0) throw new NativeHeld('resource_unavailable');
        return r.stdout;
    };
    const read = async (file, max) => {
        const s = await fs.lstat(file);
        if (!s.isFile() || s.isSymbolicLink() || s.size > max) throw new NativeHeld('resource_unavailable');
        return fs.readFile(file, 'utf8');
    };
    const privateCommitted = new Set(),
        privatePending = new Set();
    const write = async (name, bytes) => {
        assertNative(cap);
        if (
            cap.phase() !== 'run' ||
            !/^(ownership-[0-9]{6}\.json|ownership-(probe|baseline)\.json|approval\.json|record\.json)$/u.test(name) ||
            bytes.length > 32768
        )
            throw new NativeHeld('control_path');
        privatePending.add(name);
        try {
            const fd = await fs.open(root + '/' + name, 'wx', 0o600);
            try {
                await fd.writeFile(bytes);
                await fd.sync();
            } finally {
                await fd.close();
            }
            const dir = await fs.open(root, 'r');
            try {
                await dir.sync();
            } finally {
                await dir.close();
            }
            privateCommitted.add(name);
        } finally {
            privatePending.delete(name);
        }
    };
    const exportStates = new Map();
    const exportIO = (phase) => {
        if (!['probe', 'baseline'].includes(phase)) throw new NativeHeld('export_invalid');
        const dir = root + '/entry-' + phase;
        const file = (name) => {
            if (
                ![
                    'approval.json',
                    'record.json',
                    'ownership-probe.json',
                    'ownership-baseline.json',
                    'ready.json',
                ].includes(name)
            )
                throw new NativeHeld('export_invalid');
            return dir + '/' + name;
        };
        return {
            async directory() {
                assertNative(cap);
                const st = await fs.lstat(dir);
                return { mode: st.mode & 0o777, symlink: st.isSymbolicLink() || !st.isDirectory() };
            },
            async names() {
                assertNative(cap);
                return fs.readdir(dir);
            },
            async read(name) {
                assertNative(cap);
                return read(file(name), 32768);
            },
            async stat(name) {
                assertNative(cap);
                const st = await fs.lstat(file(name));
                return { file: st.isFile(), symlink: st.isSymbolicLink(), mode: st.mode & 0o777, bytes: st.size };
            },
            async writeExclusive(name, bytes, mode) {
                assertNative(cap);
                cap.assertRun();
                if (mode !== 0o444 || bytes.length > 32768) throw new NativeHeld('export_invalid');
                const fd = await fs.open(file(name), 'wx', mode);
                try {
                    await fd.writeFile(bytes);
                    await fd.sync();
                } finally {
                    await fd.close();
                }
            },
            async sync() {
                assertNative(cap);
                const fd = await fs.open(dir, 'r');
                try {
                    await fd.sync();
                } finally {
                    await fd.close();
                }
            },
            async freeze(mode) {
                assertNative(cap);
                cap.assertRun();
                if (mode !== 0o555) throw new NativeHeld('export_invalid');
                await fs.chmod(dir, mode);
            },
        };
    };
    const io = {
        kind: 'native',
        async mkdirExclusive(p, mode) {
            assertNative(cap);
            if (cap.phase() !== 'run' || ![root, root + '/docker-config'].includes(p) || mode !== 0o700)
                throw new NativeHeld('control_path');
            await fs.mkdir(p, { mode, recursive: false });
        },
        async durableExclusive(p, bytes) {
            if (!p.startsWith(root + '/') || p.slice(root.length + 1).includes('/'))
                throw new NativeHeld('control_path');
            return write(p.slice(root.length + 1), bytes);
        },
        async writeControl(name, bytes) {
            throw new NativeHeld('version_export_required');
        },
        async execFixed(exe, args, options) {
            assertNative(cap);
            assertCommand(cap, exe, args, options);
            return exec(exe, args, { ...options, env: sterileEnv(), shell: false });
        },
    };
    const command = async (args) => {
        const r = await io.execFixed(
            '/usr/local/bin/docker',
            ['--host', SOCKET, '--config', root + '/docker-config', ...args],
            { shell: false, timeoutMs: 20000, maxBytes: 1048576 }
        );
        if (r.status !== 0) throw new NativeHeld('resource_unavailable');
        return r.stdout;
    };
    const context = () => ({ owner: cap.owner, recordHash: cap.record.recordHash, bundleManifest: cap.bundleHash });
    const hostBacking = async () => {
        assertNative(cap);
        if (cap.phase() !== 'run') throw new NativeHeld('resource_unavailable');
        // Selected nonsecret locator only; never log or return the settings object/other keys.
        const settingsText = await read(SETTINGS, 1048576);
        let settings;
        try {
            settings = JSON.parse(settingsText);
        } catch {
            throw new NativeHeld('resource_unavailable');
        }
        if (
            typeof settings.DataFolder !== 'string' ||
            !path.isAbsolute(settings.DataFolder) ||
            settings.DataFolder.includes('\0')
        )
            throw new NativeHeld('resource_unavailable');
        const raw = await fs.realpath(path.join(settings.DataFolder, 'Docker.raw')),
            s = await fs.lstat(raw);
        if (!s.isFile() || s.size <= 0) throw new NativeHeld('resource_unavailable');
        const pids = (await run('/usr/sbin/lsof', ['-t', '--', raw])).trim().split('\n');
        if (
            pids.length < 1 ||
            pids.length > 8 ||
            pids.some((p) => !/^[1-9][0-9]{0,9}$/u.test(p) || BigInt(p) > 2147483647n)
        )
            throw new NativeHeld('resource_unavailable');
        const socketPath = await fs.realpath('/Users/xh/.docker/run/docker.sock'),
            socketStat = await fs.lstat(socketPath);
        if (!socketStat.isSocket()) throw new NativeHeld('resource_unavailable');
        const socketPids = (await run('/usr/sbin/lsof', ['-t', '--', socketPath])).trim().split('\n');
        if (socketPids.some((p) => !/^[1-9][0-9]*$/u.test(p)) || !pids.every((p) => socketPids.includes(p)))
            throw new NativeHeld('resource_unavailable');
        const commands = (await run('/bin/ps', ['-p', pids.join(','), '-o', 'comm='])).trim().split('\n');
        if (
            commands.length !== pids.length ||
            commands.some((c) => c.trim() !== '/Applications/Docker.app/Contents/MacOS/com.docker.backend')
        )
            throw new NativeHeld('resource_unavailable');
        const stat = await fs.statfs(path.dirname(raw), { bigint: true });
        const available = require('./resources.cjs').freeBytes(stat);
        return {
            kind: 'native',
            socket: SOCKET,
            socketLinkHash: digest(Buffer.from(socketPath)),
            daemonPidHash: digest(Buffer.from([...pids].sort().join(','))),
            provenance: 'settings.DataFolder+active-backend-file+socket-lsof',
            backingPathHash: digest(Buffer.from(raw)),
            settingsHash: digest(Buffer.from(settings.DataFolder)),
            openByBackend: true,
            availableBytes: available,
            measuredAt: Date.now(),
        };
    };
    return Object.freeze({
        kind: 'native',
        io,
        record: cap.record,
        clock: {
            kind: 'native',
            now: () => Date.now(),
            sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
            async bound(fn, ms) {
                let timer;
                try {
                    return await Promise.race([
                        Promise.resolve().then(fn),
                        new Promise((_, reject) => {
                            timer = setTimeout(() => reject(new NativeHeld('operation_timeout_unknown')), ms);
                        }),
                    ]);
                } finally {
                    clearTimeout(timer);
                }
            },
        },
        bundle: {
            kind: 'native',
            verify(options) {
                assertNative(cap);
                return require('../wire-native/verify-bundle.cjs').verifyBundle(options);
            },
        },
        async profile() {
            const raw = await command(['info', '--format', '{{.OSType}}']);
            if (raw.trim() !== 'linux') throw new NativeHeld('capability_unavailable');
            for (const image of [PINS.mongoImage, PINS.runnerImage])
                if ((await command(['image', 'inspect', '--format', '{{.Id}}', image])).trim() !== image)
                    throw new NativeHeld('capability_unavailable');
            for (const [kind, name] of [
                ['volume', 'data'],
                ['volume', 'config'],
                ['container', 'anchor'],
                ['container', 'mongo'],
                ['container', 'runner'],
            ]) {
                const id = `inventory-wire-w0-${cap.owner}-${name}`,
                    r = await io.execFixed(
                        '/usr/local/bin/docker',
                        [
                            '--host',
                            SOCKET,
                            '--config',
                            root + '/docker-config',
                            kind,
                            'inspect',
                            '--format',
                            kind === 'volume' ? '{{.Name}}' : '{{.Id}}',
                            id,
                        ],
                        { shell: false, timeoutMs: 20000, maxBytes: 1048576 }
                    );
                const expected = [
                    `Error response from daemon: No such container: ${id}`,
                    `Error: No such object: ${id}`,
                    `Error response from daemon: get ${id}: no such volume`,
                ];
                if (r.status !== 1 || !expected.includes((r.stderr ?? '').trim()))
                    throw new NativeHeld('owner_not_fresh');
            }
            return { kind: 'native', pins: PINS };
        },
        hostBacking,
        async prepareControl() {
            assertNative(cap);
            cap.assertRun();
        },
        async preparePhase(phase) {
            assertNative(cap);
            cap.assertRun();
            if (!['probe', 'baseline'].includes(phase)) throw new NativeHeld('export_invalid');
            await fs.mkdir(root + '/entry-' + phase, { mode: 0o700, recursive: false });
            exportStates.set(phase, 'staging');
        },
        async publishPhase(phase, ownership) {
            if (exportStates.get(phase) !== 'staging') throw new NativeHeld('export_invalid');
            const result = await require('./export.cjs').freezeExport(exportIO(phase), {
                record: cap.record,
                phase,
                approval: cap.rawApproval,
                rawRecord: cap.rawRecord,
                ownership,
            });
            exportStates.set(phase, 'frozen');
            return result;
        },
        async assertPublished(phase) {
            return require('./export.cjs').validateFrozenExport(exportIO(phase), cap.record, phase);
        },
        async probe(anchorId, initial) {
            if (!cap.captured(anchorId)) throw new NativeHeld('uncaptured_identity');
            let text = '';
            if (initial) {
                const deadline = Date.now() + 20000;
                for (let n = 0; n < 20; n++) {
                    text = await command(['logs', '--tail', '1', anchorId]);
                    if (text.trim()) break;
                    if (Date.now() > deadline) throw new NativeHeld('probe_unavailable');
                    await new Promise((resolve) => setTimeout(resolve, 100));
                }
            } else text = await command(['exec', anchorId, 'node', '/fixture/integration-entry.cjs', 'probe-check']);
            try {
                return JSON.parse(text);
            } catch {
                throw new NativeHeld('probe_unavailable');
            }
        },
        async usage(anchorId) {
            if (!cap.captured(anchorId)) throw new NativeHeld('uncaptured_identity');
            try {
                return JSON.parse(await command(['exec', anchorId, 'node', '/fixture/integration-entry.cjs', 'usage']));
            } catch {
                throw new NativeHeld('resource_unavailable');
            }
        },
        async accounting(resources) {
            assertNative(cap);
            cap.assertRun();
            let layers = 0n,
                controlBytes = 0n;
            for (const resource of resources.filter((r) => r.kind === 'container' && r.captured)) {
                if (!cap.captured(resource.id)) throw new NativeHeld('uncaptured_identity');
                const raw = await command([
                    'container',
                    'inspect',
                    '--size',
                    '--format',
                    '{{json .SizeRw}}',
                    resource.id,
                ]);
                if (!/^(0|[1-9][0-9]*)\s*$/u.test(raw)) throw new NativeHeld('usage_unknown_or_excess');
                layers += BigInt(raw.trim());
            }
            const names = await fs.readdir(root);
            if (
                names.length > 16 ||
                [...privateCommitted].some((n) => !names.includes(n)) ||
                [...exportStates.keys()].some((p) => !names.includes('entry-' + p))
            )
                throw new NativeHeld('usage_unknown_or_excess');
            controlBytes += BigInt(privatePending.size) * 32768n;
            for (const name of names) {
                if (name === 'docker-config') continue;
                if (['entry-probe', 'entry-baseline'].includes(name)) {
                    const dir = await fs.lstat(root + '/' + name, { bigint: true });
                    if (
                        !dir.isDirectory() ||
                        dir.isSymbolicLink() ||
                        !(
                            (exportStates.get(name.slice(6)) === 'staging' &&
                                [0o700n, 0o555n].includes(dir.mode & 0o777n)) ||
                            (exportStates.get(name.slice(6)) === 'frozen' && (dir.mode & 0o777n) === 0o555n)
                        )
                    )
                        throw new NativeHeld('usage_unknown_or_excess');
                    controlBytes += dir.blocks * 512n;
                    const entries = await fs.readdir(root + '/' + name);
                    if (entries.length > 4) throw new NativeHeld('usage_unknown_or_excess');
                    for (const entry of entries) {
                        if (
                            ![
                                'record.json',
                                'approval.json',
                                'ownership-probe.json',
                                'ownership-baseline.json',
                                'ready.json',
                            ].includes(entry)
                        )
                            throw new NativeHeld('usage_unknown_or_excess');
                        const s = await fs.lstat(root + '/' + name + '/' + entry, { bigint: true });
                        if (!s.isFile() || s.isSymbolicLink() || (s.mode & 0o777n) !== 0o444n || s.size > 32768n)
                            throw new NativeHeld('usage_unknown_or_excess');
                        controlBytes += s.blocks * 512n;
                    }
                    continue;
                }
                if (privatePending.has(name)) continue;
                if (!privateCommitted.has(name)) throw new NativeHeld('usage_unknown_or_excess');
                if (
                    !/^(ownership-[0-9]{6}\.json|ownership-(probe|baseline)\.json|approval\.json|record\.json)$/u.test(
                        name
                    )
                )
                    throw new NativeHeld('usage_unknown_or_excess');
                const stat = await fs.lstat(root + '/' + name, { bigint: true });
                if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 32768n || stat.blocks < 0n)
                    throw new NativeHeld('usage_unknown_or_excess');
                controlBytes += stat.blocks * 512n;
            }
            return {
                kind: 'native',
                layersBytes: layers.toString(),
                controlBytes: controlBytes.toString(),
                logReserveBytes: '134217728',
                measuredAt: Date.now(),
            };
        },
        async mongoIdentity(id) {
            if (!cap.captured(id)) throw new NativeHeld('uncaptured_identity');
            const status = await command(['exec', id, '/bin/cat', '/proc/1/status']),
                uidMap = await command(['exec', id, '/bin/cat', '/proc/1/uid_map']),
                gidMap = await command(['exec', id, '/bin/cat', '/proc/1/gid_map']),
                executable = (await command(['exec', id, '/usr/bin/readlink', '/proc/1/exe'])).trim(),
                version = await command(['exec', id, 'mongod', '--version']);
            if (!version.startsWith('db version v4.4.29')) throw new NativeHeld('identity_unavailable');
            return {
                containerId: id,
                identity: require('./identity.cjs').parseIdentity(status, uidMap, gidMap, executable, '4.4.29'),
            };
        },
        async child(runnerId) {
            if (!cap.captured(runnerId)) throw new NativeHeld('uncaptured_identity');
            if ((await command(['wait', runnerId])).trim() !== '0') throw new NativeHeld('entry_unknown');
            return command(['logs', '--tail', '1', runnerId]);
        },
        async beginMeter(check, stop) {
            assertNative(cap);
            cap.assertRun();
            return require('./meter.cjs').startUsageMeter({
                check,
                stop,
                timers: { setTimeout, clearTimeout, setInterval, clearInterval },
            });
        },
    });
}
module.exports = { createNativePorts, SETTINGS, assertCommand };
