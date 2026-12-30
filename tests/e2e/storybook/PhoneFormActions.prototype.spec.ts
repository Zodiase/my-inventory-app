/** Full-manager synthetic layout/interaction controls; no native keyboard or app persistence proof. */
import { expect, test, type FrameLocator, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const common = [
    [320, 568],
    [390, 480],
    [1280, 720],
];
const long = [
    [320, 568],
    [360, 640],
    [390, 844],
    [430, 932],
    [390, 480],
    [390, 240],
    [640, 720],
    [641, 720],
    [768, 1024],
    [1280, 720],
    [1600, 1000],
];
const maximum = [
    [320, 568],
    [430, 932],
];
const stories = [
    'create-empty',
    'create-many-tags',
    'edit-item',
    'edit-container-long',
    'invalid-mac',
    'submitting',
    'error-recovery',
    'maximum-mac-rows',
    'no-cancel',
];
const evidence = path.resolve('test-results/phone-form-prototype/evidence');

async function settle(frame: FrameLocator): Promise<void> {
    await frame.locator('body').evaluate(async (body) => {
        await Promise.all(
            body
                .getAnimations({ subtree: true })
                .filter((a) => a.effect?.getComputedTiming().endTime !== Infinity)
                .map((a) => a.finished.catch(() => undefined))
        );
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
}
async function textScale(frame: FrameLocator, scale: number): Promise<void> {
    await frame.locator('body').evaluate((body, factor) => {
        const scope = window as unknown as {
            phoneFontOriginals?: Map<HTMLElement, { value: string; priority: string }>;
        };
        const originals = scope.phoneFontOriginals ?? new Map<HTMLElement, { value: string; priority: string }>();
        scope.phoneFontOriginals = originals;
        for (const [node, old] of originals)
            if (node.isConnected) {
                if (old.value) node.style.setProperty('font-size', old.value, old.priority);
                else node.style.removeProperty('font-size');
            }
        const nodes = [...body.querySelectorAll<HTMLElement>('*')];
        const fonts = nodes.map((node) => ({ node, px: parseFloat(getComputedStyle(node).fontSize) }));
        for (const { node, px } of fonts) {
            if (!originals.has(node))
                originals.set(node, {
                    value: node.style.getPropertyValue('font-size'),
                    priority: node.style.getPropertyPriority('font-size'),
                });
            if (factor !== 1 && Number.isFinite(px))
                node.style.setProperty('font-size', `${px * factor}px`, 'important');
        }
    }, scale);
    await settle(frame);
}
async function geometry(frame: FrameLocator) {
    return await frame.locator('body').evaluate(() => {
        const box = (element: Element | null) => {
            if (!(element instanceof HTMLElement)) return null;
            const r = element.getBoundingClientRect(),
                style = getComputedStyle(element);
            return {
                x: r.x,
                y: r.y,
                right: r.right,
                bottom: r.bottom,
                width: r.width,
                height: r.height,
                client: element.clientHeight,
                total: element.scrollHeight,
                scroll: element.scrollTop,
                overflow: style.overflowY,
                font: parseFloat(style.fontSize),
            };
        };
        const form = document.querySelector('form');
        const buttons = [...document.querySelectorAll<HTMLButtonElement>('.phone-form-actions button')].map(
            (button) => {
                const r = button.getBoundingClientRect(),
                    hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
                return {
                    label: button.textContent,
                    disabled: button.disabled,
                    formOwner: button.form === form,
                    hit: hit !== null && button.contains(hit),
                    ...box(button),
                };
            }
        );
        return {
            viewport: { width: innerWidth, height: innerHeight },
            documentWidth: document.documentElement.scrollWidth,
            documentScroll: document.scrollingElement?.scrollTop,
            dialog: box(document.querySelector('.item-dialog-content')),
            header: box(document.querySelector('.item-dialog-header')),
            body: box(document.querySelector('.phone-form-body')),
            actions: box(document.querySelector('.phone-form-actions')),
            tags: box(document.querySelector('.phone-form-tags')),
            input: box(document.querySelector('input[name=name]')),
            buttons,
        };
    });
}
async function manager(page: Page, story: string, width: number, height: number) {
    await page.setViewportSize({ width, height: height + 81 });
    await page.goto(`/?path=/story/prototypes-phoneformactions--${story}&nav=false&panel=false`);
    await page.addLocatorHandler(
        page.getByRole('button', { name: 'Dismiss notification', exact: true }),
        async (notification) => {
            await notification.click();
        }
    );
    const frame = page.frameLocator('#storybook-preview-iframe');
    await frame.getByRole('button', { name: 'Open phone form' }).waitFor();
    for (let i = 0; i < 3; i++) {
        const actual = await frame.locator('body').evaluate(() => ({ width: innerWidth, height: innerHeight }));
        if (actual.width === width && actual.height === height) break;
        const outer = page.viewportSize();
        if (outer === null) throw new Error('Missing owned browser viewport');
        await page.setViewportSize({
            width: outer.width + width - actual.width,
            height: outer.height + height - actual.height,
        });
    }
    await expect
        .poll(() => frame.locator('body').evaluate(() => ({ width: innerWidth, height: innerHeight })))
        .toEqual({ width, height });
    await frame.getByRole('button', { name: 'Open phone form' }).click();
    await frame.getByRole('dialog').waitFor();
    await settle(frame);
    return frame;
}
function phoneActions(g: Awaited<ReturnType<typeof geometry>>) {
    expect(g.actions).not.toBeNull();
    expect(g.body).not.toBeNull();
    if (g.actions === null || g.body === null) throw new Error('Prototype layout absent');
    expect(g.actions.y).toBeGreaterThanOrEqual(0);
    expect(g.actions.bottom).toBeLessThanOrEqual(g.viewport.height + 1);
    expect(g.body.bottom).toBeLessThanOrEqual(g.actions.y + 1);
    for (const button of g.buttons) {
        expect(button.y).toBeGreaterThanOrEqual(0);
        expect(button.bottom).toBeLessThanOrEqual(g.viewport.height + 1);
        expect(button.height).toBeGreaterThanOrEqual(44);
        expect(button.formOwner).toBe(true);
        if (!button.disabled) expect(button.hit).toBe(true);
    }
    if (g.tags !== null) expect(g.tags.overflow).toBe('visible');
}
async function result(frame: FrameLocator) {
    return JSON.parse((await frame.getByTestId('phone-form-result').textContent()) ?? '{}');
}

for (const story of stories)
    for (const [width, height] of story === 'edit-container-long'
        ? long
        : story === 'maximum-mac-rows'
          ? maximum
          : common)
        for (const scale of [1, 1.25]) {
            test(`phone form ${story} ${width}x${height} text${scale}`, async ({ page }) => {
                const errors: string[] = [];
                page.on('pageerror', (error) => errors.push(error.message));
                const frame = await manager(page, story, width, height);
                await textScale(frame, scale);
                const id = `${story}-${width}x${height}-${scale}`;
                await mkdir(path.join(evidence, id), { recursive: true });
                const capture = async (name: string) =>
                    await page.screenshot({
                        path: path.join(evidence, id, `${name}.png`),
                        fullPage: true,
                        animations: 'disabled',
                    });
                const initial = await geometry(frame);
                expect(initial.documentWidth).toBeLessThanOrEqual(width + 1);
                expect(await frame.getByRole('dialog').locator('form').count()).toBe(1);
                if (width <= 640) phoneActions(initial);
                await capture('top');
                const owner = width <= 640 ? '.phone-form-body' : '.item-dialog-content';
                await frame.locator(owner).evaluate((node) => {
                    node.scrollTop = (node.scrollHeight - node.clientHeight) / 2;
                });
                await settle(frame);
                const middle = await geometry(frame);
                if (width <= 640) {
                    phoneActions(middle);
                    expect(middle.actions?.y).toBeCloseTo(initial.actions?.y ?? 0, 0);
                }
                await capture('middle');
                await frame.locator(owner).evaluate((node) => {
                    node.scrollTop = node.scrollHeight;
                });
                await settle(frame);
                const bottom = await geometry(frame);
                if (width <= 640) {
                    phoneActions(bottom);
                    expect(bottom.actions?.y).toBeCloseTo(initial.actions?.y ?? 0, 0);
                }
                await capture('actions');
                const save = frame.getByRole('dialog').locator('button[type=submit]');
                if (width > 640) await save.scrollIntoViewIfNeeded();

                let shortDiagnostic: unknown = null;
                if (height === 240) {
                    const field = frame.getByLabel('MAC address 1', { exact: true });
                    await field.fill('invalid-address');
                    await save.click();
                    await expect(frame.getByText('Enter a valid 48-bit MAC address.', { exact: true })).toBeVisible();
                    await textScale(frame, scale);
                    await save.click();
                    await settle(frame);
                    const focused = await geometry(frame);
                    phoneActions(focused);
                    const group = field.locator('xpath=ancestor::*[@data-device-field][1]');
                    const measure = async () =>
                        await group.evaluate((element) => {
                            const r = element.getBoundingClientRect();
                            const body = document.querySelector('.phone-form-body');
                            if (!(body instanceof HTMLElement)) throw new Error('Body absent');
                            const b = body.getBoundingClientRect();
                            return {
                                top: r.top,
                                bottom: r.bottom,
                                height: r.height,
                                bodyTop: b.top,
                                bodyBottom: b.bottom,
                                bodyHeight: body.clientHeight,
                                fits: r.top >= b.top - 1 && r.bottom <= b.bottom + 1,
                            };
                        });
                    const focus = await measure();
                    await group.evaluate((el) => el.scrollIntoView({ block: 'start' }));
                    await settle(frame);
                    const start = await measure();
                    expect(start.top).toBeGreaterThanOrEqual(start.bodyTop - 1);
                    phoneActions(await geometry(frame));
                    await capture('short-label');
                    await group.evaluate((el) => el.scrollIntoView({ block: 'end' }));
                    await settle(frame);
                    const end = await measure();
                    expect(end.bottom).toBeLessThanOrEqual(end.bodyBottom + 1);
                    phoneActions(await geometry(frame));
                    await capture('short-error');
                    shortDiagnostic = {
                        focus,
                        start,
                        end,
                        fullGroupFitsCapacity: focus.height <= focus.bodyHeight,
                        physicalKeyboard: 'UNVERIFIED',
                    };
                }
                let validation: unknown = null;
                if (story === 'invalid-mac') {
                    await save.click();
                    await expect(frame.getByText('Enter a valid 48-bit MAC address.', { exact: true })).toBeVisible();
                    await textScale(frame, scale);
                    await save.click();
                    await settle(frame);
                    const field = frame.getByLabel('MAC address 1', { exact: true });
                    await expect(field).toBeFocused();
                    validation = await field.evaluate((input) => {
                        const group = input.closest('[data-device-field]');
                        if (group === null) throw new Error('Field group absent');
                        const rect = group.getBoundingClientRect();
                        let top = 0,
                            bottom = innerHeight;
                        for (let p = group.parentElement; p !== null; p = p.parentElement)
                            if (/(auto|scroll|hidden|clip)/u.test(getComputedStyle(p).overflowY)) {
                                const r = p.getBoundingClientRect();
                                top = Math.max(top, r.top + p.clientTop);
                                bottom = Math.min(bottom, r.top + p.clientTop + p.clientHeight);
                            }
                        return {
                            top: rect.top,
                            bottom: rect.bottom,
                            visibleTop: top,
                            visibleBottom: bottom,
                            fits: rect.top >= top - 1 && rect.bottom <= bottom + 1,
                        };
                    });
                    expect((validation as { fits: boolean }).fits).toBe(true);
                    await capture('validation');
                    await expect(frame.getByLabel('Interface 2', { exact: true })).toHaveValue('Wi-Fi');
                    await field.fill('AA:BB:CC:DD:EE:FF');
                    await expect(field).toBeFocused();
                    await save.click();
                    await expect(frame.getByRole('dialog')).toHaveCount(0);
                    expect((await result(frame)).submitCount).toBe(1);
                } else if (story === 'submitting') {
                    await expect(save).toBeDisabled();
                    await expect(frame.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
                    await frame.getByRole('button', { name: 'Close Edit Item dialog' }).click();
                    await expect(frame.getByRole('dialog')).toHaveCount(0);
                    expect((await result(frame)).submitCount).toBe(0);
                } else if (['create-many-tags', 'edit-item', 'error-recovery', 'no-cancel'].includes(story)) {
                    if (story.startsWith('create'))
                        await frame.getByPlaceholder('Enter item name', { exact: true }).fill('Synthetic new item');
                    if (story === 'no-cancel')
                        await expect(frame.getByRole('button', { name: 'Cancel', exact: true })).toHaveCount(0);
                    await save.click();
                    if (story === 'error-recovery') {
                        await expect(frame.getByText('Synthetic save error. Retry retains this draft.')).toBeVisible();
                        await expect(frame.getByPlaceholder('Enter item name', { exact: true })).toHaveValue(
                            'Prototype router'
                        );
                        await capture('external-error-bottom');
                        await frame.locator(owner).evaluate((node) => {
                            node.scrollTop = 0;
                        });
                        await textScale(frame, scale);
                        await settle(frame);
                        const errorText = frame.getByText('Synthetic save error. Retry retains this draft.');
                        await expect(errorText).toBeInViewport({ ratio: 1 });
                        if (width <= 640) phoneActions(await geometry(frame));
                        await capture('external-error');
                        if (width > 640) await save.scrollIntoViewIfNeeded();
                        await save.click();
                    }
                    await expect(frame.getByRole('dialog')).toHaveCount(0);
                    const value = await result(frame);
                    expect(value.submitCount).toBe(story === 'error-recovery' ? 2 : 1);
                    if (story === 'error-recovery') await capture('recovered');
                    if (story !== 'create-many-tags') {
                        expect(value.lastSubmit.properties.serialNumber).toBe('00001234');
                        expect(value.lastSubmit.properties.condition).toBe('Retain unrelated synthetic note');
                    }
                } else {
                    if (story === 'create-empty') {
                        await expect(save).toBeDisabled();
                        await frame.getByPlaceholder('Enter item name', { exact: true }).fill('Unsaved draft');
                        await expect(save).toBeEnabled();
                    }
                    await frame.getByRole('button', { name: 'Cancel', exact: true }).click();
                    await expect(frame.getByRole('dialog')).toHaveCount(0);
                    const value = await result(frame);
                    expect(value.submitCount).toBe(0);
                    expect(value.cancelCount).toBe(1);
                    await frame.getByRole('button', { name: 'Open phone form' }).click();
                    await settle(frame);
                    await expect(frame.getByPlaceholder('Enter item name', { exact: true })).toHaveValue(
                        story === 'create-empty' ? '' : 'Prototype router'
                    );
                    await settle(frame);
                    await textScale(frame, scale);
                    const reopenedFonts = await frame.locator('form').evaluate((form) => ({
                        input: parseFloat(getComputedStyle(form.querySelector('input[name=name]')!).fontSize),
                        button: parseFloat(
                            getComputedStyle(form.querySelector('.phone-form-actions button')!).fontSize
                        ),
                    }));
                    expect(reopenedFonts).toEqual({ input: 16 * scale, button: 16 * scale });
                    await frame
                        .getByRole('dialog')
                        .getByRole('button', { name: /Close .* dialog/u })
                        .click();
                    await expect(frame.getByRole('dialog')).toHaveCount(0);
                }
                expect(errors).toEqual([]);
                await writeFile(
                    path.join(evidence, id, 'computed.json'),
                    JSON.stringify(
                        {
                            story,
                            scale,
                            width,
                            height,
                            outer: page.viewportSize(),
                            initial,
                            middle,
                            bottom,
                            validation,
                            shortDiagnostic,
                            errors,
                            physicalKeyboard: 'UNVERIFIED',
                            stressDiagnostic: height === 240,
                        },
                        null,
                        2
                    )
                );
            });
        }

// Pixel-found wrapped-label regression: fixed opt-in list rows must retain intrinsic height.
for (const width of [640, 641, 1280])
    test(`wrapped tag row intrinsic height ${width}x720 text1.25`, async ({ page }) => {
        const frame = await manager(page, 'edit-container-long', width, 720);
        await textScale(frame, 1.25);
        const first = frame.getByTestId('tag-touch-target-synthetic-tag-0');
        await first.scrollIntoViewIfNeeded();
        await settle(frame);
        const rows = await frame.locator('.phone-form-tags').evaluate((list) => {
            const targets = [...list.querySelectorAll<HTMLElement>('[data-testid^="tag-touch-target-"]')];
            return {
                viewport: { width: innerWidth, height: innerHeight },
                height: list.getBoundingClientRect().height,
                overflow: getComputedStyle(list).overflowY,
                rows: targets.map((target) => {
                    let row: HTMLElement = target;
                    while (row.parentElement !== list) {
                        if (row.parentElement === null) throw new Error('Missing owned synthetic tag row');
                        row = row.parentElement;
                    }
                    const text = target.querySelector('span') ?? target;
                    const range = document.createRange();
                    range.selectNodeContents(text);
                    const painted = range.getBoundingClientRect();
                    const rect = row.getBoundingClientRect();
                    const touch = target.getBoundingClientRect();
                    return {
                        rowTop: rect.top,
                        rowBottom: rect.bottom,
                        rowHeight: rect.height,
                        textTop: painted.top,
                        textBottom: painted.bottom,
                        touchHeight: touch.height,
                        shrink: getComputedStyle(row).flexShrink,
                    };
                }),
            };
        });
        expect(rows.rows).toHaveLength(60);
        expect(rows.viewport).toEqual({ width, height: 720 });
        if (width > 640) {
            expect(rows.height).toBeLessThanOrEqual(400);
            expect(rows.overflow).toBe('auto');
        } else expect(rows.overflow).toBe('visible');
        for (const [index, row] of rows.rows.entries()) {
            expect(row.touchHeight).toBeGreaterThanOrEqual(44);
            expect(row.rowHeight).toBeGreaterThanOrEqual(44);
            expect(row.textTop).toBeGreaterThanOrEqual(row.rowTop - 1);
            expect(row.textBottom).toBeLessThanOrEqual(row.rowBottom + 1);
            const next = rows.rows[index + 1];
            if (next !== undefined) expect(row.textBottom).toBeLessThanOrEqual(next.textTop);
        }
        const dir = path.join(evidence, `wrapped-rows-${width}x720-1.25`);
        await mkdir(dir, { recursive: true });
        await page.screenshot({ path: path.join(dir, 'tags.png'), fullPage: true, animations: 'disabled' });
        await first.click();
        await expect(frame.getByText('1 of 60 tags selected')).toBeVisible();
        await first.click();
        await expect(frame.getByText('2 of 60 tags selected')).toBeVisible();
        await frame.getByRole('button', { name: 'Close Edit Item dialog' }).scrollIntoViewIfNeeded();
        await frame.getByRole('button', { name: 'Close Edit Item dialog' }).click();
        await expect(frame.getByRole('dialog')).toHaveCount(0);
        expect((await result(frame)).submitCount).toBe(0);
        await writeFile(
            path.join(dir, 'computed.json'),
            JSON.stringify({ ...rows, runtime: 'synthetic-only' }, null, 2)
        );
    });
