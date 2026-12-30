/** Fixed synthetic Create subject, not an actual App lane or persistence proof. */
import { expect, test, type TestInfo } from '@playwright/test';

import { actions, description, device, fillCreate, scaleDialog, tagNames } from '../helpers/phone-app-proof';

test('A1 Create full dispatcher uses the body gutter around a nested textarea', async ({ page }, info) => {
    expect(info.project.name).toBe('storybook-chromium');
    expect(info.project.use.isMobile).toBe(false);
    expect(page.context().browser()?.browserType().name()).toBe('chromium');
    await page.setViewportSize({ width: 320, height: 568 });
    const index = await page.request.get('/index.json');
    expect(index.ok()).toBe(true);
    const entries = (await index.json()).entries as Record<string, { id: string; importPath: string }>;
    const id = 'prototypes-phone-create-actions--create';
    expect(entries[id].importPath).toContain('PhoneCreateActions.stories.tsx');
    await page.goto(`/iframe.html?id=${id}&viewMode=story`);
    await expect(page.getByRole('heading', { name: 'Synthetic phone proof container', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Create Item', exact: true }).click();
    // Match actual A1 order: do not normalize newly mounted MAC fields after fill.
    await scaleDialog(page, 1.25);
    await fillCreate(page, 'Synthetic created phone chromium');
    await expect(page.locator('input[name="name"]')).toHaveCSS('font-size', '20px');
    const body = page.locator('.phone-form-body');
    const textarea = page.locator('textarea[name="description"]');
    const before = await textarea.evaluate((element) => ({
        top: element.scrollTop,
        max: element.scrollHeight - element.clientHeight,
    }));
    expect(before.max).toBeGreaterThan(0);
    await page.evaluate(() => {
        const host = window as typeof window & { createWheelReceivers?: unknown[] };
        const body = document.querySelector<HTMLElement>('.phone-form-body')!;
        host.createWheelReceivers = [];
        document.addEventListener(
            'wheel',
            (event) => {
                if (host.createWheelReceivers!.length < 8)
                    host.createWheelReceivers!.push({
                        targetIsBody: event.target === body,
                        targetTag: event.target instanceof Element ? event.target.tagName : null,
                        deltaY: event.deltaY,
                        bodyTop: body.scrollTop,
                        bodyMax: body.scrollHeight - body.clientHeight,
                    });
            },
            { capture: true, passive: true }
        );
    });
    // This is explicit UI-subject data. The framework project/engine is unchanged.
    const subject: TestInfo = {
        ...info,
        project: { ...info.project, name: 'chromium' },
        attach: info.attach.bind(info),
        outputPath: info.outputPath.bind(info),
    };
    expect(subject.project.use).toBe(info.project.use);
    await info.attach('runner-and-ui-subject', {
        body: JSON.stringify({
            actualRunnerProject: { name: info.project.name, use: info.project.use },
            uiSubjectProject: { name: subject.project.name, use: subject.project.use },
            actualBrowser: page.context().browser()?.browserType().name(),
            syntheticIframeOnly: true,
            actualAppWorkerOrBackendProof: false,
        }),
        contentType: 'application/json',
    });
    await actions(page, subject, 'create-filled');
    const receivers = await page.evaluate(
        () =>
            (window as typeof window & { createWheelReceivers?: Array<{ targetIsBody: boolean; deltaY: number }> })
                .createWheelReceivers!
    );
    expect(receivers).toHaveLength(3);
    expect(receivers.every((event) => event.targetIsBody)).toBe(true);
    expect(receivers[0].deltaY).toBe(-100000);
    expect(receivers[2].deltaY).toBe(100000);
    const after = await textarea.evaluate((element) => ({
        top: element.scrollTop,
        max: element.scrollHeight - element.clientHeight,
    }));
    await info.attach('body-wheel-receiver', {
        body: JSON.stringify({ before, after, receivers, passiveEventDeliveryNotCompositorOrdering: true }),
        contentType: 'application/json',
    });
    await expect(page.locator('input[name="name"]')).toHaveValue('Synthetic created phone chromium');
    await expect(textarea).toHaveValue(description);
    await expect(page.getByLabel('Manufacturer', { exact: true })).toHaveValue(device.make!);
    await expect(page.getByLabel('Model', { exact: true })).toHaveValue(device.model!);
    await expect(page.getByLabel('Serial number', { exact: true })).toHaveValue('00001234');
    for (const [index, mac] of device.macAddresses!.entries()) {
        await expect(page.getByLabel(`Interface ${index + 1}`, { exact: true })).toHaveValue(mac.label);
        await expect(page.getByLabel(`MAC address ${index + 1}`, { exact: true })).toHaveValue(mac.address);
    }
    for (const name of tagNames) await expect(page.getByRole('checkbox', { name, exact: true })).toBeChecked();
    await expect(page.getByText('6 of 6 tags selected', { exact: true })).toBeVisible();
    expect(JSON.parse((await page.getByTestId('diagnostic-callback').textContent())!).calls).toBe(0);
    await expect(body).toBeVisible();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.getByRole('button', { name: 'Create Item', exact: true }).click();
    await expect(page.locator('input[name="name"]')).toHaveValue('');
    await expect(page.getByRole('checkbox', { name: tagNames[0], exact: true })).not.toBeChecked();
    await page.getByRole('button', { name: 'Close Create New Item dialog', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
});
