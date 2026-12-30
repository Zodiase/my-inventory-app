import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { expect, type Locator, type Page, type TestInfo } from '@playwright/test';

import type InventoryItem from '../../../meteor-app/imports/model/InventoryItem';
import type { PropertyValues } from '../../../meteor-app/imports/model/PropertyValues';
import { assertPhoneAppTarget } from '../../../scripts/phone-app-target.mjs';

import { callMeteorMethod } from './database';

export const description = 'Fictional phone form proof with a deliberately long readable description. '
    .repeat(16)
    .trim();
export const device: PropertyValues = {
    make: 'Synthetic Harbor',
    model: 'ZX-04',
    serialNumber: '00001234',
    macAddresses: [
        { label: 'Ethernet', address: '02:00:00:00:01:01' },
        { label: 'Wi-Fi', address: '02:00:00:00:01:02' },
    ],
    fixtureType: 'phone-app-proof',
    searchAliases: ['synthetic-preserved-alias'],
};
export const tagNames = Array.from(
    { length: 6 },
    (_, n) =>
        `Synthetic tag ${n + 1} — long listening equipment and recording accessories classification for readable phone forms`
);

export function target(page: Page, info: TestInfo, baseURL: string | undefined, beforeNavigation = false): void {
    const config = resolve('playwright.config.js');
    assertPhoneAppTarget({
        env: process.env,
        project: info.project.name,
        baseURL,
        pageURL: beforeNavigation ? null : page.url(),
        configHash: createHash('sha256').update(readFileSync(config)).digest('hex'),
        configPath: info.config.configFile,
        cwd: process.cwd(),
        workers: info.config.workers,
        retries: info.project.retries,
        fullyParallel: info.config.fullyParallel,
        forbidOnly: info.config.forbidOnly,
    });
}

export async function seed(
    page: Page,
    info: TestInfo,
    baseURL: string | undefined,
    name: string
): Promise<{ parent: string; tagIds: string[]; item: string }> {
    const invoke = async <T>(method: 'items.createItem' | 'tags.createTag', ...args: unknown[]): Promise<T> => {
        target(page, info, baseURL);
        return await callMeteorMethod<T>(page, method, ...args);
    };
    const parent = await invoke<string>('items.createItem', {
        name: 'Synthetic phone proof container',
        isContainer: true,
    });
    const tagIds: string[] = [];
    for (const tagName of tagNames) tagIds.push(await invoke<string>('tags.createTag', { name: tagName }));
    const item = await invoke<string>('items.createItem', {
        name,
        description,
        isContainer: false,
        containerId: parent,
        tagIds,
        properties: device,
    });
    return { parent, tagIds, item };
}

export async function readItem(
    page: Page,
    info: TestInfo,
    baseURL: string | undefined,
    id: string
): Promise<InventoryItem> {
    target(page, info, baseURL);
    const path = await callMeteorMethod<InventoryItem[]>(page, 'items.getPath', id);
    const item = path.at(-1);
    if (item?._id !== id) throw new Error('Synthetic readback identity mismatch');
    return item;
}

export function stable(
    item: InventoryItem
): Pick<InventoryItem, '_id' | 'name' | 'description' | 'containerId' | 'isContainer' | 'tagIds' | 'properties'> {
    return {
        _id: item._id,
        name: item.name,
        description: item.description,
        containerId: item.containerId,
        isContainer: item.isContainer,
        tagIds: [...item.tagIds].sort(),
        properties: item.properties,
    };
}

export async function scaleDialog(page: Page, factor: number): Promise<void> {
    await page.getByRole('dialog').evaluate((dialog, scale) => {
        const host = window as typeof window & {
            phoneAppFonts?: Map<HTMLElement, { value: string; priority: string }>;
        };
        const originals = host.phoneAppFonts ?? new Map<HTMLElement, { value: string; priority: string }>();
        host.phoneAppFonts = originals;
        for (const [node, old] of originals)
            if (node.isConnected) {
                if (old.value !== '') node.style.setProperty('font-size', old.value, old.priority);
                else node.style.removeProperty('font-size');
            }
        const fonts = Array.from(dialog.querySelectorAll<HTMLElement>('*')).map((node) => ({
            node,
            px: Number.parseFloat(getComputedStyle(node).fontSize),
        }));
        for (const { node, px } of fonts) {
            if (!originals.has(node))
                originals.set(node, {
                    value: node.style.getPropertyValue('font-size'),
                    priority: node.style.getPropertyPriority('font-size'),
                });
            if (scale !== 1 && Number.isFinite(px)) node.style.setProperty('font-size', `${px * scale}px`, 'important');
        }
    }, factor);
    await expect(page.locator('input[name="name"]')).toHaveCSS('font-size', factor === 1 ? '16px' : '20px');
}

/** Standard keyboard automation on a focusable control, not a physical-gesture claim. */
export async function navigateFormBody(
    body: Locator,
    focusControl: Locator,
    position: 'top' | 'middle' | 'end'
): Promise<void> {
    const state = async (): Promise<{ top: number; max: number }> =>
        await body.evaluate((element) => ({
            top: element.scrollTop,
            max: element.scrollHeight - element.clientHeight,
        }));
    await focusControl.focus();
    await expect(focusControl).toBeFocused();
    await focusControl.press(position === 'end' ? 'End' : 'Home');
    if (position === 'middle') {
        await expect.poll(async () => Math.abs((await state()).top)).toBeLessThan(3);
        for (let page = 0; page < 64; page++) {
            const before = await state();
            if (before.top >= before.max * 0.2) break;
            await focusControl.press('PageDown');
            await expect.poll(async () => (await state()).top).toBeGreaterThan(before.top);
        }
        await expect
            .poll(async () => {
                const value = await state();
                return value.top / value.max;
            })
            .toBeGreaterThanOrEqual(0.2);
        expect((await state()).top / (await state()).max).toBeLessThanOrEqual(0.8);
    } else {
        await expect
            .poll(async () => {
                const value = await state();
                return Math.abs(value.top - (position === 'end' ? value.max : 0));
            })
            .toBeLessThan(3);
    }
}

export function needsKeyboardScroll(page: Page, isMobile: boolean): boolean {
    return isMobile && page.context().browser()?.browserType().name() === 'webkit';
}

export async function scrollSaveErrorToEnd(page: Page, error: Locator, isMobile: boolean): Promise<void> {
    if (needsKeyboardScroll(page, isMobile)) {
        await error.focus();
        await expect(error).toBeFocused();
        await error.press('End');
    } else {
        await error.hover();
        await page.mouse.wheel(0, 100000);
    }
    await expect
        .poll(() => error.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop))
        .toBeLessThan(3);
}

export async function actions(page: Page, info: TestInfo, phase: string): Promise<void> {
    const phone = info.project.name !== 'iPad';
    const footer = page.locator('.phone-form-actions');
    if (!phone) await footer.scrollIntoViewIfNeeded();
    const body = page.locator('.phone-form-body');
    const max = await body.evaluate((element) => element.scrollHeight - element.clientHeight);
    if (phone) expect(max).toBeGreaterThan(0);
    for (const fraction of phone ? [0, 0.5, 1] : [1]) {
        if (phone) {
            if (needsKeyboardScroll(page, info.project.use.isMobile === true)) {
                await navigateFormBody(
                    body,
                    page.locator('input[name="isContainer"]'),
                    fraction === 0 ? 'top' : fraction === 1 ? 'end' : 'middle'
                );
            } else {
                // Body padding avoids a nested scrollable textarea at the default center.
                const point = await body.evaluate((element) => ({ x: 4, y: element.clientHeight / 2 }));
                await body.hover({ position: point });
                expect(
                    await body.evaluate((element, position) => {
                        const bounds = element.getBoundingClientRect();
                        return document.elementFromPoint(bounds.x + position.x, bounds.y + position.y) === element;
                    }, point)
                ).toBe(true);
                const current = await body.evaluate((element) => element.scrollTop);
                const destination = max * fraction;
                await page.mouse.wheel(0, fraction === 0 ? -100000 : fraction === 1 ? 100000 : destination - current);
                await expect
                    .poll(async () => Math.abs((await body.evaluate((element) => element.scrollTop)) - destination))
                    .toBeLessThan(3);
            }
        }
        const evidence = await footer.evaluate((element) => {
            const r = element.getBoundingClientRect();
            const body = document.querySelector('.phone-form-body')?.getBoundingClientRect();
            return {
                width: innerWidth,
                height: innerHeight,
                documentWidth: document.documentElement.scrollWidth,
                top: r.top,
                bottom: r.bottom,
                bodyBottom: body?.bottom,
                buttons: Array.from(element.querySelectorAll<HTMLButtonElement>('button')).map((button) => {
                    const b = button.getBoundingClientRect();
                    return {
                        label: button.textContent,
                        height: b.height,
                        top: b.top,
                        bottom: b.bottom,
                        hit: button.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)),
                    };
                }),
            };
        });
        const viewport =
            info.project.name === 'chromium'
                ? { width: 320, height: 568 }
                : info.project.name === 'iPhone'
                  ? { width: 390, height: 480 }
                  : { width: 768, height: 1024 };
        expect({ width: evidence.width, height: evidence.height }).toEqual(viewport);
        expect(evidence.documentWidth).toBeLessThanOrEqual(evidence.width);
        if (phone) {
            expect(evidence.top).toBeGreaterThanOrEqual(0);
            expect(evidence.bottom).toBeLessThanOrEqual(evidence.height + 1);
            expect(evidence.bodyBottom).toBeLessThanOrEqual(evidence.top + 1);
        }
        expect(evidence.buttons).toHaveLength(2);
        for (const button of evidence.buttons) {
            expect(button.height).toBeGreaterThanOrEqual(44);
            expect(button.hit).toBe(true);
        }
        await info.attach(`phone-app-${phase}-${fraction}`, {
            body: JSON.stringify({
                ...evidence,
                scroll: await body.evaluate((element) => ({
                    top: element.scrollTop,
                    max: element.scrollHeight - element.clientHeight,
                })),
                inputRoute: !phone
                    ? 'scroll-into-view'
                    : needsKeyboardScroll(page, info.project.use.isMobile === true)
                      ? 'keyboard-navigation'
                      : 'wheel',
            }),
            contentType: 'application/json',
        });
        await page.screenshot({ path: info.outputPath(`phone-app-${phase}-${fraction}.png`) });
    }
}

/** Use the rendered native label; Grommet's opacity-zero input is not a pointer target. */
export async function setTagSelected(dialog: Locator, name: string, selected: boolean): Promise<void> {
    const checkbox = dialog.getByRole('checkbox', { name, exact: true });
    await expect(checkbox).toHaveCount(1);
    const target = checkbox.locator('xpath=ancestor::label[1]').locator('[data-testid^="tag-touch-target-"]');
    await expect(target).toHaveCount(1);
    await expect(target).toBeVisible();
    if ((await checkbox.isChecked()) !== selected) await target.click();
    if (selected) await expect(checkbox).toBeChecked();
    else await expect(checkbox).not.toBeChecked();
}

export async function fillCreate(page: Page, name: string): Promise<void> {
    const dialog = page.getByRole('dialog');
    await dialog.locator('input[name="name"]').fill(name);
    await dialog.locator('textarea[name="description"]').fill(description);
    await dialog.getByLabel('Manufacturer', { exact: true }).fill(device.make ?? '');
    await dialog.getByLabel('Model', { exact: true }).fill(device.model ?? '');
    await dialog.getByLabel('Serial number', { exact: true }).fill('00001234');
    for (const [index, mac] of (device.macAddresses ?? []).entries()) {
        await dialog.getByRole('button', { name: 'Add MAC address', exact: true }).click();
        await dialog.getByLabel(`Interface ${index + 1}`, { exact: true }).fill(mac.label);
        await dialog.getByLabel(`MAC address ${index + 1}`, { exact: true }).fill(mac.address);
    }
    for (const name of tagNames) await setTagSelected(dialog, name, true);
}

type Apply = (this: unknown, ...args: unknown[]) => unknown;
interface Probe {
    original: Apply;
    wrapped: Apply;
    calls: number;
    forwarded: number;
    resultId?: string;
    held?: (error: unknown, result?: unknown) => void;
    mode: 'observe' | 'hold';
    method: 'items.createItem' | 'items.updateItem';
}
type ProbeHost = typeof window & { Meteor: { apply: Apply }; phoneAppProbe?: Probe };

export async function probe(
    page: Page,
    info: TestInfo,
    baseURL: string | undefined,
    choice: Pick<Probe, 'method' | 'mode'>
): Promise<void> {
    target(page, info, baseURL);
    const { method, mode } = choice;
    await page.evaluate(
        ({ method, mode }) => {
            const host = window as ProbeHost;
            if (typeof host.Meteor?.apply !== 'function' || host.phoneAppProbe !== undefined)
                throw new Error('Synthetic bridge probe unavailable');
            const original = host.Meteor.apply;
            const state: Probe = { original, wrapped: original, calls: 0, forwarded: 0, mode, method };
            state.wrapped = function (this: unknown, ...args: unknown[]): unknown {
                if (args[0] !== state.method) return Reflect.apply(original, this, args);
                if (
                    args.length !== 4 ||
                    !Array.isArray(args[1]) ||
                    typeof args[2] !== 'object' ||
                    typeof args[3] !== 'function'
                )
                    throw new Error('Unexpected actual caller bridge shape');
                state.calls++;
                const callback = args[3] as (error: unknown, result?: unknown) => void;
                if (state.mode === 'hold') {
                    if (state.held !== undefined) throw new Error('Duplicate modeled pending invocation');
                    state.held = callback;
                    return undefined;
                }
                state.forwarded++;
                const forwarded = [...args];
                forwarded[3] = (error: unknown, result: unknown) => {
                    if (error === undefined && typeof result === 'string') state.resultId = result;
                    callback(error, result);
                };
                return Reflect.apply(original, this, forwarded);
            };
            host.phoneAppProbe = state;
            host.Meteor.apply = state.wrapped;
        },
        { method, mode }
    );
}
export async function probeState(
    page: Page
): Promise<{ calls: number; forwarded: number; resultId: string | undefined; held: boolean }> {
    return await page.evaluate(() => {
        const p = (window as ProbeHost).phoneAppProbe;
        if (p === undefined) throw new Error('Missing synthetic probe');
        return { calls: p.calls, forwarded: p.forwarded, resultId: p.resultId, held: p.held !== undefined };
    });
}
export async function rejectHeld(page: Page): Promise<void> {
    await page.evaluate(() => {
        const p = (window as ProbeHost).phoneAppProbe;
        if (p?.held === undefined) throw new Error('No modeled held callback');
        const callback = p.held;
        p.held = undefined;
        callback(
            new Error(
                'MODELED non-forwarded transport rejection. ' +
                    'Fictional readable save error; no server request was forwarded. '.repeat(20)
            )
        );
    });
}
export async function restoreProbe(page: Page): Promise<void> {
    await page.evaluate(() => {
        const host = window as ProbeHost;
        const p = host.phoneAppProbe;
        if (p === undefined) return;
        if (host.Meteor.apply !== p.wrapped) throw new Error('Probe ownership changed');
        if (p.held !== undefined) {
            const callback = p.held;
            p.held = undefined;
            callback(new Error('MODELED test cleanup; invocation never forwarded.'));
        }
        host.Meteor.apply = p.original;
        if (host.Meteor.apply !== p.original) throw new Error('Bridge restoration failed');
        Reflect.deleteProperty(host, 'phoneAppProbe');
    });
}

export async function clickSave(
    page: Page,
    info: TestInfo,
    baseURL: string | undefined,
    label = 'Save Changes'
): Promise<void> {
    target(page, info, baseURL);
    await page.getByRole('dialog').getByRole('button', { name: label, exact: true }).click();
}
export async function openEdit(page: Page, factor: number): Promise<Locator> {
    await page.getByRole('button', { name: /Edit$/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit Item dialog', exact: true });
    await expect(dialog).toBeVisible();
    await scaleDialog(page, factor);
    return dialog;
}
