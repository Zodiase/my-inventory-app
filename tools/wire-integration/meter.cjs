'use strict';
const { NativeHeld } = require('../wire-native/gate.cjs');
async function startUsageMeter({ check, stop, timers }) {
    let busy = false,
        failure = null,
        stopped = false,
        interval;
    const waiters = [];
    const tick = async () => {
        if (busy || failure || stopped) return;
        busy = true;
        let deadline;
        try {
            await Promise.race([
                Promise.resolve().then(check),
                new Promise((_, reject) => {
                    deadline = timers.setTimeout(() => reject(new NativeHeld('usage_unknown_or_excess')), 20000);
                }),
            ]);
        } catch {
            failure = new NativeHeld('usage_unknown_or_excess');
            try {
                await stop();
            } catch {}
        } finally {
            timers.clearTimeout(deadline);
            busy = false;
            for (const resolve of waiters.splice(0)) resolve();
        }
    };
    await tick();
    if (!failure) interval = timers.setInterval(tick, 1000);
    return Object.freeze({
        assert() {
            if (failure) throw failure;
        },
        async stop() {
            stopped = true;
            if (interval !== undefined) timers.clearInterval(interval);
            if (busy) await new Promise((resolve) => waiters.push(resolve));
        },
    });
}
module.exports = { startUsageMeter };
