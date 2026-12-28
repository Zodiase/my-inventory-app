import { expect, test } from '@playwright/test';

const manager = process.env.STORYBOOK_BASE_URL ?? 'http://127.0.0.1:6006';
const views = [
    { width: 390, height: 844 },
    { width: 390, height: 480 },
    { width: 768, height: 1024 },
    { width: 1280, height: 720 },
    { width: 1600, height: 1000 },
];
const stories = [
    'empty',
    'populated',
    'multiple-mac',
    'long-values',
    'invalid-mac',
    'loading',
    'detail-and-edit',
    ...[
        'create-mode',
        'edit-mode',
        'edit-container',
        'submitting',
        'with-error',
        'name-near-limit',
        'name-at-limit',
        'description-near-limit',
        'description-at-limit',
        'no-cancel-button',
        'empty-invalid',
        'long-description',
        'test-submit-behavior',
        'test-cancel-behavior',
    ].map((name) => `legacy-${name}`),
];

for (const story of stories)
    for (const viewport of views)
        for (const scale of [1, 1.25]) {
            test(`device ${story} ${viewport.width}x${viewport.height} text ${scale}`, async ({ page }, info) => {
                await page.setViewportSize(viewport);
                const errors: string[] = [];
                page.on('pageerror', (error) => errors.push(error.message));
                await page.goto(
                    `${manager}/?path=/story/${
                        story.startsWith('legacy-') ? `ui-itemform--${story.slice(7)}` : `ui-devicedetails--${story}`
                    }&nav=false`
                );
                // Dismiss the manager's update notice through its visible control;
                // it must not obscure pointer access to the real preview controls.
                await page.addLocatorHandler(
                    page.getByRole('button', { name: 'Dismiss notification', exact: true }),
                    async (notification) => {
                        await notification.click();
                    }
                );
                const frame = page.frameLocator('#storybook-preview-iframe');
                if (story === 'detail-and-edit')
                    await expect(frame.getByRole('heading', { name: /Router$/ })).toBeVisible();
                else await expect(frame.locator('input[name="name"]')).toBeVisible();
                if (story === 'invalid-mac') {
                    await frame.getByRole('button', { name: 'Save Changes', exact: true }).click();
                    await expect(frame.getByText('Enter a valid 48-bit MAC address.', { exact: true })).toBeVisible();
                    await expect(frame.getByLabel('Model', { exact: true })).toHaveValue('Harbor ZX-04');
                    await expect(frame.getByLabel('MAC address 1', { exact: true })).toBeFocused();
                }
                if (story === 'loading' || story === 'legacy-submitting')
                    await expect(frame.getByLabel('Manufacturer', { exact: true })).toBeDisabled();
                const fonts = await frame.locator('body').evaluate((body, factor) => {
                    const nodes = [...body.querySelectorAll<HTMLElement>('*')];
                    const baseline = nodes.map((node) => ({ node, size: parseFloat(getComputedStyle(node).fontSize) }));
                    if (factor !== 1)
                        for (const { node, size } of baseline)
                            node.style.setProperty('font-size', `${size * factor}px`, 'important');
                    return baseline
                        .filter(({ node }) => ['INPUT', 'BUTTON', 'LEGEND', 'LABEL'].includes(node.tagName))
                        .map(({ node, size }) => ({
                            tag: node.tagName,
                            before: size,
                            after: parseFloat(getComputedStyle(node).fontSize),
                        }));
                }, scale);
                for (const font of fonts) expect(font.after).toBeCloseTo(font.before * scale, 2);
                if (story !== 'detail-and-edit') {
                    await frame
                        .getByLabel(story === 'invalid-mac' ? 'MAC address 1' : 'Manufacturer', { exact: true })
                        .scrollIntoViewIfNeeded();
                    if (story !== 'loading' && story !== 'legacy-submitting' && story !== 'invalid-mac')
                        await frame.getByLabel('Manufacturer', { exact: true }).focus();
                }
                const geometry = await frame.locator('body').evaluate((body) => ({
                    client: body.clientWidth,
                    scroll: body.scrollWidth,
                    viewport: { width: innerWidth, height: innerHeight },
                }));
                expect(geometry.scroll).toBeLessThanOrEqual(geometry.client + 1);
                await page.screenshot({ path: info.outputPath('device.png'), fullPage: true });
                const action = frame
                    .getByRole('button', {
                        name: story === 'detail-and-edit' ? /Edit$/ : /Save Changes|Saving|Create Item/,
                    })
                    .last();
                await action.scrollIntoViewIfNeeded();
                await expect(action).toBeVisible();
                await page.screenshot({ path: info.outputPath('actions.png'), fullPage: true });
                await info.attach('computed-evidence', {
                    body: JSON.stringify({ story, viewport, scale, fonts, geometry, errors }),
                    contentType: 'application/json',
                });
                expect(errors).toEqual([]);
            });
        }

const modalViews = [
    ...views,
    { width: 1280, height: 800 },
    { width: 820, height: 900 },
    { width: 640, height: 720 },
    { width: 641, height: 720 },
    { width: 390, height: 240 },
];
for (const viewport of modalViews)
    for (const scale of [1, 1.25]) {
        test(`device production modal ${viewport.width}x${viewport.height} text ${scale}`, async ({ page }, info) => {
            await page.setViewportSize(viewport);
            await page.goto(`${manager}/?path=/story/ui-itemdialog--in-app-shell&nav=false`);
            // Dismiss the manager's update notice through its visible control;
            // it must not obscure pointer access to the real preview controls.
            await page.addLocatorHandler(
                page.getByRole('button', { name: 'Dismiss notification', exact: true }),
                async (notification) => {
                    await notification.click();
                }
            );
            const frame = page.frameLocator('#storybook-preview-iframe');
            await frame.getByRole('button', { name: 'Create Item', exact: true }).click();
            await expect(frame.getByRole('heading', { name: 'Create New Item', exact: true })).toBeVisible();
            await frame.locator('input[name="name"]').fill('Unsaved device');
            await frame.locator('body').evaluate((body, factor) => {
                const baseline = [...body.querySelectorAll<HTMLElement>('*')].map((node) => ({
                    node,
                    size: parseFloat(getComputedStyle(node).fontSize),
                }));
                if (factor !== 1)
                    for (const { node, size } of baseline)
                        node.style.setProperty('font-size', `${size * factor}px`, 'important');
            }, scale);
            await frame.getByLabel('Manufacturer', { exact: true }).scrollIntoViewIfNeeded();
            await frame.getByLabel('Manufacturer', { exact: true }).focus();
            await page.screenshot({ path: info.outputPath('modal-device.png'), fullPage: true });
            await frame.getByRole('button', { name: 'Cancel', exact: true }).scrollIntoViewIfNeeded();
            await expect(frame.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
            await page.screenshot({ path: info.outputPath('modal-actions.png'), fullPage: true });
            const width = await frame
                .locator('body')
                .evaluate((body) => ({ client: body.clientWidth, scroll: body.scrollWidth }));
            expect(width.scroll).toBeLessThanOrEqual(width.client + 1);
            await frame.getByRole('button', { name: 'Cancel', exact: true }).click();
            await expect(frame.getByRole('heading', { name: 'Create New Item', exact: true })).toHaveCount(0);
            await expect(frame.getByRole('button', { name: 'Create Item', exact: true })).toBeVisible();
        });
    }

// Validate the actual post-submit viewport before any diagnostic scroll/capture.
for (const viewport of views)
    for (const scale of [1, 1.25]) {
        test(`device validation context ${viewport.width}x${viewport.height} text ${scale}`, async ({ page }, info) => {
            await page.setViewportSize(viewport);
            await page.goto(`${manager}/?path=/story/ui-devicedetails--invalid-mac&nav=false`);
            await page.addLocatorHandler(
                page.getByRole('button', { name: 'Dismiss notification', exact: true }),
                async (notification) => {
                    await notification.click();
                }
            );
            const frame = page.frameLocator('#storybook-preview-iframe');
            await expect(frame.getByLabel('MAC address 1', { exact: true })).toBeVisible();
            await frame.locator('body').evaluate((body, factor) => {
                const nodes = [...body.querySelectorAll<HTMLElement>('*')];
                const sizes = nodes.map((node) => ({ node, size: parseFloat(getComputedStyle(node).fontSize) }));
                if (factor !== 1)
                    for (const { node, size } of sizes)
                        node.style.setProperty('font-size', `${size * factor}px`, 'important');
            }, scale);
            const save = frame.getByRole('button', { name: 'Save Changes', exact: true });
            await save.scrollIntoViewIfNeeded();
            await save.click();
            const input = frame.getByLabel('MAC address 1', { exact: true });
            await expect(input).toBeFocused();
            const bounds = () =>
                input.evaluate((element) => {
                    const group = element.closest('[data-device-field]')!;
                    const rect = group.getBoundingClientRect();
                    let top = 0,
                        bottom = innerHeight;
                    for (let parent = group.parentElement; parent !== null; parent = parent.parentElement) {
                        if (/(auto|scroll|hidden|clip)/u.test(getComputedStyle(parent).overflowY)) {
                            const parentRect = parent.getBoundingClientRect();
                            top = Math.max(top, parentRect.top + parent.clientTop);
                            bottom = Math.min(bottom, parentRect.top + parent.clientTop + parent.clientHeight);
                        }
                    }
                    return { top: rect.top, bottom: rect.bottom, visibleTop: top, visibleBottom: bottom };
                });
            await expect
                .poll(async () => {
                    const box = await bounds();
                    return box.top >= box.visibleTop - 1 && box.bottom <= box.visibleBottom + 1;
                })
                .toBe(true);
            await expect(frame.getByText('Enter a valid 48-bit MAC address.', { exact: true })).toBeVisible();
            await expect(frame.getByLabel('Interface 2', { exact: true })).toHaveValue('Wi-Fi');
            await expect(frame.getByLabel('Model', { exact: true })).toHaveValue('Harbor ZX-04');
            const fs = await import('node:fs/promises');
            await fs.writeFile(
                info.outputPath('validation-context.json'),
                JSON.stringify({ viewport, scale, bounds: await bounds() }, null, 2)
            );
            await page.screenshot({ path: info.outputPath('validation-context.png'), fullPage: true });
        });
    }
