'use strict';
const { NativeHeld } = require('./gate.cjs');
const { ENDPOINTS } = require('../wire-w0/config.cjs');
function createNetwork({ gate, io }) {
    let net,
        storage,
        original,
        installed = false;
    const paths = [],
        closers = [];
    const check = () => {
        gate.assert();
        if (!net) {
            net = io.net();
            storage = io.storage();
        }
    };
    const roleAllowed = (role, port) =>
        role === 'F' || role === 'F-reconnect'
            ? port === 28017
            : ['W', 'bootstrap', 'bridge-upstream'].includes(role) && port === 27017;
    const install = () => {
        check();
        if (installed) return;
        original = net.Socket.prototype.connect;
        net.Socket.prototype.connect = function (...args) {
            gate.assert();
            if (paths.length >= 1024) throw new NativeHeld('route_capacity');
            let option = typeof args[0] === 'object' ? args[0] : { port: args[0], host: args[1] };
            if (Array.isArray(option)) option = option[0];
            const role = storage.getStore();
            if (!option || option.host !== '127.0.0.1' || !roleAllowed(role, Number(option.port)))
                throw new NativeHeld('connection_bypass');
            paths.push(Object.freeze({ role, host: '127.0.0.1', port: Number(option.port) }));
            return original.apply(this, args);
        };
        installed = true;
    };
    return Object.freeze({
        run(role, fn) {
            install();
            if (!['F', 'F-reconnect', 'W', 'bootstrap', 'bridge-upstream'].includes(role))
                throw new NativeHeld('invalid_role');
            return storage.run(role, fn);
        },
        listen(endpoint, handler) {
            install();
            if (endpoint.host !== ENDPOINTS.bridge.host || endpoint.port !== ENDPOINTS.bridge.port)
                throw new NativeHeld('invalid_endpoint');
            const server = net.createServer(handler);
            const ready = new Promise((resolve, reject) => {
                server.once('error', () => reject(new NativeHeld('listen_failed')));
                server.listen(endpoint.port, endpoint.host, resolve);
            });
            return {
                ready: () => ready,
                binding: () => {
                    const a = server.address();
                    return { host: a.address, port: a.port };
                },
                close() {
                    closers.push(
                        new Promise((resolve, reject) =>
                            server.close((error) => (error ? reject(new NativeHeld('close_failed')) : resolve()))
                        )
                    );
                },
            };
        },
        connect(endpoint) {
            install();
            if (endpoint.host !== ENDPOINTS.mongo.host || endpoint.port !== ENDPOINTS.mongo.port)
                throw new NativeHeld('invalid_endpoint');
            return storage.run('bridge-upstream', () => net.connect({ host: endpoint.host, port: endpoint.port }));
        },
        routeEvidence: () => Object.freeze([...paths]),
        async flushClose() {
            await Promise.all(closers);
        },
        restore() {
            if (installed) {
                net.Socket.prototype.connect = original;
                installed = false;
            }
        },
    });
}
module.exports = { createNetwork };
