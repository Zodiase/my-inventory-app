import { expect, test, type Page } from '@playwright/test';
import { callMeteorMethod, resetDatabase, waitForMeteorReady } from '../helpers/database';
import { getSearchUrl } from '../../../meteor-app/imports/ui/searchUrlState';

const syntheticToken = process.env.INVENTORY_AGENT_TOKEN ?? 'inventory-playwright-synthetic-agent-token';
type Readback = { item: { _id: string; tagIds: string[]; containerId?: string } };

async function seed(page: Page, withDeviceDetails = false) {
    const tag = async (name: string, parentTagId = '') =>
        await callMeteorMethod<string>(page, 'tags.createTag', { name, parentTagId });
    const electronics = await tag('Electronics');
    const audio = await tag('Audio', electronics);
    const headphones = await tag('Headphones', audio);
    const wireless = await tag('Wireless', headphones);
    const video = await tag('Video', electronics);
    const clothes = await tag('Clothes');
    const roomA = await callMeteorMethod<string>(page, 'createItem', { name: 'Room A', isContainer: true });
    const roomB = await callMeteorMethod<string>(page, 'createItem', {
        name: 'Room B',
        isContainer: true,
        tagIds: [audio],
    });
    const definitions = [
        { name: 'Direct audio', tagIds: [audio], containerId: roomA },
        { name: 'Headphones only', tagIds: [headphones], containerId: roomB },
        { name: 'Deep wireless', tagIds: [wireless], containerId: roomA },
        { name: 'Multiple matching tags', tagIds: [audio, headphones, wireless], containerId: roomB },
        { name: 'Video sibling', tagIds: [video], containerId: roomA },
        { name: 'Unrelated clothes', tagIds: [clothes], containerId: roomB },
        { name: 'Untagged child', tagIds: [], containerId: roomB },
    ];
    const items = [];
    for (const definition of definitions) {
        items.push({
            _id: await callMeteorMethod<string>(page, 'createItem', {
                ...definition,
                ...(withDeviceDetails
                    ? {
                          properties: {
                              make: 'Harbor',
                              model: 'Harbor ZX-04 [studio]',
                              serialNumber: '00001234',
                              macAddresses: [{ label: 'Ethernet', address: 'AA:BB:CC:DD:EE:FF' }],
                          },
                      }
                    : {}),
            }),
            ...definition,
        });
    }
    return { electronics, audio, headphones, wireless, video, clothes, roomA, roomB, items };
}

test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await waitForMeteorReady(page);
    await resetDatabase(page);
});

test('tag browsing and structured filters include descendants across locations, once per item', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text());
    });
    const f = await seed(page);
    const expected = ['Direct audio', 'Headphones only', 'Deep wireless', 'Multiple matching tags', 'Room B'];
    await page.goto(`/tags/${f.audio}`);
    await expect(page.getByRole('heading', { name: 'Items tagged with: Audio', exact: true })).toBeVisible();
    await expect(page.locator('.item-name')).toHaveText([...expected].sort());
    await expect(page.getByText('5 items', { exact: true })).toBeVisible();
    await expect(page.getByText('Untagged child', { exact: true })).toHaveCount(0);

    // Reparent a branch while viewing the tag: refresh subscriptions and local filtering.
    const child = await callMeteorMethod<Record<string, unknown>>(page, 'tags.findOne', { _id: f.headphones });
    await callMeteorMethod(page, 'tags.setTagParent', child, f.clothes);
    await expect(page.locator('.item-name')).toHaveText(['Direct audio', 'Multiple matching tags', 'Room B']);
    await callMeteorMethod(page, 'tags.setTagParent', { ...child, parentTagId: f.clothes }, f.audio);
    await expect(page.locator('.item-name')).toHaveText([...expected].sort());
    await page.screenshot({ path: 'test-results/tag-descendants-browse.png', fullPage: true });
    await page.getByRole('link', { name: 'Clear Selection', exact: true }).click();
    await expect(page).toHaveURL(/\/tags$/);

    for (const [tagId, names] of [
        [f.electronics, [...expected, 'Video sibling']],
        [f.audio, expected],
        [f.wireless, ['Deep wireless', 'Multiple matching tags']],
        [f.video, ['Video sibling']],
    ] as Array<[string, string[]]>) {
        const results = await callMeteorMethod<Array<{ item: { name: string } }>>(page, 'items.search', [
            { type: 'tagInclude', tagIds: [tagId] },
        ]);
        expect(results.map((r) => r.item.name).sort()).toEqual([...names].sort());
    }
    // Independent AND groups still require both branches; exclusion removes a subtree.
    const intersection = await callMeteorMethod<Array<{ item: { name: string } }>>(page, 'items.search', [
        { type: 'tagInclude', tagIds: [f.electronics] },
        { type: 'tagInclude', tagIds: [f.headphones] },
        { type: 'tagExclude', tagIds: [f.wireless] },
    ]);
    expect(intersection.map((r) => r.item.name)).toEqual(['Headphones only']);
    const fragments = [{ type: 'tagInclude' as const, tagIds: [f.audio] }];
    await page.goto(getSearchUrl({ query: '', scope: 'global', containerId: undefined, fragments, submitted: true }));
    const resultLinks = page.getByRole('region', { name: 'Search results', exact: true }).getByRole('link');
    await expect(resultLinks).toHaveCount(expected.length);
    for (const item of f.items.slice(0, 4)) {
        await expect(resultLinks.filter({ hasText: item.name })).toHaveAttribute('href', `/items/${item._id}`);
    }
    await expect(resultLinks.filter({ hasText: 'Video sibling' })).toHaveCount(0);
    await page.screenshot({ path: 'test-results/tag-descendants-search.png', fullPage: true });
    expect(errors).toEqual([]);
});

test('agent taggedItems pages direct and descendant matches without changing assignments or containment', async ({
    page,
    request,
}) => {
    const f = await seed(page);
    const agent = async (body: Record<string, unknown>) => {
        const response = await request.post('/api/agent/v1', {
            headers: { Authorization: `Bearer ${syntheticToken}` },
            data: body,
        });
        expect(response.ok()).toBeTruthy();
        const payload = await response.json();
        expect(payload.ok).toBe(true);
        return payload.result;
    };
    for (const [tagId, expected] of [
        [f.electronics, [...f.items.slice(0, 5).map((i) => i._id), f.roomB]],
        [f.audio, [...f.items.slice(0, 4).map((i) => i._id), f.roomB]],
        [f.wireless, [f.items[2]._id, f.items[3]._id]],
        [f.video, [f.items[4]._id]],
        [f.clothes, [f.items[5]._id]],
    ] as Array<[string, string[]]>) {
        const found: string[] = [];
        let after: string | null = null;
        do {
            const result = await agent({ op: 'taggedItems', tagId, limit: 2, ...(after === null ? {} : { after }) });
            found.push(...result.items.map((r: Readback) => r.item._id));
            expect(result.items.length).toBeLessThanOrEqual(2);
            after = result.nextCursor;
            expect(found.length).toBeLessThanOrEqual(expected.length);
        } while (after !== null);
        expect(found).toEqual([...expected].sort());
        expect(new Set(found).size).toBe(found.length);
    }
    for (const item of f.items) {
        const result = await agent({ op: 'get', itemId: item._id });
        expect(result.item.tagIds).toEqual(item.tagIds);
        expect(result.item.containerId).toBe(item.containerId);
    }
});

test('parent-only publication includes descendants without relying on the UI to expand IDs', async ({ page }) => {
    const f = await seed(page);
    const ids = await page.evaluate(async (tagId) => {
        return await new Promise<string[]>((resolve, reject) => {
            const socket = new WebSocket(
                `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/websocket`
            );
            const ids = new Set<string>();
            const timer = setTimeout(() => {
                socket.close();
                reject(new Error('DDP publication timed out'));
            }, 10000);
            socket.onopen = () => socket.send(JSON.stringify({ msg: 'connect', version: '1', support: ['1'] }));
            socket.onmessage = (event) => {
                const message = JSON.parse(event.data);
                if (message.msg === 'connected')
                    socket.send(
                        JSON.stringify({ msg: 'sub', id: 'parent-tags', name: 'items.byTags', params: [[tagId]] })
                    );
                if (message.msg === 'ping') socket.send(JSON.stringify({ msg: 'pong', id: message.id }));
                if (message.msg === 'added' && message.collection === 'items') ids.add(message.id);
                if (message.msg === 'ready' && message.subs.includes('parent-tags')) {
                    clearTimeout(timer);
                    socket.close();
                    resolve([...ids].sort());
                }
                if (message.msg === 'nosub' && message.error) {
                    clearTimeout(timer);
                    socket.close();
                    reject(new Error(message.error.reason));
                }
            };
            socket.onerror = () => {
                clearTimeout(timer);
                socket.close();
                reject(new Error('DDP connection failed'));
            };
        });
    }, f.audio);
    // The publication retains all containers for breadcrumbs, as before.
    expect(ids).toEqual([...f.items.slice(0, 4).map((item) => item._id), f.roomA, f.roomB].sort());
});

test('parent filters compose with device literal searches, deduplication and physical scope', async ({ page }) => {
    const f = await seed(page, true);
    const expected = f.items
        .slice(0, 4)
        .map((item) => item._id)
        .sort();
    const included = { type: 'tagInclude' as const, tagIds: [f.audio] };
    const search = async (query: string, extra: object[] = []) =>
        await callMeteorMethod<Array<{ item: { _id: string }; path: Array<{ _id: string }> }>>(page, 'items.search', [
            { type: 'text', value: query },
            included,
            ...extra,
        ]);
    // Wait for the disposable provider to be ready without weakening failure behavior.
    await expect.poll(async () => (await search('Harbor')).map((hit) => hit.item._id).sort()).toEqual(expected);
    for (const query of ['arbor', 'X-04', '[studio]', '00001234', 'aabb.ccdd.eeff']) {
        const hits = await search(query);
        expect(hits.map((hit) => hit.item._id).sort()).toEqual(expected);
        expect(new Set(hits.map((hit) => hit.item._id)).size).toBe(expected.length);
        for (const hit of hits) {
            const item = f.items.find((item) => item._id === hit.item._id)!;
            expect(hit.path.map((part) => part._id)).toEqual([item.containerId, item._id]);
        }
    }
    const scoped = await search('arbor', [{ type: 'containerScope', containerRootId: f.roomB }]);
    expect(scoped.map((hit) => hit.item._id).sort()).toEqual([f.items[1]._id, f.items[3]._id].sort());
    const excluded = await search('arbor', [{ type: 'tagExclude', tagIds: [f.headphones] }]);
    expect(excluded.map((hit) => hit.item._id)).toEqual([f.items[0]._id]);
    // Legacy name fragments remain name-only, including with a parent-tag filter.
    expect(await callMeteorMethod(page, 'items.search', [{ type: 'name', value: 'Harbor' }, included])).toEqual([]);
    const fragments = [included];
    await page.goto(
        getSearchUrl({ query: '[studio]', scope: 'global', containerId: undefined, fragments, submitted: true })
    );
    const links = page.getByRole('region', { name: 'Search results', exact: true }).getByRole('link');
    await expect(links).toHaveCount(expected.length);
    for (const item of f.items.slice(0, 4)) {
        await expect(links.filter({ hasText: item.name })).toHaveAttribute('href', `/items/${item._id}`);
    }
});
