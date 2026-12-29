import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import ts from '../meteor-app/node_modules/typescript/lib/typescript.js';

const output = mkdtempSync(join(tmpdir(), 'inventory-device-'));
for (const name of ['deviceDetails', 'deviceSearch', 'searchText']) {
    writeFileSync(
        join(output, `${name}.js`),
        ts.transpileModule(readFileSync(new URL(`../meteor-app/imports/utility/${name}.ts`, import.meta.url), 'utf8'), {
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
        }).outputText
    );
}
const require = createRequire(import.meta.url);
const { canonicalMac, normalizeDeviceProperties: normalize, patchDeviceProperties: patch } = require(join(
    output,
    'deviceDetails.js'
));
const { deviceSearchSelector } = require(join(output, 'deviceSearch.js'));
process.on('exit', () => rmSync(output, { recursive: true, force: true }));

test('MAC formats normalize equivalently and malformed/nonstring writes reject', () => {
    for (const address of ['aa:bb:cc:dd:ee:ff', 'AA-BB-CC-DD-EE-FF', 'aabbccddeeff', 'AABB.CCDD.EEFF']) {
        assert.equal(canonicalMac(address), 'AA:BB:CC:DD:EE:FF');
    }
    for (const address of ['', 'aa:bb:cc', 'aa--bb--cc--dd--ee--ff', 'zzbbccddeeff', 1234, null]) {
        assert.throws(() => normalize({ macAddresses: [{ label: 'Ethernet', address }] }));
    }
    assert.throws(() => normalize({ macAddresses: [{ label: '', address: 'aabbccddeeff' }] }));
});

test('independent field patches and explicit clears preserve other metadata', () => {
    const before = {
        make: 'Harbor',
        model: 'Harbor ZX-04',
        serialNumber: '00001234',
        fixtureType: 'rack',
        searchAliases: ['unchanged'],
        macAddresses: [
            { label: 'Ethernet', address: 'AA:BB:CC:DD:EE:FF' },
            { label: 'Wi-Fi', address: '11:22:33:44:55:66' },
        ],
    };
    const copy = structuredClone(before);
    for (const field of ['make', 'model', 'serialNumber', 'macAddresses']) {
        const next = patch(before, { [field]: null });
        assert(!Object.hasOwn(next, field));
        for (const other of Object.keys(before).filter((key) => key !== field))
            assert.deepEqual(next[other], before[other]);
    }
    assert.deepEqual(patch(before, { model: 'ZX-05' }), { ...before, model: 'ZX-05' });
    assert.deepEqual(patch(before, {}), before);
    assert.deepEqual(patch({ model: '  original spacing  ', make: 'Legacy' }, { make: 'New' }), {
        model: '  original spacing  ',
        make: 'New',
    });
    assert.deepEqual(before, copy);
    assert.equal(normalize({ make: '', model: ' ', serialNumber: '', macAddresses: [] }), undefined);
    assert.equal(normalize({ serialNumber: '00001234' }).serialNumber, '00001234');
    assert.throws(() => normalize({ serialNumber: 1234 }));
    assert.throws(() => normalize({ make: null }));
});

test('literal device selector escapes regex text and canonicalizes address queries', () => {
    assert.equal(deviceSearchSelector('.*').$or[0]['properties.make'].$regex, '\\.\\*');
    assert.deepEqual(deviceSearchSelector('aabb.ccdd.eeff').$or.at(-1), {
        'properties.macAddresses.address': 'AA:BB:CC:DD:EE:FF',
    });
});
