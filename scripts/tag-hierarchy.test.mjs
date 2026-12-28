import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import ts from '../meteor-app/node_modules/typescript/lib/typescript.js';

const output = mkdtempSync(join(tmpdir(), 'inventory-tag-query-'));
for (const name of ['tagHierarchy', 'searchQuery', 'searchText']) {
    writeFileSync(
        join(output, `${name}.js`),
        ts.transpileModule(readFileSync(new URL(`../meteor-app/imports/utility/${name}.ts`, import.meta.url), 'utf8'), {
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
        }).outputText
    );
}
const require = createRequire(import.meta.url);
const { tagIdsIncludingDescendants: expand } = require(join(output, 'tagHierarchy.js'));
const { buildSearchQuery } = require(join(output, 'searchQuery.js'));
process.on('exit', () => rmSync(output, { recursive: true, force: true }));
const tags = [
    { _id: 'electronics', parentTagId: '' },
    { _id: 'audio', parentTagId: 'electronics' },
    { _id: 'headphones', parentTagId: 'audio' },
    { _id: 'wireless', parentTagId: 'headphones' },
    { _id: 'video', parentTagId: 'electronics' },
    { _id: 'clothes', parentTagId: '' },
];

test('parent selection includes every depth, direct hits, and no unrelated sibling branches', () => {
    assert.deepEqual(expand(['audio'], tags), ['audio', 'headphones', 'wireless']);
    assert.deepEqual(expand(['headphones'], tags), ['headphones', 'wireless']);
    assert.deepEqual(expand(['wireless'], tags), ['wireless']);
    assert.deepEqual(expand([], tags), []);
    assert.deepEqual(expand([''], tags), ['']);
    assert.deepEqual(expand(['unknown'], tags), ['unknown']);
});

test('overlapping selections are unique and source tags remain unchanged', () => {
    const before = structuredClone(tags);
    assert.deepEqual(expand(['audio', 'headphones', 'audio'], tags), ['audio', 'headphones', 'wireless']);
    assert.deepEqual(tags, before);
});

test('deep trees and malformed cycles terminate without relying on cached paths', () => {
    const deep = Array.from({ length: 10000 }, (_, index) => ({ _id: String(index), parentTagId: String(index - 1) }));
    assert.equal(expand(['0'], deep).length, 10000);
    assert.deepEqual(
        expand(
            ['a'],
            [
                { _id: 'a', parentTagId: 'b' },
                { _id: 'b', parentTagId: 'a' },
            ]
        ),
        ['a', 'b']
    );
});

test('include OR groups, independent AND groups and exclusions all use subtree semantics', () => {
    assert.deepEqual(
        buildSearchQuery(
            [
                { type: 'tagInclude', tagIds: ['audio', 'clothes'] },
                { type: 'tagInclude', tagIds: ['headphones'] },
                { type: 'tagExclude', tagIds: ['video'] },
            ],
            tags
        ),
        {
            $and: [
                { tagIds: { $in: ['audio', 'clothes', 'headphones', 'wireless'] } },
                { tagIds: { $in: ['headphones', 'wireless'] } },
                { tagIds: { $nin: ['video'] } },
            ],
        }
    );
});
