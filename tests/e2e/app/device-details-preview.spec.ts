import { expect, test, type Page } from '@playwright/test';
import { resetDatabase, waitForMeteorReady } from '../helpers/database';
import { getSearchUrl } from '../../../meteor-app/imports/ui/searchUrlState';

const token = process.env.INVENTORY_AGENT_TOKEN ?? 'inventory-playwright-synthetic-agent-token';
const views = [
    { width: 390, height: 844 },
    { width: 390, height: 480 },
    { width: 768, height: 1024 },
    { width: 1280, height: 720 },
    { width: 1600, height: 1000 },
];
async function scaleText(page: Page, scale: number) {
    return await page.locator('body').evaluate((body, factor) => {
        const baseline = [...body.querySelectorAll<HTMLElement>('*')].map((node) => ({
            node,
            before: parseFloat(getComputedStyle(node).fontSize),
        }));
        if (factor !== 1)
            for (const { node, before } of baseline)
                node.style.setProperty('font-size', `${before * factor}px`, 'important');
        return baseline
            .filter(({ node }) => ['INPUT', 'BUTTON', 'LABEL', 'LEGEND', 'DT', 'DD'].includes(node.tagName))
            .map(({ node, before }) => ({
                tag: node.tagName,
                before,
                after: parseFloat(getComputedStyle(node).fontSize),
            }));
    }, scale);
}
for (const viewport of views)
    for (const scale of [1, 1.25]) {
        test(`device app composition ${viewport.width}x${viewport.height} text ${scale}`, async ({
            page,
            request,
        }, info) => {
            await page.setViewportSize(viewport);
            const errors: string[] = [];
            page.on('pageerror', (error) => errors.push(error.message));
            await page.goto('/');
            await waitForMeteorReady(page);
            await resetDatabase(page);
            const invoke = async (body: object) => {
                const response = await request.post('/api/agent/v1', {
                    headers: { Authorization: `Bearer ${token}` },
                    data: body,
                });
                expect(response.status()).toBe(200);
                return await response.json();
            };
            const source = { system: 'synthetic-preview', reference: 'device-details' };
            const created = await invoke({
                op: 'create',
                requestId: `device-preview-${Date.now()}`,
                source,
                item: {
                    name: 'Preview router',
                    isContainer: true,
                    properties: {
                        make: 'Harbor',
                        model: 'Harbor ZX-04',
                        serialNumber: '00001234',
                        macAddresses: [
                            { label: 'Ethernet', address: 'AA:BB:CC:DD:EE:FF' },
                            { label: 'Wi-Fi', address: '11:22:33:44:55:66' },
                        ],
                    },
                },
            });
            const id = created.result.item._id;
            await page.goto(`/items/${id}`);
            await expect(page.getByRole('heading', { name: /Preview router$/ })).toBeVisible();
            await expect(page.getByText('00001234', { exact: true })).toBeVisible();
            const detailFonts = await scaleText(page, scale);
            await page.screenshot({ path: info.outputPath('app-detail.png'), fullPage: true });
            await page.getByRole('button', { name: /Edit$/ }).click();
            await page.getByLabel('MAC address 1', { exact: true }).fill('invalid');
            await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
            await expect(page.getByText('Enter a valid 48-bit MAC address.', { exact: true })).toBeVisible();
            await expect(page.getByLabel('Serial number', { exact: true })).toHaveValue('00001234');
            const editFonts = await scaleText(page, scale);
            await page.getByLabel('MAC address 1', { exact: true }).scrollIntoViewIfNeeded();
            await page.screenshot({ path: info.outputPath('app-edit-error.png'), fullPage: true });
            await page.getByRole('button', { name: 'Cancel', exact: true }).scrollIntoViewIfNeeded();
            await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
            await page.screenshot({ path: info.outputPath('app-edit-actions.png'), fullPage: true });
            await page.getByRole('button', { name: 'Cancel', exact: true }).click();
            expect((await invoke({ op: 'get', itemId: id })).result).toEqual(created.result);
            await invoke({ op: 'search', query: 'aabb.ccdd.eeff', journalId: created.journalId });
            await page.goto(
                getSearchUrl({
                    query: 'aabb.ccdd.eeff',
                    scope: 'global',
                    containerId: undefined,
                    fragments: [],
                    submitted: true,
                })
            );
            const results = page.getByRole('region', { name: 'Search results', exact: true });
            await expect(results.getByRole('link')).toHaveCount(1);
            await expect(results.getByRole('link')).toHaveAttribute('href', `/items/${id}`);
            const searchFonts = await scaleText(page, scale);
            await page.screenshot({ path: info.outputPath('app-search.png'), fullPage: true });
            const widths = await page.evaluate(() => ({
                scroll: document.documentElement.scrollWidth,
                client: document.documentElement.clientWidth,
            }));
            expect(widths.scroll).toBeLessThanOrEqual(widths.client + 1);
            for (const font of [...detailFonts, ...editFonts, ...searchFonts])
                expect(font.after).toBeCloseTo(font.before * scale, 2);
            await info.attach('app-computed-evidence', {
                body: JSON.stringify({ viewport, scale, detailFonts, editFonts, searchFonts, widths, errors }),
                contentType: 'application/json',
            });
            expect(errors).toEqual([]);
        });
    }
