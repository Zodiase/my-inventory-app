/**
 * Literal device-identifier matching alongside successful ranked retrieval.
 * Substring selectors are escaped; MAC representations share one canonical
 * value. This module neither queries storage nor masks search-service failures.
 */
import type { Filter } from 'mongodb';

import type InventoryItem from '/imports/model/InventoryItem';

import { canonicalMac } from './deviceDetails';
import { escapeSearchText } from './searchText';

export const deviceSearchSelector = (query: string): Filter<InventoryItem> => {
    const text = query.trim();
    if (text === '') return { _id: { $in: [] } };
    const mac = canonicalMac(text);
    return {
        $or: [
            ...['make', 'model', 'serialNumber'].map((field) => ({
                [`properties.${field}`]: { $regex: escapeSearchText(text), $options: 'i' },
            })),
            ...(mac === undefined ? [] : [{ 'properties.macAddresses.address': mac }]),
        ],
    };
};
