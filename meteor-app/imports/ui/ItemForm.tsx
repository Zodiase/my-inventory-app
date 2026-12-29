/**
 * Stateful create/edit form for inventory items and containers. Optional device
 * metadata is edited independently while preserving unrelated supplied properties.
 * Persistence and optimistic preconditions belong to the data-backed owner.
 */
import { Box, CheckBox, Form, FormField, Text, TextArea, TextInput } from 'grommet';
import type { FormExtendedEvent } from 'grommet';
import React, { Children, useState, useRef, useLayoutEffect, type ReactElement, type ReactNode } from 'react';

import type { InventoryItem } from '/imports/model/InventoryItem';
import { MAX_ITEM_DESCRIPTION_LENGTH, MAX_ITEM_NAME_LENGTH } from '/imports/model/ItemConstants';
import type { PropertyValues } from '/imports/model/PropertyValues';
import type { TagRecord } from '/imports/model/TagRecord';
import { DeviceDetailsEditor, type DeviceDraft } from '/imports/ui/DeviceDetailsEditor';
import { LoadingSpinner } from '/imports/ui/LoadingSpinner';
import { TagSelector } from '/imports/ui/TagSelector';
import { TouchButton } from '/imports/ui/TouchButton';
import { DeviceDetailsError, normalizeDeviceProperties } from '/imports/utility/deviceDetails';
import type RecordInput from '/imports/utility/RecordInput';

/**
 * UI constants for touch-friendly interface
 */
const SCROLL_THRESHOLD_RATIO = 0.9; // When scrolled 90% down, consider near bottom
const SCROLL_PADDING_PX = 50; // Pixels to scroll past element for visibility

// Warning threshold as percentage of max length
const WARNING_THRESHOLD_PERCENT = 0.9;

/**
 * Form for creating or editing inventory items.
 *
 * @remarks
 * Provides fields for:
 * - Name (required, max 500 chars)
 * - Description (optional, max 5000 chars)
 * - Is Container checkbox
 * - Container ID (optional, for placing inside a container)
 * - Tags (array of tag IDs)
 *
 * Built with Grommet for touch-optimized inputs with iOS-style design.
 * All interactive elements meet 44x44px minimum touch target requirements.
 * Includes validation and user-friendly error messages.
 */

export interface ItemFormProps {
    /** Initial values for editing an existing item */
    initialValues?: Partial<RecordInput<InventoryItem>>;

    /** Callback when form is submitted with valid data */
    onSubmit: (values: RecordInput<InventoryItem>) => void | Promise<void>;

    /** Callback when form is cancelled */
    onCancel?: () => void;

    /** Whether the form is currently submitting */
    isSubmitting?: boolean;

    /** External error message to display */
    error?: string;

    /** Tags that can be applied to this item */
    availableTags?: TagRecord[];

    /** Callback when creating a new tag from the form */
    onCreateNewTag?: () => void;

    /** Opt in to reserved phone form actions; default callers keep their original DOM layout. */
    phoneFormActions?: boolean;
}

export const ItemForm = ({
    initialValues = {},
    onSubmit,
    onCancel,
    isSubmitting = false,
    error,
    availableTags,
    onCreateNewTag,
    phoneFormActions = false,
}: ItemFormProps): ReactElement => {
    const [name, setName] = useState(initialValues.name ?? '');
    const [description, setDescription] = useState(initialValues.description ?? '');
    const [isContainer, setIsContainer] = useState(initialValues.isContainer ?? false);
    const [selectedTagIds, setSelectedTagIds] = useState<string[]>(initialValues.tagIds ?? []);
    const [validationError, setValidationError] = useState<string>('');
    const [internalSubmitting, setInternalSubmitting] = useState(false);
    const [device, setDevice] = useState<DeviceDraft>({
        make: initialValues.properties?.make ?? '',
        model: initialValues.properties?.model ?? '',
        serialNumber: initialValues.properties?.serialNumber ?? '',
        macAddresses: (initialValues.properties?.macAddresses ?? []).map((row, key) => ({ ...row, key })),
    });
    const nextMacKey = useRef(device.macAddresses.length);
    const [deviceErrors, setDeviceErrors] = useState<Record<string, string>>({});
    const formRef = useRef<HTMLFormElement>(null);
    const pendingDeviceFocus = useRef<string | null>(null);

    // Wait for the inline error's committed layout. Native focus scrolling can
    // otherwise position an input before its label/error change the field height.
    useLayoutEffect(() => {
        const id = pendingDeviceFocus.current;
        if (id === null) return;
        pendingDeviceFocus.current = null;
        const input = formRef.current?.querySelector<HTMLElement>(`#${id}`);
        if (input === null || input === undefined) return;
        let scrollFrame = 0;
        const focusFrame = requestAnimationFrame(() => {
            input.focus({ preventScroll: true });
            scrollFrame = requestAnimationFrame(() => {
                input.closest('[data-device-field]')?.scrollIntoView({ block: 'center', inline: 'nearest' });
            });
        });
        return () => {
            cancelAnimationFrame(focusFrame);
            cancelAnimationFrame(scrollFrame);
        };
    }, [deviceErrors]);

    /**
     * Double-submission prevention using synchronous ref check.
     *
     * @remarks
     * Uses useRef instead of useState because:
     * - Ref updates are synchronous (can check immediately)
     * - State updates are async (batched by React)
     *
     * This prevents rapid clicks during async operations (database saves, network requests).
     * The ref is set to true when submission starts, checked synchronously on each click,
     * and reset to false when submission completes.
     *
     * Works in conjunction with button disability (internalSubmitting state) for full protection.
     */
    const isSubmittingRef = useRef(false);

    // For UI state (loading spinner, button disabled)
    const isActuallySubmitting = isSubmitting || internalSubmitting;

    const nameLength = name.length;
    const descriptionLength = description.length;

    const handleSubmit = async (event: FormExtendedEvent): Promise<void> => {
        // Prevent double-submission using synchronous ref check FIRST (before preventDefault)
        // This catches rapid clicks that happen while async onSubmit is in progress
        if (isSubmittingRef.current || isSubmitting) {
            event.preventDefault();
            return;
        }

        event.preventDefault();
        isSubmittingRef.current = true;
        setValidationError('');
        setInternalSubmitting(true);

        // Validate name
        if (name.trim() === '') {
            setValidationError('Item name is required.');
            setInternalSubmitting(false);
            isSubmittingRef.current = false;
            return;
        }

        if (name.length > MAX_ITEM_NAME_LENGTH) {
            setValidationError(`Item name must be ${MAX_ITEM_NAME_LENGTH} characters or less.`);
            setInternalSubmitting(false);
            isSubmittingRef.current = false;
            return;
        }

        // Validate description if provided
        if (description.length > MAX_ITEM_DESCRIPTION_LENGTH) {
            setValidationError(`Item description must be ${MAX_ITEM_DESCRIPTION_LENGTH} characters or less.`);
            setInternalSubmitting(false);
            isSubmittingRef.current = false;
            return;
        }

        let properties: PropertyValues | undefined = undefined;
        try {
            properties = normalizeDeviceProperties({
                ...initialValues.properties,
                make: device.make,
                model: device.model,
                serialNumber: device.serialNumber,
                macAddresses: device.macAddresses.map(({ label, address }) => ({ label, address })),
            });
            setDeviceErrors({});
        } catch (error) {
            if (error instanceof DeviceDetailsError) {
                setDeviceErrors({ [error.field]: error.message });
                const match = /^macAddresses\.(\d+)\.(label|address)$/u.exec(error.field);
                const id =
                    match === null
                        ? `device-${error.field}`
                        : `mac-${match[2]}-${device.macAddresses[Number(match[1])]?.key}`;
                pendingDeviceFocus.current = id;
            } else setValidationError('Check the device details.');
            setInternalSubmitting(false);
            isSubmittingRef.current = false;
            return;
        }

        // Build the item data
        const itemData: RecordInput<InventoryItem> = {
            name: name.trim(),
            isContainer,
            tagIds: selectedTagIds,
        };

        // Add optional fields
        if (description.trim() !== '') {
            itemData.description = description.trim();
        }

        if (typeof initialValues.containerId !== 'undefined') {
            itemData.containerId = initialValues.containerId;
        }

        if (properties !== undefined) itemData.properties = properties;
        // Undefined is omitted by Meteor transport; an explicit empty replacement
        // tells the UI write method to unset the last cleared property object.
        else if (initialValues.properties !== undefined) itemData.properties = {};

        try {
            await onSubmit(itemData);
        } catch (err) {
            // Error will be shown via the error prop
            console.error('Form submission error:', err);
        } finally {
            setInternalSubmitting(false);
            isSubmittingRef.current = false;
        }
    };

    const hasValidationError = validationError !== '';
    const hasError = typeof error === 'string' && error !== '';
    const displayError = hasValidationError ? validationError : hasError ? error : '';

    const fields: ReactElement<{ children?: ReactNode }> = (
        <>
            {/* Show loading spinner overlay during submission */}
            {isActuallySubmitting && (
                <Box
                    style={{
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        right: 0,
                        bottom: 0,
                        zIndex: 100,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        background: 'rgba(255, 255, 255, 0.8)',
                    }}
                >
                    <LoadingSpinner size="medium" />
                </Box>
            )}

            {displayError !== '' && (
                <Box
                    background="status-error"
                    pad="small"
                    round="small"
                    border={{ color: 'status-error', size: 'small' }}
                >
                    <Text color="white" size="small">
                        {displayError}
                    </Text>
                </Box>
            )}

            <FormField
                name="name"
                label="Name"
                required
                help={
                    <Text
                        size="small"
                        color={
                            nameLength > MAX_ITEM_NAME_LENGTH
                                ? 'status-error'
                                : nameLength > MAX_ITEM_NAME_LENGTH * SCROLL_THRESHOLD_RATIO
                                ? 'status-warning'
                                : 'dark-6'
                        }
                    >
                        {nameLength} / {MAX_ITEM_NAME_LENGTH} characters
                    </Text>
                }
            >
                <TextInput
                    name="name"
                    value={name}
                    onChange={(event) => {
                        setName(event.target.value);
                    }}
                    placeholder="Enter item name"
                    disabled={isActuallySubmitting}
                    autoFocus
                    maxLength={MAX_ITEM_NAME_LENGTH + SCROLL_PADDING_PX}
                />
            </FormField>

            <FormField
                name="description"
                label="Description"
                help={
                    <Text
                        size="small"
                        color={
                            descriptionLength > MAX_ITEM_DESCRIPTION_LENGTH
                                ? 'status-error'
                                : descriptionLength > MAX_ITEM_DESCRIPTION_LENGTH * WARNING_THRESHOLD_PERCENT
                                ? 'status-warning'
                                : 'dark-6'
                        }
                    >
                        {descriptionLength} / {MAX_ITEM_DESCRIPTION_LENGTH} characters
                    </Text>
                }
            >
                <TextArea
                    name="description"
                    value={description}
                    onChange={(event) => {
                        setDescription(event.target.value);
                    }}
                    placeholder="Enter optional description"
                    disabled={isActuallySubmitting}
                    resize="vertical"
                    rows={5}
                    maxLength={5050}
                />
            </FormField>

            <Box pad={{ vertical: 'small' }}>
                <CheckBox
                    name="isContainer"
                    label="This item is a container (can hold other items)"
                    checked={isContainer}
                    onChange={(event) => {
                        setIsContainer(event.target.checked);
                    }}
                    disabled={isActuallySubmitting}
                />
            </Box>

            <DeviceDetailsEditor
                value={device}
                errors={deviceErrors}
                disabled={isActuallySubmitting}
                onChange={(value) => {
                    setDeviceErrors((previous) => {
                        const next = { ...previous };
                        for (const field of ['make', 'model', 'serialNumber'] as const) {
                            if (device[field] !== value[field]) Reflect.deleteProperty(next, field);
                        }
                        for (const key of Object.keys(previous).filter((key) => key.startsWith('macAddresses'))) {
                            const match = /^macAddresses\.(\d+)\.(label|address)$/u.exec(key);
                            if (match === null) {
                                if (device.macAddresses.length !== value.macAddresses.length)
                                    Reflect.deleteProperty(next, key);
                                continue;
                            }
                            const oldRow = device.macAddresses[Number(match[1])];
                            const newIndex = value.macAddresses.findIndex((row) => row.key === oldRow.key);
                            const field = match[2] as 'label' | 'address';
                            Reflect.deleteProperty(next, key);
                            if (newIndex >= 0 && oldRow[field] === value.macAddresses[newIndex][field])
                                next[`macAddresses.${newIndex}.${field}`] = previous[key];
                        }
                        return next;
                    });
                    setDevice(value);
                }}
                nextKey={() => nextMacKey.current++}
            />

            {availableTags !== undefined && (
                <TagSelector
                    availableTags={availableTags}
                    phoneFormActions={phoneFormActions}
                    selectedTagIds={selectedTagIds}
                    onToggleTag={(tagId, isSelected) => {
                        setSelectedTagIds((currentTagIds) =>
                            isSelected
                                ? [...new Set([...currentTagIds, tagId])]
                                : currentTagIds.filter((currentTagId) => currentTagId !== tagId)
                        );
                    }}
                    onCreateNewTag={onCreateNewTag}
                    disabled={isActuallySubmitting}
                />
            )}
        </>
    );
    // Grommet's gap insertion inspects direct React children; a Fragment hides field boundaries.
    const fieldChildren = Children.toArray(fields.props.children);

    return (
        <Form
            ref={formRef}
            className={phoneFormActions ? 'phone-form' : undefined}
            style={{ width: '100%', maxWidth: '48rem', minWidth: 0, margin: '0 auto' }}
            onSubmit={(event) => {
                void handleSubmit(event);
            }}
            validate="blur"
        >
            <Box
                className={phoneFormActions ? 'phone-form-layout' : undefined}
                gap={phoneFormActions ? undefined : 'medium'}
                pad="medium"
                width="100%"
                style={{ minWidth: 0 }}
            >
                {phoneFormActions ? (
                    <Box className="phone-form-body" pad="medium" width="100%">
                        {fieldChildren}
                    </Box>
                ) : (
                    fieldChildren
                )}

                <Box
                    className={phoneFormActions ? 'phone-form-actions' : undefined}
                    direction="row"
                    wrap
                    gap={phoneFormActions ? undefined : 'medium'}
                    justify="end"
                >
                    {onCancel !== undefined && (
                        <TouchButton
                            type="button"
                            onClick={onCancel}
                            disabled={isActuallySubmitting}
                            variant="secondary"
                        >
                            Cancel
                        </TouchButton>
                    )}
                    <TouchButton type="submit" variant="primary" disabled={isActuallySubmitting || name.trim() === ''}>
                        {isActuallySubmitting
                            ? 'Saving...'
                            : initialValues.name !== undefined
                            ? 'Save Changes'
                            : 'Create Item'}
                    </TouchButton>
                </Box>
            </Box>
        </Form>
    );
};

export default ItemForm;
