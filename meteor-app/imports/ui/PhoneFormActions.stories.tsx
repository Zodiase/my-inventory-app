/** Synthetic composition only. Expectations are metadata/docs, never rendered instructions. */
import type { Meta, StoryObj } from '@storybook/react';
import { Box, Button, Grommet, Heading } from 'grommet';
import React, { useMemo, useRef, useState } from 'react';
import { Router } from 'wouter';
import { memoryLocation } from 'wouter/memory-location';

import type { PropertyValues } from '/imports/model/PropertyValues';
import type { TagRecord } from '/imports/model/TagRecord';
import { AppShell } from '/imports/ui/AppShell';
import { ItemDialog } from '/imports/ui/ItemDialog';
import { ItemForm } from '/imports/ui/ItemForm';
import { DesignSystemGlobalStyle, theme } from '/imports/ui/theme';

type Scenario =
    | 'create-empty'
    | 'create-many-tags'
    | 'edit-item'
    | 'edit-container-long'
    | 'invalid-mac'
    | 'submitting'
    | 'error-recovery'
    | 'maximum-mac-rows'
    | 'no-cancel';
const commonViews = [
    { width: 320, height: 568 },
    { width: 390, height: 480 },
    { width: 1280, height: 720 },
];
const longViews = [
    { width: 320, height: 568 },
    { width: 360, height: 640 },
    { width: 390, height: 844 },
    { width: 430, height: 932 },
    { width: 390, height: 480 },
    { width: 390, height: 240 },
    { width: 640, height: 720 },
    { width: 641, height: 720 },
    { width: 768, height: 1024 },
    { width: 1280, height: 720 },
    { width: 1600, height: 1000 },
];
const maximumViews = [
    { width: 320, height: 568 },
    { width: 430, height: 932 },
];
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

const NORMAL_DELAY = 150;
const SLOW_DELAY = 1600;
function Prototype({ scenario, slowSubmit = false }: { scenario: Scenario; slowSubmit?: boolean }): React.ReactElement {
    const [open, setOpen] = useState(false);
    const [cancelCount, setCancelCount] = useState(0);
    const [submitCount, setSubmitCount] = useState(0);
    const [lastSubmit, setLastSubmit] = useState<unknown>(null);
    const [error, setError] = useState<string | undefined>();
    const attempts = useRef(0);
    const generation = useRef(0);
    const [pending, setPending] = useState(false);
    const { hook } = useMemo(() => memoryLocation({ path: '/items' }), []);
    const create = scenario.startsWith('create-');
    const empty = scenario === 'create-empty';
    const long = ['create-many-tags', 'edit-container-long', 'maximum-mac-rows'].includes(scenario);
    const tags = useMemo(() => tagsFor(empty ? 0 : long ? 60 : 6), [empty, long]);
    const initialValues = useMemo(() => {
        const properties = propertiesFor(
            empty || scenario === 'create-many-tags' ? 0 : scenario === 'maximum-mac-rows' ? 32 : 2
        );
        if (scenario === 'invalid-mac') {
            const first = properties.macAddresses?.[0];
            if (first === undefined) throw new Error('Synthetic MAC fixture missing');
            first.address = 'invalid-address';
        }
        return {
            name: create ? undefined : 'Prototype router',
            description: long ? 'Synthetic long description. '.repeat(70) : '',
            isContainer: scenario === 'edit-container-long',
            tagIds: tags.slice(0, 2).map((tag) => tag._id),
            properties,
        };
    }, [scenario, create, empty, long, tags]);
    const title = create ? 'Create New Item' : 'Edit Item';
    const close = (): void => {
        generation.current++;
        setPending(false);
        setCancelCount((v) => v + 1);
        setOpen(false);
        setError(undefined);
    };
    return (
        <Grommet theme={theme}>
            <DesignSystemGlobalStyle />
            <Router hook={hook}>
                <Box height="100vh">
                    <AppShell location="/items">
                        <Heading level={2}>Synthetic inventory</Heading>
                        <Button
                            label="Open phone form"
                            onClick={() => {
                                generation.current++;
                                attempts.current = 0;
                                setPending(false);
                                setError(undefined);
                                setOpen(true);
                            }}
                        />
                        <output hidden data-testid="phone-form-result">
                            {JSON.stringify({ submitCount, cancelCount, lastSubmit })}
                        </output>
                        {open && (
                            <ItemDialog title={title} onClose={close} phoneFormActions>
                                <ItemForm
                                    phoneFormActions
                                    initialValues={initialValues}
                                    availableTags={tags}
                                    onCancel={scenario === 'no-cancel' ? undefined : close}
                                    isSubmitting={scenario === 'submitting' || pending}
                                    error={error}
                                    onSubmit={async (values) => {
                                        const startedGeneration = generation.current;
                                        const attempt = ++attempts.current;
                                        setPending(true);
                                        setSubmitCount((v) => v + 1);
                                        await new Promise((resolve) =>
                                            setTimeout(resolve, slowSubmit ? SLOW_DELAY : NORMAL_DELAY)
                                        );
                                        if (generation.current !== startedGeneration) return;
                                        setPending(false);
                                        if (scenario === 'error-recovery' && attempt === 1) {
                                            setError('Synthetic save error. Retry retains this draft.');
                                            return;
                                        }
                                        setLastSubmit(values);
                                        setError(undefined);
                                        setOpen(false);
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

const meta: Meta<typeof Prototype> = {
    title: 'Prototypes/PhoneFormActions',
    component: Prototype,
    tags: [],
    parameters: {
        layout: 'fullscreen',
        visualReview: {
            contract: 'docs/visual-review/phone-form-actions/EXPECTATIONS.md',
            purpose:
                'Synthetic component fixtures for the Create/Edit phone form layout; no full App/backend execution.',
            composition:
                'Named shared header, independent body and reserved actions in one semantic Form; no nested long phone tag scroll or horizontal panning.',
            responsive:
                'Phone up to640; bounded original tablet/desktop treatment from641.390x240 is a measured diagnostic, not full-field-fit acceptance.',
            viewports: commonViews,
            textScales: [1, 1.25],
            interactions:
                'Scroll body/tags, validate and retain draft, save/cancel through local counters, dismiss/reopen and recover focus; disabled busy footer with unchanged header/Escape behavior.',
            exclusions:
                'No full App-container, persistence, real server-error, physical mobile keyboard or native W0 proof.',
        },
    },
};
export default meta;
type Story = StoryObj<typeof Prototype>;
export const CreateEmpty: Story = { args: { scenario: 'create-empty' } };
export const CreateManyTags: Story = { args: { scenario: 'create-many-tags' } };
export const EditItem: Story = { args: { scenario: 'edit-item' } };
export const EditContainerLong: Story = {
    args: { scenario: 'edit-container-long' },
    parameters: { visualReview: { ...(meta.parameters?.visualReview ?? {}), viewports: longViews } },
};
export const InvalidMac: Story = { args: { scenario: 'invalid-mac' } };
export const Submitting: Story = { args: { scenario: 'submitting' } };
export const ErrorRecovery: Story = { args: { scenario: 'error-recovery' } };
export const MaximumMacRows: Story = {
    args: { scenario: 'maximum-mac-rows' },
    parameters: { visualReview: { ...(meta.parameters?.visualReview ?? {}), viewports: maximumViews } },
};
export const NoCancel: Story = { args: { scenario: 'no-cancel' } };

/** Finite longer-latency fixture, same handler; does not alter default150ms. */
export const SlowEditItem: Story = { args: { scenario: 'edit-item', slowSubmit: true } };
