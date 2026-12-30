import { expect, test } from '@playwright/test';

import { resetDatabase, waitForMeteorReady } from '../helpers/database';
import {
    actions,
    clickSave,
    description,
    device,
    fillCreate,
    openEdit,
    probe,
    probeState,
    readItem,
    rejectHeld,
    restoreProbe,
    scaleDialog,
    scrollSaveErrorToEnd,
    seed,
    setTagSelected,
    stable,
    tagNames,
    target,
} from '../helpers/phone-app-proof';

test.beforeEach(async ({ page, baseURL }, info) => {
    // Configuration checks run before navigation, reset, seeding or a helper mutation.
    target(page, info, baseURL, true);
    await page.setViewportSize(
        info.project.name === 'chromium'
            ? { width: 320, height: 568 }
            : info.project.name === 'iPhone'
              ? { width: 390, height: 480 }
              : { width: 768, height: 1024 }
    );
    await page.goto('/items');
    await waitForMeteorReady(page);
    target(page, info, baseURL);
    await resetDatabase(page);
});

test('A1 actual Create from container persists long form, tags and device fields', async ({ page, baseURL }, info) => {
    const fixture = await seed(page, info, baseURL, 'Synthetic unrelated preserved item');
    const unrelated = stable(await readItem(page, info, baseURL, fixture.item));
    const name = `Synthetic created phone ${info.project.name}`;
    await page.goto(`/container/${fixture.parent}`);
    await waitForMeteorReady(page);
    await expect(page.getByRole('heading', { name: 'Synthetic phone proof container', exact: true })).toBeVisible();
    await page.getByRole('button', { name: /Create Item$/ }).click();
    await scaleDialog(page, info.project.name === 'iPad' ? 1 : 1.25);
    await fillCreate(page, name);
    await actions(page, info, 'create-filled');
    await probe(page, info, baseURL, { method: 'items.createItem', mode: 'observe' });
    let id: string | undefined = undefined;
    try {
        await clickSave(page, info, baseURL, 'Create Item');
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect.poll(async () => (await probeState(page)).resultId).toBeTruthy();
        const state = await probeState(page);
        expect(state.calls).toBe(1);
        expect(state.forwarded).toBe(1);
        id = state.resultId;
    } finally {
        await restoreProbe(page);
    }
    if (id === undefined) throw new Error('Actual create callback did not return an identity');
    const expected = {
        name,
        description,
        containerId: fixture.parent,
        isContainer: false,
        tagIds: [...fixture.tagIds].sort(),
        properties: {
            make: device.make,
            model: device.model,
            serialNumber: device.serialNumber,
            macAddresses: device.macAddresses,
        },
    };
    const after = stable(await readItem(page, info, baseURL, id));
    expect(after).toEqual({ _id: id, ...expected });
    expect(stable(await readItem(page, info, baseURL, fixture.item))).toEqual(unrelated);
    await page.goto(`/items/${id}`);
    await page.reload();
    await waitForMeteorReady(page);
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
    expect(stable(await readItem(page, info, baseURL, id))).toEqual(after);
});

test('A2 actual Edit Cancel/reopen preserves unrelated fields then Save persists one edit', async ({
    page,
    baseURL,
}, info) => {
    const name = 'Synthetic editable phone';
    const fixture = await seed(page, info, baseURL, name);
    const before = stable(await readItem(page, info, baseURL, fixture.item));
    await page.goto(`/items/${fixture.item}`);
    await waitForMeteorReady(page);
    const factor = info.project.name === 'iPad' ? 1 : 1.25;
    let dialog = await openEdit(page, factor);
    await dialog.locator('input[name="name"]').fill('Synthetic discarded draft');
    await dialog.getByLabel('Model', { exact: true }).fill('Discarded model');
    await setTagSelected(dialog, tagNames[0], false);
    await actions(page, info, 'cancel-draft');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(stable(await readItem(page, info, baseURL, fixture.item))).toEqual(before);
    dialog = await openEdit(page, factor);
    await expect(dialog.locator('input[name="name"]')).toHaveValue(name);
    await expect(dialog.getByLabel('Model', { exact: true })).toHaveValue('ZX-04');
    await expect(dialog.getByRole('checkbox', { name: tagNames[0], exact: true })).toBeChecked();
    await expect(dialog.getByLabel('Serial number', { exact: true })).toHaveValue('00001234');
    await dialog.locator('textarea[name="description"]').fill(`${description} Saved once.`);
    await actions(page, info, 'edit-save');
    await clickSave(page, info, baseURL);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const after = stable(await readItem(page, info, baseURL, fixture.item));
    expect(after).toEqual({ ...before, description: `${description} Saved once.` });
    await page.reload();
    await waitForMeteorReady(page);
    expect(stable(await readItem(page, info, baseURL, fixture.item))).toEqual(after);
});

test('A3 client invalid MAC sends no update, retains draft and corrected Save persists', async ({
    page,
    baseURL,
}, info) => {
    const fixture = await seed(page, info, baseURL, 'Synthetic validation phone');
    const before = stable(await readItem(page, info, baseURL, fixture.item));
    await page.goto(`/items/${fixture.item}`);
    await waitForMeteorReady(page);
    const dialog = await openEdit(page, info.project.name === 'iPad' ? 1 : 1.25);
    await dialog.locator('input[name="name"]').fill('Synthetic corrected phone');
    await dialog.getByLabel('MAC address 1', { exact: true }).fill('invalid');
    await probe(page, info, baseURL, { method: 'items.updateItem', mode: 'observe' });
    try {
        await clickSave(page, info, baseURL);
        const error = dialog.getByText('Enter a valid 48-bit MAC address.', { exact: true });
        await expect(error).toBeVisible();
        await expect(dialog.getByLabel('MAC address 1', { exact: true })).toBeFocused();
        await scaleDialog(page, info.project.name === 'iPad' ? 1 : 1.25);
        const field = dialog
            .getByLabel('MAC address 1', { exact: true })
            .locator('xpath=ancestor::*[@data-device-field][1]');
        await field.scrollIntoViewIfNeeded();
        await expect(error).toBeInViewport();
        const fieldBounds = await field.evaluate((element) => {
            const r = element.getBoundingClientRect();
            const body = document.querySelector('.phone-form-body')?.getBoundingClientRect();
            return { top: r.top, bottom: r.bottom, bodyTop: body?.top, bodyBottom: body?.bottom };
        });
        if (info.project.name !== 'iPad') {
            expect(fieldBounds.top).toBeGreaterThanOrEqual((fieldBounds.bodyTop ?? Infinity) - 1);
            expect(fieldBounds.bottom).toBeLessThanOrEqual((fieldBounds.bodyBottom ?? -Infinity) + 1);
        }
        expect((await probeState(page)).calls).toBe(0);
        expect(stable(await readItem(page, info, baseURL, fixture.item))).toEqual(before);
        await expect(dialog.locator('input[name="name"]')).toHaveValue('Synthetic corrected phone');
        await expect(dialog.getByLabel('Serial number', { exact: true })).toHaveValue('00001234');
        await actions(page, info, 'client-invalid');
        await dialog.getByLabel('MAC address 1', { exact: true }).fill('02:00:00:00:01:01');
        await clickSave(page, info, baseURL);
        await expect(page.getByRole('dialog')).toHaveCount(0);
        expect((await probeState(page)).calls).toBe(1);
        expect((await probeState(page)).forwarded).toBe(1);
    } finally {
        await restoreProbe(page);
    }
    expect(stable(await readItem(page, info, baseURL, fixture.item))).toEqual({
        ...before,
        name: 'Synthetic corrected phone',
    });
    await page.reload();
    await waitForMeteorReady(page);
    expect(stable(await readItem(page, info, baseURL, fixture.item))).toEqual({
        ...before,
        name: 'Synthetic corrected phone',
    });
});

test('A4 MODELED non-forwarded apply hold/reject restores bridge before separate real Save', async ({
    page,
    baseURL,
}, info) => {
    const fixture = await seed(page, info, baseURL, 'Synthetic modeled phone');
    const before = stable(await readItem(page, info, baseURL, fixture.item));
    await page.goto(`/items/${fixture.item}`);
    await waitForMeteorReady(page);
    const factor = info.project.name === 'iPad' ? 1 : 1.25;
    let dialog = await openEdit(page, factor);
    await dialog.locator('input[name="name"]').fill('Synthetic dismissed pending draft');
    await probe(page, info, baseURL, { method: 'items.updateItem', mode: 'hold' });
    try {
        await clickSave(page, info, baseURL);
        await expect.poll(async () => (await probeState(page)).held).toBe(true);
        await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
        await expect(dialog.locator('input[name="name"]')).toBeDisabled();
        await expect(dialog.getByRole('button', { name: 'Saving...', exact: true })).toBeDisabled();
        const close = dialog.getByRole('button', { name: 'Close Edit Item dialog', exact: true });
        await expect(close).toBeEnabled();
        await close.click();
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await rejectHeld(page);
        expect((await probeState(page)).forwarded).toBe(0);
    } finally {
        await restoreProbe(page);
    }
    expect(stable(await readItem(page, info, baseURL, fixture.item))).toEqual(before);
    dialog = await openEdit(page, factor);
    await expect(dialog.locator('input[name="name"]')).toHaveValue(before.name);
    await dialog.locator('input[name="name"]').fill('Synthetic recovered phone');
    await probe(page, info, baseURL, { method: 'items.updateItem', mode: 'hold' });
    try {
        await clickSave(page, info, baseURL);
        await expect.poll(async () => (await probeState(page)).held).toBe(true);
        await rejectHeld(page);
        const error = dialog.getByRole('region', { name: 'Save error', exact: true });
        await expect(error).toContainText('MODELED non-forwarded transport rejection.');
        await scaleDialog(page, factor);
        await expect(error).toHaveCSS('font-size', factor === 1 ? '18px' : '22.5px');
        if (info.project.name !== 'iPad') {
            const errorSize = await error.evaluate((element) => ({
                height: element.clientHeight,
                total: element.scrollHeight,
            }));
            expect(errorSize.height).toBeGreaterThanOrEqual(48);
            expect(errorSize.height).toBeLessThanOrEqual(120);
            expect(errorSize.total).toBeGreaterThan(errorSize.height);
            await scrollSaveErrorToEnd(page, error, info.project.use.isMobile === true);
            await expect
                .poll(
                    async () =>
                        await error.evaluate(
                            (element) => element.scrollHeight - element.clientHeight - element.scrollTop
                        )
                )
                .toBeLessThan(3);
        }
        await expect(dialog.locator('input[name="name"]')).toBeEnabled();
        await expect(dialog.locator('input[name="name"]')).toHaveValue('Synthetic recovered phone');
        await expect(dialog.getByRole('button', { name: 'Save Changes', exact: true })).toBeEnabled();
        await actions(page, info, 'modeled-error-recovery');
        expect((await probeState(page)).forwarded).toBe(0);
        expect((await probeState(page)).calls).toBe(1);
        expect(stable(await readItem(page, info, baseURL, fixture.item))).toEqual(before);
    } finally {
        await restoreProbe(page);
    }
    await probe(page, info, baseURL, { method: 'items.updateItem', mode: 'observe' });
    try {
        await clickSave(page, info, baseURL);
        await expect(page.getByRole('dialog')).toHaveCount(0);
        expect((await probeState(page)).calls).toBe(1);
        expect((await probeState(page)).forwarded).toBe(1);
    } finally {
        await restoreProbe(page);
    }
    expect(stable(await readItem(page, info, baseURL, fixture.item))).toEqual({
        ...before,
        name: 'Synthetic recovered phone',
    });
    await page.reload();
    await waitForMeteorReady(page);
    expect(stable(await readItem(page, info, baseURL, fixture.item))).toEqual({
        ...before,
        name: 'Synthetic recovered phone',
    });
});
