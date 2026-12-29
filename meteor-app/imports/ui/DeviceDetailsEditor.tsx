/**
 * Optional device fields embedded in the item form, including independently
 * editable interface rows. Values/errors stay with the owning form so a failed
 * save or collapsed group does not discard user input.
 */
import { Box, FormField, TextInput } from 'grommet';
import React from 'react';

import { TouchButton } from '/imports/ui/TouchButton';
import {
    DEVICE_FIELD_LIMITS,
    MAX_MAC_ADDRESSES,
    MAX_MAC_LABEL_LENGTH,
    type DeviceScalar,
} from '/imports/utility/deviceDetails';

export interface DeviceDraft {
    make: string;
    model: string;
    serialNumber: string;
    macAddresses: Array<{ key: number; label: string; address: string }>;
}
export const DeviceDetailsEditor = ({
    value,
    onChange,
    errors,
    disabled,
    nextKey,
}: {
    value: DeviceDraft;
    onChange: (value: DeviceDraft) => void;
    errors: Record<string, string>;
    disabled: boolean;
    nextKey: () => number;
}): React.ReactElement => (
    <Box as="fieldset" margin="none" pad="small" gap="small" style={{ minWidth: 0 }}>
        <legend>Device details (optional)</legend>
        {(
            [
                ['make', 'Manufacturer', 'Harbor'],
                ['model', 'Model', 'Harbor ZX-04'],
                ['serialNumber', 'Serial number', '00001234'],
            ] as Array<[DeviceScalar, string, string]>
        ).map(([field, label, placeholder]) => (
            <FormField data-device-field key={field} label={label} htmlFor={`device-${field}`} error={errors[field]}>
                <TextInput
                    id={`device-${field}`}
                    name={field}
                    value={value[field]}
                    placeholder={placeholder}
                    maxLength={DEVICE_FIELD_LIMITS[field]}
                    disabled={disabled}
                    onChange={(event) => {
                        onChange({ ...value, [field]: event.target.value });
                    }}
                />
            </FormField>
        ))}
        {value.macAddresses.map((row, index) => (
            <Box key={row.key} gap="small" pad="small" border style={{ minWidth: 0 }}>
                <FormField
                    data-device-field
                    label={`Interface ${index + 1}`}
                    htmlFor={`mac-label-${row.key}`}
                    error={errors[`macAddresses.${index}.label`]}
                >
                    <TextInput
                        id={`mac-label-${row.key}`}
                        value={row.label}
                        placeholder="Ethernet or Wi-Fi"
                        maxLength={MAX_MAC_LABEL_LENGTH}
                        disabled={disabled}
                        onChange={(event) => {
                            onChange({
                                ...value,
                                macAddresses: value.macAddresses.map((entry) =>
                                    entry.key === row.key ? { ...entry, label: event.target.value } : entry
                                ),
                            });
                        }}
                    />
                </FormField>
                <FormField
                    data-device-field
                    label={`MAC address ${index + 1}`}
                    htmlFor={`mac-address-${row.key}`}
                    error={errors[`macAddresses.${index}.address`]}
                >
                    <TextInput
                        id={`mac-address-${row.key}`}
                        value={row.address}
                        placeholder="AA:BB:CC:DD:EE:FF"
                        disabled={disabled}
                        autoCapitalize="none"
                        spellCheck={false}
                        onChange={(event) => {
                            onChange({
                                ...value,
                                macAddresses: value.macAddresses.map((entry) =>
                                    entry.key === row.key ? { ...entry, address: event.target.value } : entry
                                ),
                            });
                        }}
                    />
                </FormField>
                <TouchButton
                    type="button"
                    variant="secondary"
                    disabled={disabled}
                    aria-label={`Remove MAC address ${index + 1}`}
                    onClick={() => {
                        onChange({
                            ...value,
                            macAddresses: value.macAddresses.filter((entry) => entry.key !== row.key),
                        });
                    }}
                >
                    Remove address
                </TouchButton>
            </Box>
        ))}
        <TouchButton
            type="button"
            variant="secondary"
            disabled={disabled || value.macAddresses.length >= MAX_MAC_ADDRESSES}
            onClick={() => {
                onChange({
                    ...value,
                    macAddresses: [...value.macAddresses, { key: nextKey(), label: '', address: '' }],
                });
            }}
        >
            Add MAC address
        </TouchButton>
    </Box>
);
