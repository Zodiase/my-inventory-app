import { expect, test, type FrameLocator, type Page } from '@playwright/test';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
const evidence = path.resolve('test-results/phone-app-wiring/evidence');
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
    await page.goto(`/?path=/story/prototypes-phoneappwiring--${story}&nav=false&panel=false`);
    await page.addLocatorHandler(
        page.getByRole('button', { name: 'Dismiss notification', exact: true }),
        async (notification) => {
            await notification.click();
        }
    );
    const frame = page.frameLocator('#storybook-preview-iframe');
    await frame.getByRole('button', { name: 'Open caller form' }).waitFor();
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
    await frame.getByRole('button', { name: 'Open caller form' }).click();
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
    return JSON.parse((await frame.getByTestId('caller-result').textContent()) ?? '{}');
}

const common = [
    [320, 568],
    [390, 480],
    [641, 720],
    [1280, 720],
];
const states = ['create', 'edit-item', 'edit-container', 'external-error', 'busy', 'invalid-mac'];
for (const story of states)
    for (const [width, height] of story === 'edit-container'
        ? [...common, [360, 640], [430, 932], [768, 1024], [1600, 1000]]
        : common)
        for (const scale of [1, 1.25])
            test(`${story} ${width}x${height} text${scale}`, async ({ page }) => {
                const errors: string[] = [];
                page.on('pageerror', (e) => errors.push(e.message));
                const frame = await manager(page, story, width, height);
                await textScale(frame, scale);
                const id = `${story}-${width}x${height}-${scale}`;
                const dir = path.join(evidence, id);
                await mkdir(dir, { recursive: true });
                const capture = async (n: string) =>
                    await page.screenshot({ path: path.join(dir, `${n}.png`), fullPage: true, animations: 'disabled' });
                const initial = await geometry(frame);
                expect(initial.documentWidth).toBeLessThanOrEqual(width + 1);
                expect(await frame.locator('form').count()).toBe(1);
                expect(initial.input?.font).toBe(scale * 16);
                if (width <= 640) phoneActions(initial);
                await capture('top');
                await frame.getByLabel('Manufacturer', { exact: true }).scrollIntoViewIfNeeded();
                await capture('device');
                const firstMac = frame.getByLabel('MAC address 1', { exact: true });
                if ((await firstMac.count()) !== 0) {
                    await firstMac.scrollIntoViewIfNeeded();
                    await capture('first-mac');
                }
                const owner = width <= 640 ? '.phone-form-body' : '.item-dialog-content';
                await frame.locator(owner).evaluate((n) => {
                    n.scrollTop = (n.scrollHeight - n.clientHeight) / 2;
                });
                await settle(frame);
                await capture('middle');
                await frame.locator(owner).evaluate((n) => {
                    n.scrollTop = n.scrollHeight;
                });
                await settle(frame);
                const bottom = await geometry(frame);
                if (width <= 640) phoneActions(bottom);
                await capture('actions');
                const save = frame.getByRole('dialog').locator('button[type=submit]');
                const name = frame.locator('input[name=name]');
                let errorProof: unknown = null;
                let errorTopProof: unknown = null;
                let validationProof: unknown = null;
                if (story === 'busy') {
                    await expect(save).toBeDisabled();
                    await expect(frame.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
                    await frame.getByRole('button', { name: 'Close Edit Item dialog', exact: true }).click();
                    await expect(frame.getByRole('dialog')).toHaveCount(0);
                    expect((await result(frame)).attempts).toBe(0);
                } else {
                    if (story === 'create') await name.fill('Synthetic new item');
                    if (story === 'external-error') {
                        await name.fill('Unsaved edited router');
                        await save.click();
                        const error = frame.getByText(
                            'Synthetic server rejection. The unsaved device draft is retained for a retry.',
                            { exact: true }
                        );
                        await expect(error).toBeVisible();
                        await textScale(frame, scale);
                        errorProof = await error.evaluate((el) => {
                            const r = el.getBoundingClientRect();
                            const form = document.querySelector('form');
                            const f = form?.getBoundingClientRect();
                            return {
                                outsideForm: !form?.contains(el),
                                error: { top: r.top, bottom: r.bottom, height: r.height },
                                formTop: f?.top,
                                font: parseFloat(getComputedStyle(el).fontSize),
                            };
                        });
                        expect((errorProof as { outsideForm: boolean }).outsideForm).toBe(true);
                        if (width <= 640) {
                            const g = await geometry(frame);
                            phoneActions(g);
                            expect((errorProof as { error: { bottom: number } }).error.bottom).toBeLessThanOrEqual(
                                g.body?.y ?? 0
                            );
                        }
                        await capture('external-error');
                        await frame.locator(owner).evaluate((node) => {
                            node.scrollTop = 0;
                        });
                        await settle(frame);
                        await capture('external-error-top');
                        const errorTop = await error.boundingBox();
                        expect(errorTop?.y).toBeGreaterThanOrEqual(0);
                        expect((errorTop?.y ?? 0) + (errorTop?.height ?? 0)).toBeLessThanOrEqual(height);
                        const nameTop = await name.boundingBox();
                        errorTopProof = { error: errorTop, name: nameTop, layout: await geometry(frame) };
                        expect(nameTop?.y).toBeGreaterThanOrEqual((errorTop?.y ?? 0) + (errorTop?.height ?? 0));
                        if (width <= 640) phoneActions(await geometry(frame));
                        await expect(name).toHaveValue('Unsaved edited router');
                    }
                    if (story === 'invalid-mac') {
                        await save.click();
                        await expect(
                            frame.getByText('Enter a valid 48-bit MAC address.', { exact: true })
                        ).toBeVisible();
                        await textScale(frame, scale);
                        await save.click();
                        await settle(frame);
                        expect((await result(frame)).attempts).toBe(0);
                        const field = frame.getByLabel('MAC address 1', { exact: true });
                        await expect(field).toBeFocused();
                        validationProof = await field.evaluate((el) => {
                            const group = el.closest('[data-device-field]');
                            const r = group?.getBoundingClientRect();
                            const b = document.querySelector('.phone-form-body')?.getBoundingClientRect();
                            return { top: r?.top, bottom: r?.bottom, bodyTop: b?.top, bodyBottom: b?.bottom };
                        });
                        if (width <= 640) {
                            const v = validationProof as {
                                top: number;
                                bottom: number;
                                bodyTop: number;
                                bodyBottom: number;
                            };
                            expect(v.top).toBeGreaterThanOrEqual(v.bodyTop - 1);
                            expect(v.bottom).toBeLessThanOrEqual(v.bodyBottom + 1);
                            phoneActions(await geometry(frame));
                        }
                        await capture('validation');
                        await field.fill('00:11:22:33:44:55');
                    }
                    if (story === 'edit-item' || story === 'edit-container') {
                        await name.fill('Discard this draft');
                        await frame.getByRole('button', { name: 'Cancel', exact: true }).click();
                        await expect(frame.getByRole('dialog')).toHaveCount(0);
                        await frame.getByRole('button', { name: 'Open caller form' }).click();
                        await expect(name).toHaveValue('Synthetic router');
                        await settle(frame);
                        await textScale(frame, scale);
                        const reopenedFonts = await frame.locator('form').evaluate((form) => ({
                            input: parseFloat(getComputedStyle(form.querySelector('input[name=name]')!).fontSize),
                            button: parseFloat(
                                getComputedStyle(form.querySelector('.phone-form-actions button')!).fontSize
                            ),
                        }));
                        expect(reopenedFonts).toEqual({ input: 16 * scale, button: 16 * scale });
                    }
                    await save.click();
                    await expect(frame.getByRole('dialog')).toHaveCount(0);
                    const outcome = await result(frame);
                    expect(outcome.attempts).toBe(story === 'external-error' ? 2 : 1);
                    expect(outcome.lastSubmit.name).toBe(
                        story === 'create'
                            ? 'Synthetic new item'
                            : story === 'external-error'
                              ? 'Unsaved edited router'
                              : 'Synthetic router'
                    );
                    if (story !== 'create') {
                        expect(outcome.lastSubmit.properties.serialNumber).toBe('00001234');
                        expect(outcome.lastSubmit.properties.macAddresses).toHaveLength(2);
                        expect(outcome.lastSubmit.properties.condition).toBe('Retain unrelated synthetic note');
                        expect(outcome.lastSubmit.containerId).toBe('synthetic-parent');
                        expect(outcome.lastSubmit.tagIds).toEqual(['synthetic-tag-0', 'synthetic-tag-1']);
                    }
                }
                expect(errors).toEqual([]);
                await writeFile(
                    path.join(dir, 'computed.json'),
                    JSON.stringify(
                        {
                            story,
                            viewport: { width, height },
                            scale,
                            initial,
                            bottom,
                            errorProof,
                            errorTopProof,
                            validationProof,
                            errors,
                            runtimeProof: false,
                            syntheticComposition: true,
                        },
                        null,
                        2
                    )
                );
            });

test('actual application callers opt in only Create and Edit; other source bytes unchanged', async () => {
    const expected: Record<string, string> = {
        'meteor-app/imports/ui/App.tsx': '43082dd7d585bf3e3f2287ea77e93daf17b09963760e0369feb06b645b516d2b',
        'meteor-app/imports/ui/ItemDetailView.tsx': 'b69b17b067d675c572d5143699a67807ed7c98b3bd86021ae8af3c29edbdebba',
    };
    for (const [file, hash] of Object.entries(expected)) {
        const source = await readFile(path.resolve(file), 'utf8');
        expect(source.match(/^\s+phoneFormActions$/gm)).toHaveLength(2);
        let normalized = source;
        if (file.endsWith('ItemDetailView.tsx')) {
            const allowedErrorRegion =
                '{errorMessage !== undefined && (\n                        <Text\n                            className="phone-form-error"\n                            role="region"\n                            aria-label="Save error"\n                            tabIndex={0}\n                            color="status-critical"\n                        >\n                            {errorMessage}\n                        </Text>\n                    )}';
            expect(source.split(allowedErrorRegion)).toHaveLength(2);
            normalized = source.replace(
                allowedErrorRegion,
                '{errorMessage !== undefined && <Text color="status-critical">{errorMessage}</Text>}'
            );
        }
        const original = normalized.replace(/^\s+phoneFormActions\n/gm, '');
        expect(createHash('sha256').update(original).digest('hex')).toBe(hash);
        if (file.endsWith('ItemDetailView.tsx')) {
            const deleted = source.slice(source.indexOf('{isConfirmingDelete &&'), source.indexOf('{isEditing &&'));
            const moved = source.slice(source.indexOf('{isMoving &&'));
            expect(deleted).not.toContain('phoneFormActions');
            expect(moved).not.toContain('phoneFormActions');
            expect(source.match(/className="phone-form-error"/g)).toHaveLength(1);
            expect(source).toContain('role="region"');
        }
    }
});
