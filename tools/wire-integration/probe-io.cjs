'use strict';
const { assertNative } = require('./record.cjs');
const { NativeHeld } = require('../wire-native/gate.cjs');
function createProbeIO(cap) {
    assertNative(cap);
    if (cap.surface !== 'entry') throw new NativeHeld('probe_surface');
    cap.assertRun(); // Null gate prevents even native module loading in the current source.
    const fs = require('node:fs/promises');
    const allowedText = new Set([
        '/proc/meminfo',
        '/proc/self/mountinfo',
        '/sys/fs/cgroup/memory.max',
        '/proc/self/status',
        '/proc/self/uid_map',
        '/proc/self/gid_map',
    ]);
    const owned = (path) =>
        typeof path === 'string' && /^\/probe-(?:data|config)(?:\/(?!\.{1,2}(?:\/|$))[^/\0]+)*$/u.test(path);
    return Object.freeze({
        identity: () => {
            assertNative(cap);
            cap.assertRun();
            return {
                uid: process.getuid(),
                gid: process.getgid(),
                executable: process.execPath,
                version: process.version,
            };
        },
        now: () => {
            assertNative(cap);
            cap.assertRun();
            return Date.now();
        },
        async readText(path, max) {
            assertNative(cap);
            cap.assertRun();
            if (!allowedText.has(path) || !Number.isSafeInteger(max) || max < 1 || max > 131072)
                throw new NativeHeld('probe_path');
            const file = await fs.open(path, 'r');
            try {
                const buffer = Buffer.alloc(max + 1),
                    result = await file.read(buffer, 0, max + 1, 0);
                if (result.bytesRead > max) throw new NativeHeld('probe_capacity');
                return buffer.subarray(0, result.bytesRead).toString('utf8');
            } finally {
                await file.close();
            }
        },
        async lstat(path) {
            assertNative(cap);
            cap.assertRun();
            if (!owned(path)) throw new NativeHeld('probe_path');
            return fs.lstat(path, { bigint: true });
        },
        async statfs(path) {
            assertNative(cap);
            cap.assertRun();
            if (!['/probe-data', '/probe-config'].includes(path)) throw new NativeHeld('probe_path');
            return fs.statfs(path, { bigint: true });
        },
        async listBounded(path, max) {
            assertNative(cap);
            cap.assertRun();
            if (!owned(path) || !Number.isSafeInteger(max) || max < 0 || max > 4096) throw new NativeHeld('probe_path');
            const dir = await fs.opendir(path),
                names = [];
            try {
                for (let n = 0; n <= max; n++) {
                    const entry = await dir.read();
                    if (entry === null) return names;
                    names.push(entry.name);
                }
                throw new NativeHeld('probe_capacity');
            } finally {
                await dir.close();
            }
        },
    });
}
module.exports = { createProbeIO };
