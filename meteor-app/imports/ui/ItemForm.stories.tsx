/**
 * Synthetic item-form states for editing, validation and submission behavior.
 * Visual expectations stay in story metadata and the verification contract,
 * outside the product render tree; storage and search use app tests.
 */
import type { Meta, StoryObj } from '@storybook/react';
import { Grommet } from 'grommet';
import React, { useState } from 'react';

import { ItemForm } from '/imports/ui/ItemForm';
import { DesignSystemGlobalStyle, theme } from '/imports/ui/theme';

/**
 * ItemForm is a touch-optimized form for creating and editing inventory items.
 *
 * Built with Grommet components, it provides:
 * - Name field (required, max 500 characters)
 * - Description field (optional, max 5000 characters)
 * - Is Container checkbox
 * - Character counters with color-coded warnings
 * - Touch-optimized inputs (44x44px minimum)
 * - Client-side validation
 * - Loading states during submission
 */
const meta: Meta<typeof ItemForm> = {
    title: 'UI/ItemForm',
    component: ItemForm,
    decorators: [
        (Story) => (
            <Grommet theme={theme} style={{ width: 'min(48rem, calc(100vw - 2rem))', maxWidth: '100%' }}>
                <DesignSystemGlobalStyle />
                <Story />
            </Grommet>
        ),
    ],
    parameters: {
        layout: 'centered',
        visualReview: {
            contract: 'docs/verification/device-details/STORY_EXPECTATIONS.md#legacy-item-form-stories',
            purpose:
                'Existing form states include the optional device group without changing their original validation/submission contract.',
            composition:
                'Required fields first; blank device fields grouped and independently editable; original errors, counters and action states stay visible and reachable; no horizontal overflow.',
            viewports: [
                { width: 390, height: 844 },
                { width: 390, height: 480 },
                { width: 768, height: 1024 },
                { width: 1280, height: 720 },
                { width: 1600, height: 1000 },
            ],
            textScales: [1, 1.25],
            interactions:
                'Scroll to optional fields and actions; preserve original save/cancel behavior. Submitting disables new fields too.',
            exclusions:
                'No persistence or household data in Storybook. See per-story source descriptions and state expectation table.',
        },
    },
    tags: ['autodocs'],
    // Default args for all stories
    args: {
        onSubmit: () => {
            console.log('Form submitted');
        },
        onCancel: () => {
            console.log('Form cancelled');
        },
    },
};

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Default state for creating a new item.
 * All fields are empty and the form is ready for input.
 */
export const CreateMode: Story = {
    args: {
        initialValues: {},
        isSubmitting: false,
    },
};

/**
 * Edit mode with an existing item's data pre-filled.
 * Shows how the form looks when editing an existing inventory item.
 */
export const EditMode: Story = {
    args: {
        initialValues: {
            name: 'Camping Tent',
            description: 'A 4-person camping tent with waterproof coating. Includes stakes and carry bag.',
            isContainer: false,
        },
        isSubmitting: false,
    },
};

/**
 * Edit mode for a container item.
 * Container items can hold other items (e.g., "Kitchen Cabinet", "Storage Box").
 */
export const EditContainer: Story = {
    args: {
        initialValues: {
            name: 'Garage Storage Shelf',
            description: 'Metal shelving unit with 5 tiers. Located in garage against north wall.',
            isContainer: true,
        },
        isSubmitting: false,
    },
};

/**
 * Form while submission is in progress.
 * Submit button is disabled and shows loading state.
 */
export const Submitting: Story = {
    args: {
        initialValues: {
            name: 'Power Drill',
            description: '18V cordless drill with battery and charger.',
            isContainer: false,
        },
        isSubmitting: true,
    },
};

/**
 * Form with validation error from server.
 * Shows external error message (e.g., duplicate name, network error).
 */
export const WithError: Story = {
    args: {
        initialValues: {
            name: 'Hammer',
        },
        isSubmitting: false,
        error: 'An item with this name already exists. Please use a different name.',
    },
};

/**
 * Name field approaching character limit (450/500).
 * Character counter turns orange as warning.
 */
export const NameNearLimit: Story = {
    args: {
        initialValues: {
            name: 'A'.repeat(450), // 450 characters
            description: 'This item has a very long name approaching the 500 character limit.',
            isContainer: false,
        },
        isSubmitting: false,
    },
};

/**
 * Name field at character limit (500/500).
 * Character counter turns red and further input is prevented.
 */
export const NameAtLimit: Story = {
    args: {
        initialValues: {
            name: 'A'.repeat(500), // 500 characters - exactly at limit
            description: 'This item name is at the maximum 500 character limit.',
            isContainer: false,
        },
        isSubmitting: false,
    },
};

/**
 * Description field approaching character limit (4500/5000).
 * Character counter turns orange as warning.
 */
export const DescriptionNearLimit: Story = {
    args: {
        initialValues: {
            name: 'Detailed Item',
            description: 'B'.repeat(4500), // 4500 characters
            isContainer: false,
        },
        isSubmitting: false,
    },
};

/**
 * Description field at character limit (5000/5000).
 * Character counter turns red and further input is prevented.
 */
export const DescriptionAtLimit: Story = {
    args: {
        initialValues: {
            name: 'Maximum Description',
            description: 'C'.repeat(5000), // 5000 characters - exactly at limit
            isContainer: false,
        },
        isSubmitting: false,
    },
};

/**
 * Form with no cancel handler.
 * Cancel button is hidden when onCancel is not provided.
 */
export const NoCancelButton: Story = {
    args: {
        initialValues: {
            name: 'Required Item',
        },
        isSubmitting: false,
        onCancel: undefined,
    },
};

/**
 * Empty form requiring validation.
 * Submit button is disabled until required fields are filled.
 */
export const EmptyInvalid: Story = {
    args: {
        initialValues: {},
        isSubmitting: false,
    },
};

/**
 * Form with very long realistic description.
 * Demonstrates proper text wrapping and scrolling behavior.
 */
export const LongDescription: Story = {
    args: {
        initialValues: {
            name: 'Professional Camera Kit',
            description: `Complete professional photography setup including:

Camera Body:
- Canon EOS R5 mirrorless full-frame camera
- 45MP sensor with 8K video capability
- Dual card slots (CFexpress + SD)
- Weather-sealed magnesium alloy body

Lenses:
- RF 24-70mm f/2.8L IS USM (general purpose)
- RF 70-200mm f/2.8L IS USM (telephoto)
- RF 16mm f/2.8 STM (ultra-wide angle)
- EF 100mm f/2.8L Macro IS USM (with adapter)

Accessories:
- 3x LP-E6NH batteries with charger
- Battery grip
- Camera bag (Peak Design Everyday Backpack 30L)
- Lens cleaning kit
- Multiple lens caps and filters
- Remote shutter release
- Tripod mount plate

Storage:
- 4x 128GB CFexpress cards
- 2x 256GB SD cards
- Pelican 1510 hard case for travel

Purchased: March 2023
Warranty: Extended 3-year coverage
Condition: Excellent, minimal wear
Location: Office closet, top shelf`,
            isContainer: false,
        },
        isSubmitting: false,
    },
};

/**
 * Test-specific story for E2E validation of form submission behavior.
 * Wraps ItemForm with a parent that captures and displays callback data in the DOM.
 *
 * Features:
 * - Exposes onSubmit callback data as JSON in data-testid="submit-data"
 * - Tracks submission count in data-testid="submit-count"
 * - Includes 5-second delay to simulate realistic async operations (database/network)
 * - Call log shows all callback invocations for debugging
 *
 * Used by tests/e2e/storybook/ItemForm.spec.ts
 */
export const TestSubmitBehavior: Story = {
    render: () => {
        const [submitData, setSubmitData] = useState<any>(null);
        const [submitCount, setSubmitCount] = useState(0);
        const [errorMessage] = useState('');
        const [callLog, setCallLog] = useState<string[]>([]);

        return (
            <>
                <ItemForm
                    onSubmit={async (data) => {
                        const timestamp = new Date().toISOString();
                        setCallLog((log) => [...log, `[${timestamp}] onSubmit called`]);
                        setSubmitData(data);
                        setSubmitCount((c) => c + 1);
                        // Simulate realistic async operation (database save, network request)
                        await new Promise((resolve) => setTimeout(resolve, 5000));
                    }}
                    error={errorMessage}
                />
                {/* Make callback data observable in DOM for E2E tests */}
                <pre data-testid="submit-data" style={{ marginTop: '16px' }}>
                    {submitData ? JSON.stringify(submitData, null, 2) : 'No submission yet'}
                </pre>
                <div data-testid="submit-count">{submitCount}</div>
                <div data-testid="call-log" style={{ marginTop: '8px', fontSize: '12px', color: '#666' }}>
                    {callLog.map((entry, i) => (
                        <div key={i}>{entry}</div>
                    ))}
                </div>
            </>
        );
    },
};

/**
 * Test-specific story for E2E validation of form cancellation behavior.
 * Wraps ItemForm with a parent that tracks cancel callback invocations.
 *
 * Features:
 * - Tracks cancel count in data-testid="cancel-count"
 * - Tracks submit count in data-testid="submit-count" (should stay 0)
 *
 * Used by tests/e2e/storybook/ItemForm.spec.ts
 */
export const TestCancelBehavior: Story = {
    render: () => {
        const [cancelCount, setCancelCount] = useState(0);
        const [submitCount, setSubmitCount] = useState(0);

        return (
            <>
                <ItemForm
                    onSubmit={() => {
                        setSubmitCount((c) => c + 1);
                    }}
                    onCancel={() => {
                        setCancelCount((c) => c + 1);
                    }}
                />
                <div data-testid="cancel-count">{cancelCount}</div>
                <div data-testid="submit-count">{submitCount}</div>
            </>
        );
    },
};
