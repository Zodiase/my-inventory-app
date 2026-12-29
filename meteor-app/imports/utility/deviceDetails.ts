/**
 * Validation and canonical storage for optional device identifiers.
 * Shared by forms and write boundaries; explicit API patches preserve other
 * metadata. Identity bindings and physical containment are separate concerns.
 */
import type { PropertyValues } from '/imports/model/PropertyValues';

export const DEVICE_FIELD_LIMITS = { make: 200, model: 200, serialNumber: 500 } as const;
export const MAX_MAC_ADDRESSES = 32;
export const MAX_MAC_LABEL_LENGTH = 100;
export const DEVICE_SCALARS = ['make', 'model', 'serialNumber'] as const;
export type DeviceScalar = (typeof DEVICE_SCALARS)[number];
export type PropertiesPatch = Omit<PropertyValues, DeviceScalar | 'macAddresses'> & {
    make?: string | null;
    model?: string | null;
    serialNumber?: string | null;
    macAddresses?: PropertyValues['macAddresses'] | null;
};
export class DeviceDetailsError extends Error {
    constructor(readonly field: string, message: string) {
        super(message);
    }
}
export const canonicalMac = (value: string): string | undefined => {
    if (
        !/^(?:[\da-f]{12}|(?:[\da-f]{2}:){5}[\da-f]{2}|(?:[\da-f]{2}-){5}[\da-f]{2}|(?:[\da-f]{4}\.){2}[\da-f]{4})$/iu.test(
            value.trim()
        )
    )
        return undefined;
    return value.trim().replace(/[:.-]/gu, '').toUpperCase().match(/.{2}/gu)?.join(':');
};

/** Canonicalize only the four device fields, leaving unrelated properties intact. */
export const normalizeDeviceProperties = (input: unknown, allowClears = false): PropertyValues | undefined => {
    if (input === undefined) return undefined;
    if (typeof input !== 'object' || input === null || Array.isArray(input))
        throw new DeviceDetailsError('properties', 'Properties must be an object.');
    const properties: Record<string, unknown> = { ...input };
    for (const field of DEVICE_SCALARS) {
        const value = properties[field];
        if (value === undefined || (allowClears && value === null)) {
            Reflect.deleteProperty(properties, field);
            continue;
        }
        const max = DEVICE_FIELD_LIMITS[field];
        if (typeof value !== 'string' || value.length > max)
            throw new DeviceDetailsError(
                field,
                `${
                    field === 'make' ? 'Manufacturer' : field === 'model' ? 'Model' : 'Serial number'
                } must be text of at most ${max} characters.`
            );
        if (value.trim() === '') Reflect.deleteProperty(properties, field);
        else properties[field] = value.trim();
    }
    const macs = properties.macAddresses;
    if (macs === undefined || (allowClears && macs === null)) delete properties.macAddresses;
    else {
        if (!Array.isArray(macs) || macs.length > MAX_MAC_ADDRESSES)
            throw new DeviceDetailsError('macAddresses', 'Use at most 32 labeled MAC addresses.');
        properties.macAddresses = macs.map((entry: unknown, index: number) => {
            if (
                typeof entry !== 'object' ||
                entry === null ||
                Array.isArray(entry) ||
                Object.keys(entry).some((key) => !['label', 'address'].includes(key))
            )
                throw new DeviceDetailsError(
                    `macAddresses.${index}.address`,
                    'Each MAC address needs an interface label and address.'
                );
            const { label, address } = entry as Record<string, unknown>;
            if (typeof label !== 'string' || label.trim() === '' || label.length > MAX_MAC_LABEL_LENGTH)
                throw new DeviceDetailsError(
                    `macAddresses.${index}.label`,
                    'Enter an interface label of at most 100 characters.'
                );
            const normalized = typeof address === 'string' ? canonicalMac(address) : undefined;
            if (normalized === undefined)
                throw new DeviceDetailsError(`macAddresses.${index}.address`, 'Enter a valid 48-bit MAC address.');
            return { label: label.trim(), address: normalized };
        });
        if (macs.length === 0) delete properties.macAddresses;
    }
    return Object.keys(properties).length === 0 ? undefined : properties;
};

export const patchDeviceProperties = (
    before: PropertyValues | undefined,
    patch: PropertiesPatch
): PropertyValues | undefined => {
    const normalized = normalizeDeviceProperties(patch, true);
    const properties = { ...before, ...normalized };
    for (const field of [...DEVICE_SCALARS, 'macAddresses'] as const) {
        if (Object.hasOwn(patch, field) && normalized?.[field] === undefined) Reflect.deleteProperty(properties, field);
    }
    return Object.keys(properties).length === 0 ? undefined : properties;
};
