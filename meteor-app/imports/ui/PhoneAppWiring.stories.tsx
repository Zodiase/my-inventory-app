/** Same caller composition with fixed local callbacks; NOT actual App/Meteor container execution. */
import type { Meta, StoryObj } from '@storybook/react';
import { Box, Button, Grommet, Heading, Text } from 'grommet';
import React, { useMemo, useRef, useState } from 'react';
import { Router } from 'wouter';
import { memoryLocation } from 'wouter/memory-location';

import type { PropertyValues } from '/imports/model/PropertyValues';
import type { TagRecord } from '/imports/model/TagRecord';
import { AppShell } from '/imports/ui/AppShell';
import { ItemDialog } from '/imports/ui/ItemDialog';
import { ItemForm } from '/imports/ui/ItemForm';
import { DesignSystemGlobalStyle, theme } from '/imports/ui/theme';

type Scenario = 'create' | 'edit-item' | 'edit-container' | 'external-error' | 'busy' | 'invalid-mac';
const propertiesFor = (count: number): PropertyValues =>
    count === 0
        ? {}
        : {
              make: 'Harbor',
              model: 'Harbor ZX-04',
              serialNumber: '00001234',
              condition: 'Retain unrelated synthetic note',
              macAddresses: Array.from({ length: count }, (_, i) => ({
                  label: i === 0 ? 'Ethernet' : i === 1 ? 'Wi-Fi' : `Interface ${i + 1}`,
                  address: Array.from({ length: 6 }, (_, part) =>
                      (i + 1)
                          .toString(16)
                          .padStart(12, '0')
                          .slice(part * 2, part * 2 + 2)
                  )
                      .join(':')
                      .toUpperCase(),
              })),
          };
const tagsFor = (count: number): TagRecord[] =>
    Array.from({ length: count }, (_, i) => ({
        _id: `synthetic-tag-${i}`,
        name: `Category ${String(i + 1).padStart(2, '0')} — Cables, adapters and household accessories`,
        parentTagId: '',
        path: [],
        createdAt: new Date('2026-01-01'),
        modifiedAt: new Date('2026-01-01'),
    }));

const NORMAL_DELAY = 80;
const SLOW_DELAY = 1600;
const LONG_ERROR_LENGTH = 1456;
const MODERATE_ERROR = 'Synthetic server rejection. The unsaved device draft is retained for a retry.';
const LONG_ERROR =
    'Synthetic long server rejection. Please retain this unsaved draft and inspect every part of this fictional message. '
        .repeat(20)
        .slice(0, LONG_ERROR_LENGTH);
function Composition({
    scenario,
    slowSubmit = false,
    longError = false,
}: {
    scenario: Scenario;
    slowSubmit?: boolean;
    longError?: boolean;
}): React.ReactElement {
    const [open, setOpen] = useState(false);
    const [error, setError] = useState<string>();
    const [attempts, setAttempts] = useState(0);
    const [lastSubmit, setLastSubmit] = useState<unknown>(null);
    const [pending, setPending] = useState(false);
    const generation = useRef(0);
    const generationAttempts = useRef(0);
    const { hook } = useMemo(() => memoryLocation({ path: '/items' }), []);
    const create = scenario === 'create';
    const tags = useMemo(() => tagsFor(60), []);
    const initialValues = useMemo(() => {
        if (create) return undefined;
        const properties = propertiesFor(2);
        if (scenario === 'invalid-mac' && properties.macAddresses !== undefined)
            properties.macAddresses[0].address = 'invalid-address';
        return {
            name: 'Synthetic router',
            description: scenario === 'edit-container' ? 'Synthetic long description. '.repeat(70) : 'Retained draft',
            isContainer: scenario === 'edit-container',
            containerId: 'synthetic-parent',
            tagIds: tags.slice(0, 2).map((tag) => tag._id),
            properties,
        };
    }, [create, scenario, tags]);
    const title = create ? 'Create New Item' : 'Edit Item';
    const close = (): void => {
        generation.current++;
        setPending(false);
        setError(undefined);
        setOpen(false);
    };
    return (
        <Grommet theme={theme}>
            <DesignSystemGlobalStyle />
            <Router hook={hook}>
                <Box height="100vh">
                    <AppShell location="/items">
                        <Heading level={2}>Synthetic application composition</Heading>
                        <Button
                            label="Open caller form"
                            onClick={() => {
                                generation.current++;
                                generationAttempts.current = 0;
                                setPending(false);
                                setError(undefined);
                                setOpen(true);
                            }}
                        />
                        <output hidden data-testid="caller-result">
                            {JSON.stringify({ attempts, lastSubmit })}
                        </output>
                        {open && (
                            <ItemDialog title={title} onClose={close} phoneFormActions>
                                {!create && error !== undefined && (
                                    <Text
                                        className="phone-form-error"
                                        role="region"
                                        aria-label="Save error"
                                        tabIndex={0}
                                        color="status-critical"
                                    >
                                        {error}
                                    </Text>
                                )}
                                <ItemForm
                                    phoneFormActions
                                    initialValues={initialValues}
                                    availableTags={tags}
                                    onCancel={close}
                                    isSubmitting={scenario === 'busy' || pending}
                                    onSubmit={async (values) => {
                                        const startedGeneration = generation.current;
                                        const attempt = ++generationAttempts.current;
                                        setPending(true);
                                        setError(undefined);
                                        setAttempts((v) => v + 1);
                                        await new Promise((resolve) =>
                                            setTimeout(resolve, slowSubmit ? SLOW_DELAY : NORMAL_DELAY)
                                        );
                                        if (generation.current !== startedGeneration) return;
                                        if (scenario === 'external-error' && attempt === 1) {
                                            setError(longError ? LONG_ERROR : MODERATE_ERROR);
                                        } else {
                                            setLastSubmit(values);
                                            setOpen(false);
                                        }
                                        setPending(false);
                                    }}
                                />
                            </ItemDialog>
                        )}
                    </AppShell>
                </Box>
            </Router>
        </Grommet>
    );
}
const views = [
    { width: 320, height: 568 },
    { width: 390, height: 480 },
    { width: 641, height: 720 },
    { width: 1280, height: 720 },
];
const meta: Meta<typeof Composition> = {
    title: 'Prototypes/PhoneAppWiring',
    component: Composition,
    parameters: {
        layout: 'fullscreen',
        visualReview: {
            contract: 'docs/visual-review/phone-app-wiring/EXPECTATIONS.md',
            purpose:
                'Same application caller composition with fixed synthetic callbacks; not App/route-container execution.',
            composition:
                'Shared AppShell/Dialog/Form; Edit error is sibling Text BEFORE Form, unchanged from actual caller.',
            viewports: views,
            textScales: [1, 1.25],
            interactions:
                'Body scroll, action reachability, save/error/retry, invalid MAC focus, busy dismissal and Cancel/reopen.',
            exclusions:
                'No backend, actual App container, real server-error path, physical keyboard, persistence or native W0.',
        },
    },
};
export default meta;
type Story = StoryObj<typeof Composition>;
export const Create: Story = { args: { scenario: 'create' } };
export const EditItem: Story = { args: { scenario: 'edit-item' } };
export const EditContainer: Story = {
    args: { scenario: 'edit-container' },
    parameters: {
        visualReview: {
            ...meta.parameters?.visualReview,
            viewports: [
                ...views,
                { width: 360, height: 640 },
                { width: 430, height: 932 },
                { width: 768, height: 1024 },
                { width: 1600, height: 1000 },
            ],
        },
    },
};
export const ExternalError: Story = { args: { scenario: 'external-error' } };
export const Busy: Story = { args: { scenario: 'busy' } };
export const InvalidMac: Story = { args: { scenario: 'invalid-mac' } };

/** Finite longer-latency fixture, same handler; no production cancellation semantics. */
export const SlowEditItem: Story = { args: { scenario: 'edit-item', slowSubmit: true } };
export const LongExternalError: Story = { args: { scenario: 'external-error', longError: true } };
