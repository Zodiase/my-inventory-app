import { expect, test, type FrameLocator, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { settle, textScale } from './support/pr201Helpers';
const folder = 'test-results/pr201-repair/new-controls';
async function manager(page: Page, id: string, width = 390, height = 844, origin = '') {
    await page.addLocatorHandler(
        page.getByRole('button', { name: 'Dismiss notification', exact: true }),
        async (notification) => {
            await notification.click();
        }
    );
    await page.setViewportSize({ width, height: height + 81 });
    await page.goto(`${origin}/?path=/story/${id}&nav=false&panel=false`);
    const frame = page.frameLocator('#storybook-preview-iframe');
    await frame.locator('body').waitFor();
    for (let i = 0; i < 4; i++) {
        const size = await frame.locator('body').evaluate(() => ({ width: innerWidth, height: innerHeight }));
        if (size.width === width && size.height === height) break;
        const outer = page.viewportSize()!;
        await page.setViewportSize({
            width: outer.width + width - size.width,
            height: outer.height + height - size.height,
        });
    }
    await expect
        .poll(() => frame.locator('body').evaluate(() => ({ width: innerWidth, height: innerHeight })))
        .toEqual({ width, height });
    return frame;
}
async function open(page: Page, family: 'shared' | 'caller', story: string, width = 390, height = 844) {
    const frame = await manager(
        page,
        `prototypes-${family === 'shared' ? 'phoneformactions' : 'phoneappwiring'}--${story}`,
        width,
        height
    );
    await frame
        .getByRole('button', { name: family === 'shared' ? 'Open phone form' : 'Open caller form', exact: true })
        .click();
    await expect(frame.getByRole('dialog')).toBeVisible();
    await settle(frame);
    return frame;
}
async function saveReceipt(name: string, page: Page, frame: FrameLocator, extra: unknown = {}) {
    const dir = path.join(folder, name);
    await mkdir(dir, { recursive: true });
    await page.screenshot({ path: path.join(dir, 'manager.png') });
    const geometry = await frame.locator('body').evaluate(() => {
        const rect = (node: Element | null) => {
            if (!(node instanceof HTMLElement)) return null;
            const r = node.getBoundingClientRect();
            return {
                top: r.top,
                bottom: r.bottom,
                left: r.left,
                right: r.right,
                width: r.width,
                height: r.height,
                font: parseFloat(getComputedStyle(node).fontSize),
                scroll: node.scrollTop,
                total: node.scrollHeight,
                client: node.clientHeight,
                overflow: getComputedStyle(node).overflowY,
            };
        };
        return {
            viewport: { width: innerWidth, height: innerHeight },
            error: rect(document.querySelector('.phone-form-error')),
            body: rect(document.querySelector('.phone-form-body')),
            actions: rect(document.querySelector('.phone-form-actions')),
            input: rect(document.querySelector('input[name=name]')),
            buttons: [...document.querySelectorAll<HTMLButtonElement>('.phone-form-actions button')].map((b) => {
                const r = b.getBoundingClientRect(),
                    hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
                return { label: b.textContent, disabled: b.disabled, hit: !!hit && b.contains(hit), ...rect(b) };
            }),
        };
    });
    await writeFile(
        path.join(dir, 'computed.json'),
        JSON.stringify({ geometry, extra, synthetic: true, runtimeProof: false }, null, 2)
    );
    return geometry;
}
for (const width of [641, 768, 769, 1280])
    test(`desktop medium gaps ${width}`, async ({ page }) => {
        const rows = [];
        for (const control of ['default', 'optin']) {
            const f =
                control === 'optin'
                    ? await open(page, 'caller', 'create', width, 720)
                    : await manager(page, 'ui-itemdialog--in-app-shell', width, 720, '');
            if (control !== 'optin') {
                await f.getByRole('button', { name: 'Create Item', exact: true }).click();
                await settle(f);
            }
            await expect
                .poll(() =>
                    f.locator('.item-dialog-content').evaluate((dialog) => {
                        const header = dialog.querySelector('.item-dialog-header')!.getBoundingClientRect();
                        return dialog.querySelector('form')!.getBoundingClientRect().top - header.bottom;
                    })
                )
                .toBe(width <= 768 ? 12 : 16);
            const g = await f.locator('.item-dialog-content').evaluate((dialog) => {
                const h = dialog.querySelector('.item-dialog-header')!.getBoundingClientRect(),
                    form = dialog.querySelector('form')!.getBoundingClientRect();
                return {
                    gap: form.top - h.bottom,
                    dialogGap: getComputedStyle(dialog).rowGap,
                    layoutGap: document.querySelector('.phone-form-layout')
                        ? getComputedStyle(document.querySelector('.phone-form-layout')!).rowGap
                        : null,
                    bodyGap: document.querySelector('.phone-form-body')
                        ? getComputedStyle(document.querySelector('.phone-form-body')!).rowGap
                        : null,
                    actionGap: document.querySelector('.phone-form-actions')
                        ? getComputedStyle(document.querySelector('.phone-form-actions')!).rowGap
                        : null,
                };
            });
            rows.push({ control, ...g });
            await saveReceipt(`gap-${width}-${control}`, page, f, g);
            expect(g.gap).toBe(width <= 768 ? 12 : 16);
            if (control === 'optin') {
                expect(g.dialogGap).toBe(width <= 768 ? '12px' : '16px');
                expect(g.layoutGap).toBe(width <= 768 ? '12px' : '16px');
                expect(g.bodyGap).toBe(width <= 768 ? '12px' : '16px');
                expect(g.actionGap).toBe(width <= 768 ? '12px' : '16px');
            }
        }
        expect(rows.map((r) => r.gap)).toEqual([width <= 768 ? 12 : 16, width <= 768 ? 12 : 16]);
    });
for (const [width, height] of [
    [320, 568],
    [390, 480],
])
    for (const kind of ['moderate', 'long'])
        test(`phone error ${width} ${kind}`, async ({ page }) => {
            const f = await open(
                page,
                'caller',
                kind === 'long' ? 'long-external-error' : 'external-error',
                width,
                height
            );
            await f.getByPlaceholder('Enter item name', { exact: true }).fill('Keep the unsaved synthetic draft');
            await textScale(f, 1.25);
            await f.getByRole('button', { name: 'Save Changes', exact: true }).click();
            const error = f.getByRole('region', { name: 'Save error', exact: true });
            await expect(error).toBeVisible();
            await textScale(f, 1.25);
            expect((await error.textContent())!.length).toBe(kind === 'long' ? 1456 : 77);
            const g = await saveReceipt(`error-${width}-${kind}-top`, page, f);
            expect(g.input!.font).toBe(20);
            expect(g.error!.font).toBe(22.5);
            expect(g.error!.client).toBeGreaterThanOrEqual(48);
            expect(g.body!.height).toBeGreaterThan(60);
            for (const b of g.buttons) {
                expect(b.hit).toBe(true);
                expect(b.top).toBeGreaterThanOrEqual(0);
                expect(b.bottom).toBeLessThanOrEqual(height + 1);
                expect(b.height).toBeGreaterThanOrEqual(44);
            }
            if (kind === 'long') expect(g.error!.total).toBeGreaterThan(g.error!.client);
            await error.focus();
            await error.press('End');
            await expect
                .poll(() => error.evaluate((e) => e.scrollTop + e.clientHeight >= e.scrollHeight - 1))
                .toBe(true);
            const end = await saveReceipt(`error-${width}-${kind}-end`, page, f);
            for (const b of end.buttons) expect(b.hit).toBe(true);
            const body = f.locator('.phone-form-body');
            await body.hover();
            await page.mouse.wheel(0, 3000);
            await expect.poll(() => body.evaluate((e) => e.scrollTop)).toBeGreaterThan(0);
            await f.getByPlaceholder('Enter item name', { exact: true }).scrollIntoViewIfNeeded();
            await expect(f.getByPlaceholder('Enter item name', { exact: true })).toHaveValue(
                'Keep the unsaved synthetic draft'
            );
            await f.getByRole('button', { name: 'Cancel', exact: true }).click();
            await expect(f.getByRole('dialog')).toHaveCount(0);
        });
for (const family of ['shared', 'caller'] as const)
    for (const kind of ['control', 'stale'])
        test(`generation ${family} ${kind}`, async ({ page }) => {
            const f = await open(page, family, 'slow-edit-item');
            const name = f.getByPlaceholder('Enter item name', { exact: true });
            await name.fill('Old generation payload');
            await f.getByRole('button', { name: 'Save Changes', exact: true }).click();
            await expect(f.locator('.phone-form-actions button[type=submit]')).toBeDisabled();
            const result = f.getByTestId(family === 'shared' ? 'phone-form-result' : 'caller-result');
            if (kind === 'stale') {
                await f.getByRole('button', { name: 'Close Edit Item dialog', exact: true }).click();
                await expect(f.getByRole('dialog')).toHaveCount(0);
                await settle(f);
                await f
                    .getByRole('button', {
                        name: family === 'shared' ? 'Open phone form' : 'Open caller form',
                        exact: true,
                    })
                    .click();
                await settle(f);
                await expect(name).toBeEnabled();
                await name.fill('Fresh generation draft');
                await page.waitForTimeout(1800);
                await expect(f.getByRole('dialog')).toHaveCount(1);
                await expect(name).toHaveValue('Fresh generation draft');
                await expect(f.getByRole('button', { name: 'Save Changes', exact: true })).toBeEnabled();
                expect(JSON.parse((await result.textContent())!).lastSubmit).toBeNull();
                await saveReceipt(`generation-${family}-stale`, page, f, JSON.parse((await result.textContent())!));
            } else {
                await expect(f.getByRole('dialog')).toHaveCount(0);
                expect(JSON.parse((await result.textContent())!).lastSubmit.name).toBe('Old generation payload');
                await saveReceipt(`generation-${family}-control`, page, f, JSON.parse((await result.textContent())!));
            }
        });
for (const family of ['shared', 'caller'] as const)
    test(`reopened fonts before Save ${family}`, async ({ page }) => {
        const f = await open(page, family, 'edit-item');
        await textScale(f, 1.25);
        await f.getByRole('button', { name: 'Cancel', exact: true }).click();
        await expect(f.getByRole('dialog')).toHaveCount(0);
        await settle(f);
        await f
            .getByRole('button', { name: family === 'shared' ? 'Open phone form' : 'Open caller form', exact: true })
            .click();
        await settle(f);
        await textScale(f, 1.25);
        const g = await saveReceipt(`fonts-${family}-reopened`, page, f);
        expect(g.input!.font).toBe(20);
        for (const b of g.buttons) expect(b.font).toBe(20);
        await f.getByRole('button', { name: 'Save Changes', exact: true }).click();
        await expect(f.getByRole('dialog')).toHaveCount(0);
        const value = JSON.parse(
            (await f.getByTestId(family === 'shared' ? 'phone-form-result' : 'caller-result').textContent())!
        );
        expect(value.lastSubmit.properties.serialNumber).toBe('00001234');
    });
