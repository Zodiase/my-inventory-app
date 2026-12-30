/** Fixed synthetic A1 Create composition; no App container, persistence or backend. */
import type { Meta, StoryObj } from '@storybook/react';
import { Box, Button, Grommet, Heading } from 'grommet';
import React, { useMemo, useState } from 'react';
import { Router } from 'wouter';
import { memoryLocation } from 'wouter/memory-location';

import { AppShell } from '/imports/ui/AppShell';
import { ItemDialog } from '/imports/ui/ItemDialog';
import { ItemForm } from '/imports/ui/ItemForm';
import { DesignSystemGlobalStyle, theme } from '/imports/ui/theme';
const tagNames = Array.from(
    { length: 6 },
    (_, n) =>
        `Synthetic tag ${
            n + 1
        } — long listening equipment and recording accessories classification for readable phone forms`
);
const tags = tagNames.map((name, i) => ({
    _id: `synthetic-a1-tag-${i}`,
    name,
    parentTagId: '',
    path: [],
    createdAt: new Date('2026-01-01'),
    modifiedAt: new Date('2026-01-01'),
}));
function Fixture() {
    const [open, setOpen] = useState(false);
    const [calls, setCalls] = useState(0);
    const [result, setResult] = useState<unknown>(null);
    const { hook } = useMemo(() => memoryLocation({ path: '/container/synthetic-parent' }), []);
    return (
        <Grommet theme={theme}>
            <DesignSystemGlobalStyle />
            <Router hook={hook}>
                <Box height="100vh">
                    <AppShell location="/container/synthetic-parent">
                        <Heading level={2}>Synthetic phone proof container</Heading>
                        <Button
                            label="Create Item"
                            onClick={() => {
                                setOpen(true);
                            }}
                        />
                        <output data-testid="diagnostic-callback" hidden>
                            {JSON.stringify({ calls, result })}
                        </output>
                        {open && (
                            <ItemDialog
                                phoneFormActions
                                title="Create New Item"
                                onClose={() => {
                                    setOpen(false);
                                }}
                            >
                                <ItemForm
                                    phoneFormActions
                                    availableTags={tags}
                                    onCancel={() => {
                                        setOpen(false);
                                    }}
                                    onSubmit={async (values) => {
                                        setCalls((v) => v + 1);
                                        setResult({ ...values, containerId: 'synthetic-parent' });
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
const meta: Meta<typeof Fixture> = {
    id: 'prototypes-phone-create-actions',
    title: 'Prototypes/Phone Create Actions',
    component: Fixture,
    parameters: { layout: 'fullscreen' },
};
export default meta;
type Story = StoryObj<typeof Fixture>;
export const Create: Story = {};
