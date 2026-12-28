/**
 * Synthetic device-editing states and a form/detail interaction composition.
 * Observable visual contracts live in Storybook parameters outside the render
 * tree. Persistence, search readiness and household records belong to app tests.
 */
import type { Meta, StoryObj } from '@storybook/react';
import { Box, Grommet } from 'grommet';
import React, { useState } from 'react';

import type InventoryItem from '/imports/model/InventoryItem';
import { ItemDetailViewPresentation } from '/imports/ui/ItemDetailViewPresentation';
import { ItemForm } from '/imports/ui/ItemForm';
import { DesignSystemGlobalStyle, theme } from '/imports/ui/theme';

const viewports = [
    { width: 390, height: 844 },
    { width: 390, height: 480 },
    { width: 768, height: 1024 },
    { width: 1280, height: 720 },
    { width: 1600, height: 1000 },
];
const visualReview = {
    purpose:
        'Optional identifiers remain separate from the short name; every field and interface row is independently editable.',
    composition:
        'Required name precedes optional fields. Device details form one labeled group. MAC interface labels and addresses stay paired; remove affects one row. Save/Cancel remain reachable by one vertical scroll owner. No horizontal document overflow, clipped labels, isolated letters or metadata appended to names.',
    viewports,
    textScales: [1, 1.25],
    responsive:
        'The field column fits phones and short screens without horizontal panning; wider screens retain a bounded readable form. Long values wrap in detail rows while form inputs retain editable text.',
    interactions:
        'Focus each scalar and MAC input; add/edit/remove one of two rows; submit invalid address, retain all other input and show local error; correct it and submit. Cancel returns unchanged detail values. During loading fields/actions are disabled.',
    exclusions:
        'Synthetic fixture only. No persistence, inventory writes, index readiness or physical devices in Storybook.',
};
const macs = [
    { label: 'Ethernet', address: 'AA:BB:CC:DD:EE:FF' },
    { label: 'Wi-Fi', address: '11:22:33:44:55:66' },
];
const properties = { make: 'Harbor', model: 'Harbor ZX-04', serialNumber: '00001234', macAddresses: macs };
const meta: Meta<typeof ItemForm> = {
    title: 'UI/DeviceDetails',
    component: ItemForm,
    parameters: {
        layout: 'fullscreen',
        visualReview,
        docs: {
            description: {
                component:
                    'Optional device identifiers. Review the visualReview parameters for the full viewport/state contract; test success is not design acceptance.',
            },
        },
    },
    decorators: [
        (Story) => (
            <Grommet theme={theme}>
                <DesignSystemGlobalStyle />
                <Box height="100vh" overflow="auto" align="center" style={{ minWidth: 0 }}>
                    <Story />
                </Box>
            </Grommet>
        ),
    ],
    args: { initialValues: { name: 'Router' }, onSubmit: () => {}, onCancel: () => {} },
};
export default meta;
type Story = StoryObj<typeof meta>;
export const Empty: Story = {
    parameters: {
        visualReview: {
            ...visualReview,
            state: 'All optional values absent; no default address row or placeholder is stored on submit.',
        },
    },
};
export const Populated: Story = {
    args: {
        initialValues: {
            name: 'Router',
            properties: { make: 'Harbor', model: 'Harbor ZX-04', serialNumber: '00001234' },
        },
    },
    parameters: {
        visualReview: {
            ...visualReview,
            state: 'Three scalar fields retain values including serial zeros; one model input only.',
        },
    },
};
export const MultipleMac: Story = {
    args: { initialValues: { name: 'Router', isContainer: true, properties } },
    parameters: {
        visualReview: {
            ...visualReview,
            state: 'Two independently labeled address rows; removing Ethernet preserves Wi-Fi and scalar values.',
        },
    },
};
export const LongValues: Story = {
    args: {
        initialValues: {
            name: 'Router',
            properties: {
                make: 'Manufacturer with a long descriptive name',
                model: 'Harbor ZX-04 extended model text '.repeat(5),
                serialNumber: '00001234-'.repeat(30),
                macAddresses: [
                    {
                        label: 'Ethernet interface with a long descriptive label for a network connection',
                        address: macs[0].address,
                    },
                    macs[1],
                ],
            },
        },
    },
    parameters: {
        visualReview: {
            ...visualReview,
            state: 'Long text remains editable without enlarging the page width; labels wrap readably.',
        },
    },
};
export const InvalidMac: Story = {
    args: {
        initialValues: {
            name: 'Router',
            properties: { ...properties, macAddresses: [{ label: 'Ethernet', address: 'invalid-address' }, macs[1]] },
        },
    },
    parameters: {
        visualReview: {
            ...visualReview,
            state: 'Submit to expose first-row inline error; preserve the second row, scalar values and focus recovery.',
        },
    },
};
export const Loading: Story = {
    args: { isSubmitting: true, initialValues: { name: 'Router', properties } },
    parameters: {
        visualReview: {
            ...visualReview,
            state: 'Saving overlay is visible; all field and form actions disabled without layout jumps.',
        },
    },
};

const seed: InventoryItem = {
    _id: 'synthetic-device',
    name: 'Router',
    isContainer: true,
    tagIds: [],
    properties,
    createdAt: new Date('2026-01-01'),
    modifiedAt: new Date('2026-01-01'),
};
const EditingCycle = (): React.ReactElement => {
    const [item, setItem] = useState(seed);
    const [editing, setEditing] = useState(false);
    return editing ? (
        <ItemForm
            initialValues={item}
            onCancel={() => {
                setEditing(false);
            }}
            onSubmit={(values) => {
                setItem({ ...item, ...values, properties: values.properties });
                setEditing(false);
            }}
        />
    ) : (
        <ItemDetailViewPresentation
            item={item}
            onEdit={() => {
                setEditing(true);
            }}
        />
    );
};
export const DetailAndEdit: Story = {
    render: () => <EditingCycle />,
    parameters: {
        visualReview: {
            ...visualReview,
            state: 'Populated read-only rows omit no supplied identifiers; short title stays Router. Edit then cancel preserves values; successful save updates detail values.',
        },
    },
};
