/** Single-checkout default-layout invariants; NOT a live master/pixel comparison. */
import { test, expect, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
for (const [width, height] of [
    [320, 568],
    [641, 720],
    [1280, 720],
])
    test(`default form retains field gaps ${width}x${height}`, async ({ page, baseURL }) => {
        if (baseURL === undefined) throw new Error('Storybook baseURL missing');
        const dir = path.resolve('test-results/phone-default-layout', `${width}x${height}`);
        await mkdir(dir, { recursive: true });
        const errors: string[] = [];
        page.on('pageerror', (e) => errors.push(e.message));
        const frame = await openDefault(page, baseURL, width, height);
        const geometry = await frame.getByRole('dialog').evaluate((dialog) => {
            const form = dialog.querySelector('form');
            const root = form?.firstElementChild;
            if (!root) throw new Error('Default form root missing');
            return {
                viewport: [innerWidth, innerHeight],
                documentWidth: document.documentElement.scrollWidth,
                forms: dialog.querySelectorAll('form').length,
                optIns: dialog.querySelectorAll('.phone-form,.phone-form-body,.item-dialog-phone-form,.phone-form-tags')
                    .length,
                children: [...root.children].map((el) => {
                    const b = el.getBoundingClientRect();
                    return {
                        gap: el.className.includes('StyledBoxGap'),
                        top: b.top,
                        bottom: b.bottom,
                        height: b.height,
                    };
                }),
            };
        });
        await page.screenshot({ path: path.join(dir, 'top.png'), fullPage: true, animations: 'disabled' });
        await frame.getByPlaceholder('Enter item name', { exact: true }).fill('Discard this default draft');
        const cancel = frame.getByRole('button', { name: 'Cancel', exact: true });
        await cancel.scrollIntoViewIfNeeded();
        const actions = await cancel.evaluate((el) => {
            const b = el.getBoundingClientRect();
            return {
                top: b.top,
                bottom: b.bottom,
                height: b.height,
                hit: el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)),
            };
        });
        await page.screenshot({ path: path.join(dir, 'actions.png'), fullPage: true, animations: 'disabled' });
        await cancel.click();
        await expect(frame.getByRole('dialog')).toHaveCount(0);
        await frame.getByRole('button', { name: 'Create Item', exact: true }).click();
        await expect(frame.getByPlaceholder('Enter item name', { exact: true })).toHaveValue('');
        const close = frame.getByRole('button', { name: 'Close Create New Item dialog', exact: true });
        await close.scrollIntoViewIfNeeded();
        await close.click();
        await expect(frame.getByRole('dialog')).toHaveCount(0);
        await writeFile(
            path.join(dir, 'computed.json'),
            JSON.stringify(
                { geometry, actions, errors, singleCheckoutInvariant: true, actualMasterComparison: false },
                null,
                2
            )
        );
        expect(geometry.viewport).toEqual([width, height]);
        expect(geometry.documentWidth).toBeLessThanOrEqual(width + 1);
        expect(geometry.forms).toBe(1);
        expect(geometry.optIns).toBe(0);
        expect(geometry.children).toHaveLength(11);
        expect(geometry.children.filter((c) => c.gap)).toHaveLength(5);
        for (const [i, child] of geometry.children.entries()) {
            expect(child.height).toBeGreaterThan(0);
            const next = geometry.children[i + 1];
            if (next) expect(child.bottom).toBeLessThanOrEqual(next.top + 1);
        }
        expect(actions.top).toBeGreaterThanOrEqual(0);
        expect(actions.bottom).toBeLessThanOrEqual(height + 1);
        expect(actions.height).toBeGreaterThanOrEqual(44);
        expect(actions.hit).toBe(true);
        expect(errors).toEqual([]);
    });
async function openDefault(page: Page, url: string, width: number, height: number) {
    await page.setViewportSize({ width, height: height + 81 });
    await page.goto(`${url}/?path=/story/ui-itemdialog--in-app-shell&nav=false&panel=false`);
    await page.addLocatorHandler(
        page.getByRole('button', { name: 'Dismiss notification', exact: true }),
        async (notification) => {
            await notification.click();
        }
    );
    const frame = page.frameLocator('#storybook-preview-iframe');
    const create = frame.getByRole('button', { name: 'Create Item', exact: true });
    await create.waitFor();
    for (let n = 0; n < 3; n++) {
        const actual = await frame.locator('body').evaluate(() => ({ width: innerWidth, height: innerHeight }));
        if (actual.width === width && actual.height === height) break;
        const outer = page.viewportSize();
        if (outer === null) throw new Error('Owned viewport missing');
        await page.setViewportSize({
            width: outer.width + width - actual.width,
            height: outer.height + height - actual.height,
        });
    }
    await create.click();
    await frame.getByRole('dialog').waitFor();
    await frame.locator('body').evaluate(async (body) => {
        await Promise.all(
            body
                .getAnimations({ subtree: true })
                .filter((a) => a.effect?.getComputedTiming().endTime !== Infinity)
                .map((a) => a.finished.catch(() => undefined))
        );
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    return frame;
}
