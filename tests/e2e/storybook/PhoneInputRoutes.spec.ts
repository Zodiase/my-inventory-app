/** Fixed fictional caller composition. No App, database or physical-input proof. */
import { expect, test, type FrameLocator, type Page, type TestInfo } from '@playwright/test';

import { navigateFormBody, scrollSaveErrorToEnd, setTagSelected } from '../helpers/phone-app-proof';
import { settle, textScale } from './support/pr201Helpers';

const tagName = (number: number): string =>
    `Category ${String(number).padStart(2, '0')} — Cables, adapters and household accessories`;

async function open(page: Page, story: string, width: number, height: number, scale: number): Promise<FrameLocator> {
    await page.addLocatorHandler(
        page.getByRole('button', { name: 'Dismiss notification', exact: true }),
        async (button) => {
            await button.click();
        }
    );
    await page.setViewportSize({ width, height: height + 81 });
    await page.goto(`/?path=/story/prototypes-phoneappwiring--${story}&nav=false&panel=false`);
    const frame = page.frameLocator('#storybook-preview-iframe');
    await frame.locator('body').waitFor();
    for (let attempt = 0; attempt < 4; attempt++) {
        const actual = await frame.locator('body').evaluate(() => ({ width: innerWidth, height: innerHeight }));
        if (actual.width === width && actual.height === height) break;
        const outer = page.viewportSize()!;
        await page.setViewportSize({
            width: outer.width + width - actual.width,
            height: outer.height + height - actual.height,
        });
    }
    await expect
        .poll(() => frame.locator('body').evaluate(() => ({ width: innerWidth, height: innerHeight })))
        .toEqual({ width, height });
    await frame.getByRole('button', { name: 'Open caller form', exact: true }).click();
    await expect(frame.getByRole('dialog')).toBeVisible();
    await settle(frame);
    await textScale(frame, scale);
    await expect(frame.locator('input[name="name"]')).toHaveCSS('font-size', scale === 1 ? '16px' : '20px');
    return frame;
}

async function receipt(page: Page, frame: FrameLocator, info: TestInfo, phase: string): Promise<void> {
    const geometry = await frame.locator('body').evaluate(() => {
        const body = document.querySelector<HTMLElement>('.phone-form-body')!;
        const footer = document.querySelector<HTMLElement>('.phone-form-actions')!;
        const bounds = footer.getBoundingClientRect();
        return {
            viewport: { width: innerWidth, height: innerHeight },
            horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
            body: {
                top: body.scrollTop,
                max: body.scrollHeight - body.clientHeight,
                bottom: body.getBoundingClientRect().bottom,
            },
            footer: { top: bounds.top, bottom: bounds.bottom },
            buttons: [...footer.querySelectorAll('button')].map((button) => {
                const r = button.getBoundingClientRect();
                return {
                    text: button.textContent,
                    height: r.height,
                    hit: button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)),
                };
            }),
        };
    });
    expect(geometry.horizontalOverflow).toBe(false);
    expect(geometry.buttons).toHaveLength(2);
    if (geometry.viewport.width <= 640) {
        expect(geometry.footer.top).toBeGreaterThanOrEqual(0);
        expect(geometry.footer.bottom).toBeLessThanOrEqual(geometry.viewport.height + 1);
        expect(geometry.body.bottom).toBeLessThanOrEqual(geometry.footer.top + 1);
    }
    for (const button of geometry.buttons) {
        expect(button.height).toBeGreaterThanOrEqual(44);
        expect(button.hit).toBe(true);
    }
    await info.attach(`${phase}-geometry`, {
        body: JSON.stringify({ geometry, runtimeProof: false }),
        contentType: 'application/json',
    });
    await page.screenshot({ path: info.outputPath(`${phase}.png`) });
}

for (const { width, height } of [
    { width: 320, height: 568 },
    { width: 390, height: 480 },
    { width: 768, height: 1024 },
]) {
    for (const scale of [1, 1.25]) {
        test(`visible label desired-state and recovery ${width} ${scale}`, async ({ page }, info) => {
            const errors: string[] = [];
            page.on('pageerror', (error) => errors.push(error.message));
            const frame = await open(page, 'edit-item', width, height, scale);
            const dialog = frame.getByRole('dialog');
            await expect(dialog.getByText('2 of 60 tags selected', { exact: true })).toBeVisible();
            await setTagSelected(dialog, tagName(1), false);
            await setTagSelected(dialog, tagName(1), false);
            await expect(dialog.getByText('1 of 60 tags selected', { exact: true })).toBeVisible();
            await setTagSelected(dialog, tagName(1), true);
            await setTagSelected(dialog, tagName(60), true);
            await setTagSelected(dialog, tagName(60), true);
            await expect(dialog.getByText('3 of 60 tags selected', { exact: true })).toBeVisible();
            const scroll = await dialog
                .locator(width <= 640 ? '.phone-form-body' : '.phone-form-tags')
                .evaluate((node) => node.scrollTop);
            expect(scroll).toBeGreaterThan(0);
            await setTagSelected(dialog, tagName(60), false);
            await expect(dialog.getByText('2 of 60 tags selected', { exact: true })).toBeVisible();
            const save = dialog.getByRole('button', { name: 'Save Changes', exact: true });
            await save.scrollIntoViewIfNeeded();
            await receipt(page, frame, info, 'label-recovery');
            await save.click();
            await expect(dialog).toHaveCount(0);
            const output = JSON.parse((await frame.getByTestId('caller-result').textContent())!);
            expect(output.attempts).toBe(1);
            expect(output.lastSubmit.tagIds).toEqual(['synthetic-tag-1', 'synthetic-tag-0']);
            expect(output.lastSubmit.properties.serialNumber).toBe('00001234');
            expect(output.lastSubmit.properties.macAddresses).toHaveLength(2);
            await frame.getByRole('button', { name: 'Open caller form', exact: true }).click();
            await expect(dialog.locator('input[name="name"]')).toHaveValue('Synthetic router');
            await expect(dialog.getByRole('checkbox', { name: tagName(1), exact: true })).toBeChecked();
            await expect(dialog.getByRole('checkbox', { name: tagName(60), exact: true })).not.toBeChecked();
            await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
            await expect(dialog).toHaveCount(0);
            expect(errors).toEqual([]);
        });
    }
}

for (const scale of [1, 1.25]) {
    test(`supported body and error navigation ${scale}`, async ({ page }, info) => {
        const frame = await open(page, 'edit-container', 390, 480, scale);
        const dialog = frame.getByRole('dialog');
        const body = dialog.locator('.phone-form-body');
        const focus = dialog.locator('input[name="isContainer"]');
        await expect(focus).toBeChecked();
        for (const position of ['top', 'middle', 'end'] as const) {
            await navigateFormBody(body, focus, position);
            await expect(focus).toBeChecked();
            await expect(dialog.locator('input[name="name"]')).toHaveValue('Synthetic router');
            await receipt(page, frame, info, position);
        }
        await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
        await open(page, 'long-external-error', 390, 480, scale);
        await dialog.getByRole('button', { name: 'Save Changes', exact: true }).click();
        const error = dialog.getByRole('region', { name: 'Save error', exact: true });
        await expect(error).toContainText('Synthetic long server rejection.');
        await textScale(frame, scale);
        await expect(error).toHaveCSS('font-size', scale === 1 ? '18px' : '22.5px');
        const size = await error.evaluate((node) => ({ height: node.clientHeight, total: node.scrollHeight }));
        expect(size.height).toBeGreaterThanOrEqual(48);
        expect(size.height).toBeLessThanOrEqual(120);
        expect(size.total).toBeGreaterThan(size.height);
        await scrollSaveErrorToEnd(page, error, true);
        await receipt(page, frame, info, 'error-end');
        await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
        await frame.getByRole('button', { name: 'Open caller form', exact: true }).click();
        await expect(dialog.getByRole('region', { name: 'Save error', exact: true })).toHaveCount(0);
        await expect(dialog.locator('input[name="name"]')).toHaveValue('Synthetic router');
        await dialog.getByRole('button', { name: 'Close Edit Item dialog', exact: true }).click();
        await expect(dialog).toHaveCount(0);
    });
}
