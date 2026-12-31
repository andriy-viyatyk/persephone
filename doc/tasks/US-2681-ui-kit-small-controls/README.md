# US-2681: Small controls from persephone-ui-kit

Epic: [EPIC-293](../../epics/EPIC-293.md). Status: implemented, not reviewed.

## Goal

Checkbox, radio buttons, switch, slider, segmented control, tag, dot, spinner, progress bar, input, textarea and label are drawn by the kit. Their old
classes and stylesheets are gone.

## What became of each

| Old | Now |
|-----|-----|
| `SegmentedControlView` | the kit's `SegmentedControl` |
| `TextareaView` | the kit's `Textarea`; keys and blur are listened to on its `root` |
| `CheckboxView`, `RadioGroupView`, `SwitchView` | small views of Persephone around the native input with the kit's class |
| `TagView`, `DotView`, `SpinnerView`, `ProgressBarView` | small views, without the options that nobody used |
| `InputView` | a small view on `pk-input`, with a name, slots and the formatted URL of the address bar |
| `SliderView` | nothing: its one use, the page zoom, makes the native slider with the kit's scale beside it |
| `LabelView` | `createInputField` (`uikit/Input/input-field.ts`): an input with its label, which is linked now |
| Colour dots for a new browser profile | the kit's `pk-color-dots`, which are radio buttons |

`uikit/shared/name-element.ts` gives a component of the kit `data-type` and `data-name`; `nameSegments` names every segment.

## Behaviour that changed

- **An x on hover empties every input** (`startClearButtons` in `src/renderer/index.ts`). The own clear buttons of the grid search, the link search, the
  image URL and the inputs of a board's toolbar are gone. The address bar and the fields of select and multi-select have none (`clearable: false`).
- Checkbox, radio button and switch are native inputs. They still show a new value only when the owner gives it back.
- The font rule for `input`, `textarea` and `select` is in the layer `base`, so a small input has a small text.
- When switching the editor of a page fails, the segmented control goes back to the editor that is still there.
- Sizes and words are those of the kit: `small`, `large`; tone `danger` instead of `error`; a tag has no variant.

## Changed in the kit for it

- `SegmentedControl`: new items don't move the focus to the first segment.
- Input in a box: the text has the same distance from the edge as without a box, and the box has a natural width in a row that fits its content.

Nothing was added only for Persephone.

## Checked

Type check, lint. The user has looked at it. By mouse and keyboard in a window of the profile `dev`, dark and light: tabs of the hub, editor switch, grid search, CSV options, password
and input dialog, questions and progress in the log, quick settings, page zoom, settings, Open URL, link dialog, toolbar of a board, MCP inspector, Git panel,
URL field of the video page.

Not tried: commit dialog, publishing to a catalog, search in a Mneme root, settings of a board, Tor, site permissions.
