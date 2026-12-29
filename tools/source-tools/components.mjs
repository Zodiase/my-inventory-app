/** Fixed repository-relative test sources only; no runtime adapter or caller-selected source. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const fixedSources = {
    memory: {
        path: 'tools/agent-memory-plumbing/plumbing.ts',
        sha256: 'b749f0f4e59ab4892afd6362e6a240b1cb12240bea5bcbe50596ac0c82f9cf47',
        imports: ['node:util'],
    },
    eligibility: {
        path: 'tools/agent-terminal-eligibility/eligibility.ts',
        sha256: '87fe2d408a716aeb6a5c6eb9a5267f371819d6e3fc93f132943e97465d15a398',
        imports: ['./pinned-semantics.mjs'],
    },
    representation: {
        path: 'tools/agent-representation-candidate/candidate.ts',
        sha256: '08ad799db83f41d595d441b62e43974bed282a7a1b76dcf3744536f66c10db6e',
        imports: ['node:util'],
    },
    semantics: {
        path: 'tools/agent-terminal-eligibility/pinned-semantics.mjs',
        sha256: '6fc91d6ec425b70bf64b75d8d22eac886cac6a84fbb6378e13bdb2b6933bc2a6',
        imports: ['node:crypto'],
    },
};
for (const pin of Object.values(fixedSources)) {
    Object.freeze(pin.imports);
    Object.freeze(pin);
}
Object.freeze(fixedSources);
export const acceptedPins = Object.freeze(
    Object.fromEntries(
        Object.entries(fixedSources).map(([name, pin]) => [name, Object.freeze({ path: pin.path, sha256: pin.sha256 })])
    )
);
function checked(name) {
    const pin = fixedSources[name];
    const bytes = fs.readFileSync(path.join(root, pin.path));
    if (createHash('sha256').update(bytes).digest('hex') !== pin.sha256)
        throw Error('Fixed source-tools component hash drift.');
    const text = bytes.toString('utf8');
    const imports = [...text.matchAll(/^import .* from '([^']+)';/gmu)].map((m) => m[1]);
    if (JSON.stringify(imports) !== JSON.stringify(pin.imports)) throw Error('Fixed source-tools import graph drift.');
    return text;
}
const url = (text) => 'data:text/javascript;base64,' + Buffer.from(text).toString('base64');
function compile(source) {
    const ts = require('./compiler.cjs').loadCompiler();
    return ts.transpileModule(source, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    }).outputText;
}
export async function loadAcceptedMemory() {
    return await import(url(compile(checked('memory'))));
}
export async function loadAcceptedEligibility() {
    const source = checked('eligibility'),
        semanticsSource = checked('semantics');
    const helperURL = url(semanticsSource),
        compiled = compile(source);
    if (compiled.split("'./pinned-semantics.mjs'").length !== 2) throw Error('Fixed pure dependency reference drift.');
    const semantics = await import(helperURL);
    const eligibility = await import(url(compiled.replace("'./pinned-semantics.mjs'", JSON.stringify(helperURL))));
    return { semantics, eligibility };
}

export async function loadAcceptedRepresentation() {
    return await import(url(compile(checked('representation'))));
}
