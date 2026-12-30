import type { FrameLocator } from '@playwright/test';
/** Exact existing declared text-size/settling helpers; no backend. */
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

export { settle, textScale };
