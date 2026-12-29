'use strict';
function verifyBundle(options = {}) {
    if (options.prepare !== true) return { status: 'not-verified' };
    const { ownerValid, shaValid, NativeHeld } = require('./gate.cjs');
    if (!ownerValid(options.owner) || !shaValid(options.manifestHash)) throw new NativeHeld('invalid_bundle');
    const fs = require('node:fs'),
        path = require('node:path'),
        crypto = require('node:crypto'),
        root = `/private/tmp/inventory-wire-w0-bundle-${options.owner}`;
    const hash = (b) => crypto.createHash('sha256').update(b).digest('hex');
    const stat = fs.lstatSync(root);
    if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o222) !== 0)
        throw new NativeHeld('mutable_bundle');
    const raw = fs.readFileSync(root + '/manifest.json');
    if (raw.length > 5 * 1024 * 1024 || hash(raw) !== options.manifestHash) throw new NativeHeld('bundle_drift');
    const m = JSON.parse(raw);
    if (
        m.owner !== options.owner ||
        m.activation !== 'HELD; native CLI has no approved contract' ||
        Object.keys(m.files).length > 5000
    )
        throw new NativeHeld('invalid_bundle');
    const expected = new Set([...Object.keys(m.files), 'manifest.json']);
    let total = 0,
        count = 0;
    const walk = (dir) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            const p = path.join(dir, e.name),
                s = fs.lstatSync(p);
            if (s.isSymbolicLink() || (s.mode & 0o222) !== 0) throw new NativeHeld('mutable_bundle');
            if (s.isDirectory()) walk(p);
            else {
                const rel = path.relative(root, p);
                if (!expected.delete(rel)) throw new NativeHeld('extra_bundle_file');
                const bytes = fs.readFileSync(p);
                if (
                    rel !== 'manifest.json' &&
                    (m.files[rel]?.bytes !== bytes.length || m.files[rel]?.sha256 !== hash(bytes))
                )
                    throw new NativeHeld('bundle_drift');
                total += bytes.length;
                if (total > 100 * 1024 * 1024) throw new NativeHeld('bundle_capacity');
                count++;
            }
        }
    };
    walk(root);
    if (expected.size !== 0) throw new NativeHeld('missing_bundle_file');
    return {
        status: 'verified-local-only',
        root,
        manifestHash: options.manifestHash,
        fileCount: count,
        bytes: total,
        runtimeExecuted: false,
    };
}
module.exports = { verifyBundle };
