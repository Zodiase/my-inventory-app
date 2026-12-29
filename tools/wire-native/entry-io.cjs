'use strict';
const { NativeHeld } = require('./gate.cjs');
const { createSystemIO } = require('./io.cjs');
function createEntryIO(gate) {
    const system = createSystemIO(gate);
    return Object.freeze({
        kind: 'native-held',
        net: system.net,
        storage: system.storage,
        load(name) {
            gate.assert();
            if (gate.mock) throw new NativeHeld('native_fallthrough');
            switch (name) {
                case 'mongodb':
                    return require('mongodb');
                case 'bson':
                    return require('bson');
                case 'compiled/prototype':
                    return require('../../compiled/preparedMutationPrototype.js');
                case 'compiled/scope':
                    return require('../../compiled/resourceScope.js');
                default:
                    throw new NativeHeld('invalid_module');
            }
        },
        inertAnchor() {
            gate.assert();
            if (gate.mock) throw new NativeHeld('native_fallthrough');
            return new Promise((resolve) => {
                const timer = setInterval(() => {
                    try {
                        gate.assert();
                    } catch {
                        clearInterval(timer);
                        resolve({ status: 'anchor-ended', runtimeExecuted: true });
                    }
                }, 1000);
            });
        },
    });
}
module.exports = { createEntryIO };
