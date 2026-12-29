'use strict';
const { NativeHeld, shaValid } = require('../wire-native/gate.cjs');
const { BOUNDS } = require('../wire-w0/config.cjs');
const { closed } = require('./record.cjs');
const fail = () => {
    throw new NativeHeld('resource_unavailable');
};
const integer = (v) => typeof v === 'string' && /^(0|[1-9][0-9]{0,24})$/u.test(v);
function availableMemory(text) {
    if (typeof text !== 'string' || Buffer.byteLength(text) > 65536) fail();
    const rows = text.split('\n').filter((x) => x.startsWith('MemAvailable:'));
    if (rows.length !== 1 || !/^MemAvailable:\s+([1-9][0-9]*) kB$/u.test(rows[0])) fail();
    return (BigInt(rows[0].match(/^MemAvailable:\s+([1-9][0-9]*) kB$/u)[1]) * 1024n).toString();
}
const freeBytes = (s) => {
    if (!s || typeof s.bavail !== 'bigint' || typeof s.bsize !== 'bigint' || s.bavail <= 0n || s.bsize <= 0n) fail();
    return (s.bavail * s.bsize).toString();
};
async function observeProbe(io, context, { empty = true } = {}) {
    try {
        const identity = await require('./identity.cjs').observeIdentity(io);
        const memory = availableMemory(await io.readText('/proc/meminfo', 65536));
        const cap = await io.readText('/sys/fs/cgroup/memory.max', 128);
        if (!/^[1-9][0-9]*\n?$/u.test(cap) || BigInt(cap.trim()) !== 268435456n) fail();
        const mounts = await io.readText('/proc/self/mountinfo', 131072),
            volumes = [];
        for (const [role, path] of [
            ['data', '/probe-data'],
            ['config', '/probe-config'],
        ]) {
            const lines = mounts.split('\n').filter((x) => x.split(' ')[4] === path);
            if (lines.length !== 1) fail();
            const [left, right] = lines[0].split(' - '),
                parts = left.split(' ');
            if (!right || !parts[5].split(',').includes('ro') || right.split(' ')[0] !== 'ext4') fail();
            const stat = await io.lstat(path);
            if (
                !stat.isDirectory() ||
                stat.isSymbolicLink() ||
                stat.uid !== 0n ||
                stat.gid !== 0n ||
                (stat.mode & 0o022n) !== 0n
            )
                fail();
            if (empty && (await io.listBounded(path, 1)).length !== 0) fail();
            const fs = await io.statfs(path);
            if (fs.type !== 0xef53n) fail();
            volumes.push({
                role,
                path,
                mountId: parts[0],
                availableBytes: freeBytes(fs),
                empty: empty ? true : null,
                uid: Number(stat.uid),
                gid: Number(stat.gid),
                mode: (stat.mode & 0o777n).toString(8),
            });
        }
        if (volumes[0].mountId === volumes[1].mountId) fail();
        return {
            schema: 'w0-probe/v1',
            owner: context.owner,
            recordHash: context.recordHash,
            bundleManifest: context.bundleManifest,
            anchorId: context.anchorId,
            ownershipHash: context.ownershipHash,
            kind: context.kind,
            measuredAt: io.now(),
            identity,
            memory: { source: '/proc/meminfo:MemAvailable:kB', availableBytes: memory, cgroupCapBytes: cap.trim() },
            volumes,
        };
    } catch {
        fail();
    }
}
function positiveResources(probe, host, expected, now, { requireEmpty = true } = {}) {
    if (
        !closed(probe, [
            'schema',
            'owner',
            'recordHash',
            'bundleManifest',
            'anchorId',
            'ownershipHash',
            'kind',
            'measuredAt',
            'memory',
            'identity',
            'volumes',
        ]) ||
        probe.schema !== 'w0-probe/v1' ||
        probe.kind !== expected.kind ||
        !['owner', 'recordHash', 'bundleManifest', 'anchorId', 'ownershipHash'].every(
            (k) => probe[k] === expected[k]
        ) ||
        !['recordHash', 'bundleManifest', 'anchorId', 'ownershipHash'].every((k) => shaValid(expected[k])) ||
        !Number.isSafeInteger(probe.measuredAt) ||
        !Number.isSafeInteger(now) ||
        probe.measuredAt > now ||
        now - probe.measuredAt > 2000
    )
        fail();
    require('./identity.cjs').validateIdentity(probe.identity, '/usr/local/bin/node');
    if (
        !closed(probe.memory, ['source', 'availableBytes', 'cgroupCapBytes']) ||
        probe.memory.source !== '/proc/meminfo:MemAvailable:kB' ||
        !integer(probe.memory.availableBytes) ||
        BigInt(probe.memory.availableBytes) < BigInt(BOUNDS.minMemory) ||
        probe.memory.cgroupCapBytes !== '268435456'
    )
        fail();
    if (
        !Array.isArray(probe.volumes) ||
        probe.volumes.length !== 2 ||
        !['data', 'config'].every((role) =>
            probe.volumes.some(
                (v) =>
                    closed(v, ['role', 'path', 'mountId', 'availableBytes', 'empty', 'uid', 'gid', 'mode']) &&
                    v.uid === 0 &&
                    v.gid === 0 &&
                    /^[0-7]{3}$/u.test(v.mode) &&
                    (BigInt('0o' + v.mode) & 0o022n) === 0n &&
                    v.role === role &&
                    v.path === '/probe-' + role &&
                    /^[1-9][0-9]*$/u.test(v.mountId) &&
                    integer(v.availableBytes) &&
                    BigInt(v.availableBytes) >= BigInt(BOUNDS.minDisk) &&
                    (requireEmpty ? v.empty === true : v.empty === null)
            )
        ) ||
        new Set(probe.volumes.map((v) => v.mountId)).size !== 2
    )
        fail();
    if (
        !closed(host, [
            'kind',
            'socket',
            'socketLinkHash',
            'daemonPidHash',
            'provenance',
            'backingPathHash',
            'settingsHash',
            'openByBackend',
            'availableBytes',
            'measuredAt',
        ]) ||
        host.kind !== expected.kind ||
        host.socket !== 'unix:///Users/xh/.docker/run/docker.sock' ||
        !shaValid(host.socketLinkHash) ||
        !shaValid(host.daemonPidHash) ||
        host.provenance !== 'settings.DataFolder+active-backend-file+socket-lsof' ||
        !shaValid(host.backingPathHash) ||
        !shaValid(host.settingsHash) ||
        host.openByBackend !== true ||
        !integer(host.availableBytes) ||
        BigInt(host.availableBytes) < BigInt(BOUNDS.minDisk) ||
        !Number.isSafeInteger(host.measuredAt) ||
        host.measuredAt > now ||
        now - host.measuredAt > 2000
    )
        fail();
    return Object.freeze({
        positive: true,
        memoryAvailableBytes: probe.memory.availableBytes,
        volumeAvailableBytes: probe.volumes.map((v) => ({ role: v.role, bytes: v.availableBytes })),
        hostAvailableBytes: host.availableBytes,
        backingPathHash: host.backingPathHash,
        measuredAt: now,
        kind: expected.kind,
    });
}
async function observeUsage(io, context) {
    try {
        const identity = await require('./identity.cjs').observeIdentity(io);
        const started = io.now(),
            seen = new Set();
        let count = 0,
            total = 0n;
        for (const root of ['/probe-data', '/probe-config']) {
            const base = await io.lstat(root);
            if (!base.isDirectory() || base.isSymbolicLink()) fail();
            const stack = [{ path: root, depth: 0 }];
            while (stack.length) {
                if (io.now() - started > 1000 || ++count > 4096) fail();
                const node = stack.pop();
                if (node.depth > 16) fail();
                const s = await io.lstat(node.path);
                if (
                    s.uid !== 0n ||
                    s.gid !== 0n ||
                    s.isSymbolicLink() ||
                    s.dev !== base.dev ||
                    typeof s.blocks !== 'bigint' ||
                    s.blocks < 0n ||
                    (!s.isDirectory() && !s.isFile())
                )
                    fail();
                const key = s.dev + ':' + s.ino;
                if (seen.has(key)) continue;
                seen.add(key);
                total += s.blocks * 512n;
                if (s.isDirectory()) {
                    const names = await io.listBounded(node.path, Math.min(4096 - count, 4096));
                    for (const name of names) {
                        if (
                            typeof name !== 'string' ||
                            !name ||
                            name === '.' ||
                            name === '..' ||
                            name.includes('/') ||
                            name.includes('\0')
                        )
                            fail();
                        stack.push({ path: node.path + '/' + name, depth: node.depth + 1 });
                    }
                }
            }
        }
        return {
            schema: 'w0-usage/v1',
            owner: context.owner,
            recordHash: context.recordHash,
            anchorId: context.anchorId,
            ownershipHash: context.ownershipHash,
            kind: context.kind,
            measuredAt: io.now(),
            entries: count,
            allocatedBytes: total.toString(),
            source: 'owned-lstat-blocks-512-no-follow',
            identity,
        };
    } catch {
        fail();
    }
}
function positiveUsage(value, expected, now) {
    if (
        !closed(value, [
            'schema',
            'owner',
            'recordHash',
            'anchorId',
            'ownershipHash',
            'kind',
            'measuredAt',
            'entries',
            'allocatedBytes',
            'source',
            'identity',
        ]) ||
        value.schema !== 'w0-usage/v1' ||
        !['owner', 'recordHash', 'anchorId', 'ownershipHash', 'kind'].every((k) => value[k] === expected[k]) ||
        value.source !== 'owned-lstat-blocks-512-no-follow' ||
        !Number.isSafeInteger(value.entries) ||
        value.entries < 2 ||
        value.entries > 4096 ||
        !integer(value.allocatedBytes) ||
        BigInt(value.allocatedBytes) > BigInt(BOUNDS.maxDisk) ||
        !Number.isSafeInteger(value.measuredAt) ||
        value.measuredAt > now ||
        now - value.measuredAt > 2000
    )
        fail();
    require('./identity.cjs').validateIdentity(value.identity, '/usr/local/bin/node');
    return Object.freeze({
        positive: true,
        allocatedBytes: value.allocatedBytes,
        entries: value.entries,
        measuredAt: value.measuredAt,
        kind: expected.kind,
    });
}
module.exports = { availableMemory, freeBytes, observeProbe, positiveResources, observeUsage, positiveUsage };
