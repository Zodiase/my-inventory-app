# Device details visual contract — bd-d41

Design acceptance belongs to the existing design owner, not generated captures or
assertions. Every story is rendered in the full manager shell at390×844,390×480,
768×1024,1280×720,1600×1000 and normal/125% text. Computed font evidence must
include inputs and buttons; record the actual inner preview size too.

For all states: required name first; one optional Device details field group;
Manufacturer, ONE model and text serial; interface labels paired with MAC values;
independent remove actions; one usable vertical scroll owner, no document-width
expansion, clipped text or inaccessible Save/Cancel. Read-only values wrap at
available width and do not enlarge the short title. Empty optional values are
absent in the saved record; no UI placeholder is a stored value. Focus is visible.

## Feature stories

Full-manager IDs use `ui-devicedetails--`:

| Story           | Expected visible state and interaction                                                                                  |
| --------------- | ----------------------------------------------------------------------------------------------------------------------- |
| empty           | Blank optional fields, no MAC rows, Add MAC available.                                                                  |
| populated       | Manufacturer, combined model and serial00001234 remain distinct editable fields.                                        |
| multiple-mac    | Two labeled rows; removing first preserves second and scalar values.                                                    |
| long-values     | Long values remain editable; labels wrap; no horizontal document scrolling.                                             |
| invalid-mac     | Save shows local first-address error and focuses it; second row and all scalar input survive. Correct then save.        |
| loading         | Saving overlay and disabled inputs/actions, including MAC add/remove.                                                   |
| detail-and-edit | Short title Router; populated labeled rows. Edit then cancel leaves detail unchanged; save changes only entered values. |

## Legacy Item Form stories

Full-manager IDs use `ui-itemform--`. New device fields start empty in each
fixture; no data is inferred from existing names/descriptions.

| Story                  | Existing contract preserved with new group                                            |
| ---------------------- | ------------------------------------------------------------------------------------- |
| create-mode            | Empty required name; create action disabled until name supplied.                      |
| edit-mode              | Existing name/description unchanged; Save Changes and Cancel reachable.               |
| edit-container         | Container checkbox stays selected; same optional fields as an item.                   |
| submitting             | Existing Saving overlay/action and all new fields disabled.                           |
| with-error             | External error visible without losing field values.                                   |
| name-near-limit        | Existing near-limit counter/warning; new fields don't alter name.                     |
| name-at-limit          | Existing max-length counter/validation; new fields do not append identifiers.         |
| description-near-limit | Existing description counter/warning and optional fields reachable.                   |
| description-at-limit   | Existing description limit behavior retained.                                         |
| no-cancel-button       | Cancel intentionally absent; save and optional controls remain reachable.             |
| empty-invalid          | Blank required name remains invalid/submit-disabled, optional controls usable.        |
| long-description       | Existing text area/scroll behavior; device group/actions still reachable.             |
| test-submit-behavior   | Synthetic submit callback receives optional metadata only when set; no double submit. |
| test-cancel-behavior   | Existing cancel callback fires without saving changed values.                         |

Each story needs its own viewport-specific design review report. Captures and
geometry are diagnostic inputs; missing/unopened states remain not reviewed.
No household data, backend persistence or index readiness is proved by these
stories; separate actual-app/API tests own those boundaries.

## Existing production modal composition

`ui-itemdialog--in-app-shell` keeps its existing outside-render contract and all
original required viewports (1280×800,820×900,390×844,1600×1000,640×720,641×720,
390×240), plus the device feature's390×480,768×1024 and1280×720. Render each at
normal/125% text. Open the actual themed modal, type an unsaved name, scroll to
and focus Manufacturer, then reach Cancel without horizontal overflow. Cancel
must close the modal and restore the underlying Create action. Header/close,
backdrop, focus/scroll ownership and unchanged background must receive design
review under the original contract. The Interactive story contains no item form
and is unaffected by this field group.
