// Developer-only local artifact generation; never imported by the validator.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ts = require('../source-tools/compiler.cjs').loadCompiler();
const root = path.resolve(__dirname, '../..');
const service = fs.readFileSync(path.join(root, 'meteor-app/server/agent/service.ts'), 'utf8');
const items = fs.readFileSync(path.join(root, 'meteor-app/imports/api/items.ts'), 'utf8');
const device = fs.readFileSync(path.join(root, 'meteor-app/imports/utility/deviceDetails.ts'), 'utf8');
const parts = [
    ['device', device.replace(/^import type .*;\n/mu, '')],
    [
        'AgentError',
        service.slice(service.indexOf('export class AgentError'), service.indexOf('export interface Response')),
    ],
    ['request-and-hash', service.slice(service.indexOf('const required ='), service.indexOf('const journalIdFor ='))],
    [
        'selector',
        items.slice(
            items.indexOf('export const snapshotSelector ='),
            items.indexOf('\nexport const createInventoryItem')
        ),
    ],
];
const input = "import { createHash } from 'node:crypto';\n" + parts.map(([, s]) => s).join('\n');
const output =
    '// Generated from pinned pure exports only; see SEMANTICS_PINS.json.\n' +
    ts.transpileModule(input, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } })
        .outputText;
const pins = {
    compilerVersion: ts.version,
    fragments: parts.map(([name, text]) => ({ name, sha256: crypto.createHash('sha256').update(text).digest('hex') })),
    files: [
        ['service', service],
        ['items', items],
        ['device', device],
    ].map(([name, text]) => ({ name, sha256: crypto.createHash('sha256').update(text).digest('hex') })),
    outputSha256: crypto.createHash('sha256').update(output).digest('hex'),
};
if (process.argv.includes('--check')) {
    if (
        fs.readFileSync(path.join(__dirname, 'pinned-semantics.mjs'), 'utf8') !== output ||
        fs.readFileSync(path.join(__dirname, 'SEMANTICS_PINS.json'), 'utf8') !== JSON.stringify(pins, null, 2) + '\n'
    )
        throw Error('pinned semantics drift');
    console.log('Exact generated pure-source parity verified');
} else {
    fs.writeFileSync(path.join(__dirname, 'pinned-semantics.mjs'), output, { flag: 'wx' });
    fs.writeFileSync(path.join(__dirname, 'SEMANTICS_PINS.json'), JSON.stringify(pins, null, 2) + '\n', { flag: 'wx' });
}
