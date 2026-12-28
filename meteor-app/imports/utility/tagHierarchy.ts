/**
 * Query-time expansion of tag selections through authoritative parent links.
 * Shared by UI filters and server retrieval so cached display paths cannot
 * change matching semantics. This never changes assignments or containment.
 */
import type TagRecord from '/imports/model/TagRecord';

export type TagParent = Pick<TagRecord, '_id' | 'parentTagId'>;

export const tagIdsIncludingDescendants = (selectedIds: readonly string[], tags: readonly TagParent[]): string[] => {
    const children = new Map<string, string[]>();
    for (const tag of tags) {
        // Empty parent denotes the root boundary, not a selectable ancestor.
        if (tag.parentTagId === '') continue;
        const siblings = children.get(tag.parentTagId) ?? [];
        siblings.push(tag._id);
        children.set(tag.parentTagId, siblings);
    }
    const ids = new Set(selectedIds);
    const pending = [...ids];
    for (let index = 0; index < pending.length; index += 1) {
        for (const child of children.get(pending[index]) ?? []) {
            if (!ids.has(child)) {
                ids.add(child);
                pending.push(child);
            }
        }
    }
    return [...ids];
};
