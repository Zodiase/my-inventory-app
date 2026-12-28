import { expect, test, type APIRequestContext } from '@playwright/test';
import { callMeteorMethod, resetDatabase, waitForMeteorReady } from '../helpers/database';

const token = process.env.INVENTORY_AGENT_TOKEN ?? 'inventory-playwright-synthetic-agent-token';
const source = { system: 'synthetic-e2e', reference: 'device-details' };
const agent =
    (request: APIRequestContext) =>
    async (body: object, status = 200) => {
        const response = await request.post('/api/agent/v1', {
            headers: { Authorization: `Bearer ${token}` },
            data: body,
        });
        const result = await response.json();
        expect(response.status(), JSON.stringify(result)).toBe(status);
        return result;
    };

test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await waitForMeteorReady(page);
    await resetDatabase(page);
});

test('agent independently creates, edits, clears and searches device fields for items and containers', async ({
    page,
    request,
}) => {
    const invoke = agent(request);
    const prefix = `device-${Date.now()}`;
    let sequence = 0;
    const room = await callMeteorMethod<string>(page, 'createItem', { name: 'Remote room', isContainer: true });
    const otherRoom = await callMeteorMethod<string>(page, 'createItem', { name: 'Other room', isContainer: true });
    const fixtureTag = await callMeteorMethod<string>(page, 'tags.createTag', { name: 'Preserved tag' });
    const fixtures: Array<{ id: string; parent: string; properties: Record<string, any> }> = [];
    const cases = [
        { make: 'Harbor' },
        { model: 'Harbor' },
        { model: 'ZX-04' },
        { model: 'Harbor ZX-04' },
        { serialNumber: '00001234' },
        {
            macAddresses: [
                { label: 'Ethernet', address: 'aa-bb-cc-dd-ee-ff' },
                { label: 'Wi-Fi', address: '1122.3344.5566' },
            ],
        },
    ];
    let lastJournal: string | undefined;
    for (const isContainer of [false, true]) {
        for (const properties of cases) {
            const payload = {
                op: 'create',
                requestId: `${prefix}-${sequence++}`,
                source,
                item: {
                    name: `Device ${sequence}`,
                    isContainer,
                    containerId: isContainer ? otherRoom : room,
                    properties,
                },
            };
            const response = await invoke(payload);
            const read = response.result;
            lastJournal = response.journalId;
            expect(read.item.properties).toMatchObject(
                properties.macAddresses === undefined
                    ? properties
                    : {
                          macAddresses: [
                              { label: 'Ethernet', address: 'AA:BB:CC:DD:EE:FF' },
                              { label: 'Wi-Fi', address: '11:22:33:44:55:66' },
                          ],
                      }
            );
            expect(Object.keys(read.item.properties)).toEqual(Object.keys(properties));
            fixtures.push({ id: read.item._id, parent: read.item.containerId, properties: read.item.properties });
            expect((await invoke({ op: 'get', itemId: read.item._id })).result).toEqual(read);
            expect((await invoke(payload)).replayed).toBe(true);
        }
    }
    for (const query of [
        'arbor',
        'ZX-04',
        '00001234',
        'AA:BB:CC:DD:EE:FF',
        'aa-bb-cc-dd-ee-ff',
        'aabbccddeeff',
        'aabb.ccdd.eeff',
        '11:22:33:44:55:66',
        '112233445566',
        '1122.3344.5566',
    ]) {
        const address = query.toLowerCase().replace(/[:.\-]/g, '');
        const expected = fixtures
            .filter(
                ({ properties: p }) =>
                    [p.make, p.model, p.serialNumber].some((value) =>
                        value?.toLowerCase().includes(query.toLowerCase())
                    ) ||
                    p.macAddresses?.some(
                        (entry: { address: string }) => entry.address.toLowerCase().replaceAll(':', '') === address
                    )
            )
            .map((f) => f.id);
        const ids: string[] = [];
        let after: string | null = null;
        do {
            const response = await invoke({
                op: 'search',
                query,
                journalId: lastJournal,
                limit: 1,
                ...(after === null ? {} : { after }),
            });
            for (const match of response.result.matches) {
                ids.push(match.item.item._id);
                expect(match.path[0]._id).toBe(fixtures.find((fixture) => fixture.id === match.item.item._id)?.parent);
            }
            after = response.result.nextCursor;
            expect(ids.length).toBeLessThanOrEqual(expected.length);
        } while (after !== null);
        expect([...ids].sort()).toEqual(expected.sort());
        expect(new Set(ids).size).toBe(ids.length);
        const uiResults = await callMeteorMethod<Array<{ _id: string }>>(page, 'items.search', [
            { type: 'text', value: query },
        ]);
        expect(uiResults.map((item) => item._id).sort()).toEqual(expected.sort());
    }
    for (const isContainer of [false, true]) {
        let response = await invoke({
            op: 'create',
            requestId: `${prefix}-${sequence++}`,
            source,
            externalIdentity: { namespace: 'synthetic-device', value: `${prefix}-${sequence}` },
            item: {
                name: 'Stable name',
                isContainer,
                containerId: room,
                tagIds: [fixtureTag],
                properties: {
                    make: 'Old maker',
                    model: 'Old-model',
                    serialNumber: '00001234',
                    searchAliases: ['unrelated-alias'],
                    fixtureType: 'test-fixture',
                    macAddresses: [
                        { label: 'Ethernet', address: 'aa:bb:cc:dd:ee:ff' },
                        { label: 'Wi-Fi', address: '11:22:33:44:55:66' },
                    ],
                },
            },
        });
        const id = response.result.item._id;
        const bindings = response.result.externalIdentities;
        const update = async (properties: object) => {
            const payload = {
                op: 'update',
                requestId: `${prefix}-${sequence++}`,
                source,
                itemId: id,
                expectedVersion: response.result.version,
                changes: { properties },
            };
            response = await invoke(payload);
            expect(response.result.item.name).toBe('Stable name');
            expect(response.result.item.containerId).toBe(room);
            expect(response.result.item.isContainer).toBe(isContainer);
            expect(response.result.item.tagIds).toEqual([fixtureTag]);
            expect(response.result.externalIdentities).toEqual(bindings);
            expect(response.result.item.properties.searchAliases).toEqual(['unrelated-alias']);
            expect(response.result.item.properties.fixtureType).toBe('test-fixture');
            return response;
        };
        await update({ model: 'New model' });
        expect(response.result.item.properties.make).toBe('Old maker');
        expect(response.result.item.properties.serialNumber).toBe('00001234');
        await update({
            macAddresses: [
                { label: 'Wired renamed', address: 'AABB.CCDD.EE01' },
                { label: 'Wi-Fi', address: '112233445566' },
            ],
        });
        await update({ macAddresses: [{ label: 'Wi-Fi', address: '112233445566' }] });
        expect(response.result.item.properties.macAddresses).toEqual([
            { label: 'Wi-Fi', address: '11:22:33:44:55:66' },
        ]);
        for (const field of ['make', 'model', 'serialNumber', 'macAddresses']) {
            await update({ [field]: field === 'macAddresses' ? [] : null });
            expect(response.result.item.properties).not.toHaveProperty(field);
        }
        const cleared = response.result;
        const history = (await invoke({ op: 'history', itemId: id })).result.events;
        expect(history.at(-1).after).toEqual(cleared);
        expect(history.at(-1).before.item.properties.macAddresses).toEqual([
            { label: 'Wi-Fi', address: '11:22:33:44:55:66' },
        ]);
        const badPayload = {
            op: 'update',
            requestId: `${prefix}-${sequence++}`,
            source,
            itemId: id,
            expectedVersion: cleared.version,
            changes: { properties: { make: 'Must not save', serialNumber: 1234 } },
        };
        await invoke(badPayload, 400);
        expect((await invoke({ op: 'get', itemId: id })).result).toEqual(cleared);
        const staleTerms = await invoke({ op: 'search', query: 'Old-model', journalId: response.journalId });
        expect(staleTerms.result.matches.some((match: any) => match.item.item._id === id)).toBe(false);
    }
});

test('UI device fields preserve values through error, edit, MAC removal, clear and cancel', async ({
    page,
    request,
}) => {
    const invoke = agent(request);
    await page.goto('/items');
    await page.getByRole('button', { name: /Create Item$/ }).click();
    await page.locator('input[name="name"]').fill('Short device');
    await page.getByLabel('Manufacturer', { exact: true }).fill('Harbor');
    await page.getByLabel('Model', { exact: true }).fill('Harbor ZX-04');
    await page.getByLabel('Serial number', { exact: true }).fill('00001234');
    await page.getByRole('button', { name: 'Add MAC address', exact: true }).click();
    await page.getByLabel('Interface 1', { exact: true }).fill('Ethernet');
    await page.getByLabel('MAC address 1', { exact: true }).fill('invalid');
    await page
        .getByRole('button', { name: /Create Item$/ })
        .last()
        .click();
    await expect(page.getByText('Enter a valid 48-bit MAC address.', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Model', { exact: true })).toHaveValue('Harbor ZX-04');
    await page.getByRole('button', { name: 'Add MAC address', exact: true }).click();
    await expect(page.getByText('Enter a valid 48-bit MAC address.', { exact: true })).toBeVisible();
    await page.getByLabel('MAC address 1', { exact: true }).fill('aabb.ccdd.eeff');
    await page.getByLabel('Interface 2', { exact: true }).fill('Wi-Fi');
    await page.getByLabel('MAC address 2', { exact: true }).fill('112233445566');
    await page
        .getByRole('button', { name: /Create Item$/ })
        .last()
        .click();
    await expect(page.getByRole('heading', { name: 'Create New Item', exact: true })).toHaveCount(0);
    const lookup = await invoke({ op: 'lookup', name: 'Short device' });
    const item = lookup.result.items[0];
    expect(item.item.properties.serialNumber).toBe('00001234');
    await page.goto(`/items/${item.item._id}`);
    await expect(page.getByRole('heading', { name: 'Device details', exact: true })).toBeVisible();
    await expect(page.getByText('AA:BB:CC:DD:EE:FF', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: /Edit$/ }).click();
    await page.getByLabel('Model', { exact: true }).fill('Cancelled edit');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('button', { name: /Edit$/ }).click();
    await expect(page.getByLabel('Model', { exact: true })).toHaveValue('Harbor ZX-04');
    await page.getByRole('button', { name: 'Remove MAC address 1', exact: true }).click();
    await expect(page.getByLabel('Interface 1', { exact: true })).toHaveValue('Wi-Fi');
    for (const name of ['Manufacturer', 'Model', 'Serial number'])
        await page.getByLabel(name, { exact: true }).fill('');
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Edit Item', exact: true })).toHaveCount(0);
    const after = (await invoke({ op: 'get', itemId: item.item._id })).result.item;
    expect(after.properties).toEqual({ macAddresses: [{ label: 'Wi-Fi', address: '11:22:33:44:55:66' }] });
});

for (const isContainer of [false, true])
    for (const choice of ['make', 'model', 'modelName', 'modelCombined', 'serialNumber', 'macAddresses'] as const) {
        test(`UI ${isContainer ? 'container' : 'item'} can save and clear ${choice} alone`, async ({
            page,
            request,
        }) => {
            const field = choice === 'modelName' || choice === 'modelCombined' ? 'model' : choice;
            const modelText = choice === 'modelName' ? 'Harbor' : choice === 'modelCombined' ? 'Harbor ZX-04' : 'ZX-04';
            const invoke = agent(request);
            await page.goto('/items');
            await page.getByRole('button', { name: /Create Item$/ }).click();
            const name = `Single ${choice} ${isContainer ? 'container' : 'item'}`;
            await page.locator('input[name="name"]').fill(name);
            if (isContainer) {
                await page.getByText('This item is a container (can hold other items)', { exact: true }).click();
                await expect(
                    page.getByRole('checkbox', { name: 'This item is a container (can hold other items)', exact: true })
                ).toBeChecked();
            }
            if (field === 'macAddresses') {
                await page.getByRole('button', { name: 'Add MAC address', exact: true }).click();
                await page.getByLabel('Interface 1', { exact: true }).fill('Wi-Fi');
                await page.getByLabel('MAC address 1', { exact: true }).fill('aabb.ccdd.eeff');
            } else
                await page
                    .getByLabel(field === 'make' ? 'Manufacturer' : field === 'model' ? 'Model' : 'Serial number', {
                        exact: true,
                    })
                    .fill(field === 'serialNumber' ? '00001234' : field === 'model' ? modelText : 'Harbor');
            await page
                .getByRole('button', { name: /Create Item$/ })
                .last()
                .click();
            await expect(page.getByRole('heading', { name: 'Create New Item', exact: true })).toHaveCount(0);
            const read = (await invoke({ op: 'lookup', name })).result.items[0];
            expect(read.item.isContainer).toBe(isContainer);
            expect(Object.keys(read.item.properties)).toEqual([field]);
            const value =
                field === 'macAddresses'
                    ? [{ label: 'Wi-Fi', address: 'AA:BB:CC:DD:EE:FF' }]
                    : field === 'serialNumber'
                    ? '00001234'
                    : field === 'model'
                    ? modelText
                    : 'Harbor';
            expect(read.item.properties[field]).toEqual(value);
            await page.goto(`/items/${read.item._id}`);
            await page.getByRole('button', { name: /Edit$/ }).click();
            const edited = field === 'serialNumber' ? '00009999' : field === 'model' ? 'Lantern QX-05' : 'Other maker';
            if (field === 'macAddresses') {
                await page.getByLabel('Interface 1', { exact: true }).fill('Wireless');
                await page.getByLabel('MAC address 1', { exact: true }).fill('AA-BB-CC-DD-EE-01');
            } else
                await page
                    .getByLabel(field === 'make' ? 'Manufacturer' : field === 'model' ? 'Model' : 'Serial number', {
                        exact: true,
                    })
                    .fill(edited);
            await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
            await expect(page.getByRole('heading', { name: 'Edit Item', exact: true })).toHaveCount(0);
            const editedRead = (await invoke({ op: 'get', itemId: read.item._id })).result.item;
            expect(editedRead.properties).toEqual({
                [field]: field === 'macAddresses' ? [{ label: 'Wireless', address: 'AA:BB:CC:DD:EE:01' }] : edited,
            });
            expect(editedRead.isContainer).toBe(isContainer);
            await page.getByRole('button', { name: /Edit$/ }).click();
            if (field === 'macAddresses')
                await page.getByRole('button', { name: 'Remove MAC address 1', exact: true }).click();
            else
                await page
                    .getByLabel(field === 'make' ? 'Manufacturer' : field === 'model' ? 'Model' : 'Serial number', {
                        exact: true,
                    })
                    .fill('');
            await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
            await expect(page.getByRole('heading', { name: 'Edit Item', exact: true })).toHaveCount(0);
            const cleared = (await invoke({ op: 'get', itemId: read.item._id })).result.item;
            expect(cleared).not.toHaveProperty('properties');
            expect(cleared.name).toBe(name);
            expect(cleared.isContainer).toBe(isContainer);
        });
    }

test('legacy records without device fields remain absent through an unrelated UI edit', async ({ page, request }) => {
    const id = await callMeteorMethod<string>(page, 'createItem', { name: 'Legacy record' });
    await page.goto(`/items/${id}`);
    await expect(page.getByRole('heading', { name: 'Device details', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: /Edit$/ }).click();
    await expect(page.getByLabel('Manufacturer', { exact: true })).toBeEmpty();
    await page.locator('textarea[name="description"]').fill('Unrelated edit');
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Edit Item', exact: true })).toHaveCount(0);
    const read = (await agent(request)({ op: 'get', itemId: id })).result.item;
    expect(read.description).toBe('Unrelated edit');
    expect(read).not.toHaveProperty('properties');
});
