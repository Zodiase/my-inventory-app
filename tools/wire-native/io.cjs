'use strict';
const { NativeHeld } = require('./gate.cjs');
function createSystemIO(gate) {
    const check = () => {
        gate.assert();
        if (gate.mock) throw new NativeHeld('native_fallthrough');
    };
    return Object.freeze({
        kind: 'native-held',
        async execFixed(executable, args, options) {
            check();
            if (executable !== '/usr/local/bin/docker' || options.shell !== false)
                throw new NativeHeld('invalid_executable');
            return require('./process.cjs').boundedExecutor({
                spawn: require('node:child_process').spawn,
                timers: { set: setTimeout, clear: clearTimeout },
            })(executable, args, { ...options, env: require('./docker.cjs').sterileEnv() });
        },
        net() {
            check();
            return require('node:net');
        },
        storage() {
            check();
            return new (require('node:async_hooks').AsyncLocalStorage)();
        },
        now() {
            check();
            return Date.now();
        },
        async mkdirExclusive(path, mode) {
            check();
            if (
                ![
                    `/private/tmp/inventory-wire-w0-control-${gate.owner}`,
                    `/private/tmp/inventory-wire-w0-control-${gate.owner}/docker-config`,
                ].includes(path) ||
                mode !== 0o700
            )
                throw new NativeHeld('invalid_owned_path');
            await require('node:fs/promises').mkdir(path, { mode, recursive: false });
        },
        async durableExclusive(path, bytes) {
            check();
            if (
                typeof path !== 'string' ||
                !new RegExp(
                    '^/private/tmp/inventory-wire-w0-control-' + gate.owner + '/ownership-[0-9]{6}\\.json$',
                    'u'
                ).test(path)
            )
                throw new NativeHeld('invalid_owned_path');
            const fs = require('node:fs/promises'),
                handle = await fs.open(path, 'wx', 0o600);
            try {
                await handle.writeFile(bytes);
                await handle.sync();
            } finally {
                await handle.close();
            }
            const dir = await fs.open(require('node:path').dirname(path), 'r');
            try {
                await dir.sync();
            } finally {
                await dir.close();
            }
        },
    });
}
module.exports = { createSystemIO };
