'use strict';
const { NativeHeld } = require('../wire-native/gate.cjs');
/** Pure executor logic with injected spawn/timers; actual binding is gate-checked in io.cjs. */
function boundedExecutor({ spawn, timers }) {
    return (executable, args, options) =>
        new Promise((resolve, reject) => {
            if (
                !['/usr/local/bin/docker', '/usr/sbin/lsof', '/bin/ps'].includes(executable) ||
                options.shell !== false ||
                !Number.isSafeInteger(options.timeoutMs) ||
                options.timeoutMs < 1 ||
                options.timeoutMs > 20000 ||
                !Number.isSafeInteger(options.maxBytes) ||
                options.maxBytes < 1 ||
                options.maxBytes > 1048576
            ) {
                reject(new NativeHeld('invalid_executable'));
                return;
            }
            let child;
            try {
                child = spawn(executable, args, { shell: false, env: options.env, stdio: ['ignore', 'pipe', 'pipe'] });
            } catch {
                reject(new NativeHeld('command_unknown'));
                return;
            }
            let stdout = [],
                stderr = [],
                size = 0,
                settled = false,
                timedOut = false,
                killer;
            const finish = (code, result) => {
                if (settled) return;
                settled = true;
                timers.clear(timer);
                if (killer) timers.clear(killer);
                code ? reject(new NativeHeld(code)) : resolve(result);
            };
            const terminate = (code) => {
                if (timedOut || settled) return;
                timedOut = true;
                try {
                    child.kill('SIGTERM');
                } catch {}
                killer = timers.set(() => {
                    try {
                        child.kill('SIGKILL');
                    } catch {}
                    finish(code);
                }, 1000);
            };
            const timer = timers.set(() => terminate('command_timeout_unknown'), options.timeoutMs);
            for (const [stream, dest] of [
                [child.stdout, stdout],
                [child.stderr, stderr],
            ])
                stream.on('data', (buffer) => {
                    if (settled) return;
                    size += buffer.length;
                    if (size > options.maxBytes) terminate('command_output_limit');
                    else dest.push(buffer);
                });
            child.on('error', () => finish('command_unknown'));
            child.on('close', (status) =>
                finish(timedOut ? 'command_timeout_unknown' : null, {
                    status,
                    stdout: Buffer.concat(stdout).toString('utf8'),
                    stderr: Buffer.concat(stderr).toString('utf8'),
                })
            );
        });
}
module.exports = { boundedExecutor };
