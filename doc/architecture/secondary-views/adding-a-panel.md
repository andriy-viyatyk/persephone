# Adding a sidebar panel

Every file that a new panel touches. A panel-only editor to copy is the Clipboard panel; how panels behave is in [mechanism.md](mechanism.md).

| What | Where (Clipboard panel) |
|---|---|
| Editor id of a panel-only editor | `InternalEditorIds` in `editors/base/editor-ids.ts` |
| Model and restore module | `editors/clipboard/ClipboardPanelEditorModel.ts` |
| Panel view | `editors/clipboard/ClipboardSecondaryView.ts` |
| Panel registration and restore registration | `editors/register-editors.ts` |
| Label | key `shell.clipboard` in `src/shared/i18n/en/shell.ts` |
| Functions that open it | `ensureClipboardPanel` / `openClipboardPanel` in `editors/explorer/page-explorer.ts` |
| Agent access | `scripting/ai-vision/page-panels.ts` |

Paths without a root are under `src/renderer/`.

## Step 1: Create the EditorModel subclass (or use an existing mainEditor model)

**For Pattern A** (separate model):
```typescript
class MySecondaryModel extends EditorModel<MyState> {
    // Set secondaryView when ready
    setPage(page: IPageHost | null): void {
        super.setPage(page);
        if (page) {
            this.secondaryView = ["my-panel"];
        }
    }
    
    // Decide survival on navigation
    beforeNavigateAway(newEditor: EditorModel): void {
        if (this.shouldSurvive(newEditor)) return; // keep secondaryView set
        this.secondaryView = undefined; // clear → removed from sidebar
    }
    
    // React to main editor changes
    onMainEditorChanged(newMainEditor: EditorModel | null): void {
        if (!newMainEditor || newMainEditor === this) return;
        // Update highlights, or clear secondaryView to remove self
    }
    
    // React to panel expansion
    onPanelExpanded(panelId: string): void {
        if (panelId === "my-panel") {
            // Scroll to highlighted item, refresh content, etc.
        }
    }
}
```

**For Pattern B** (mainEditor as secondary):
```typescript
class MyMainEditorModel extends EditorModel<MyState> {
    setPage(page: IPageHost | null): void {
        super.setPage(page);
        if (page) {
            this.secondaryView = ["my-panel"]; // declares this attached model’s panels
        }
    }
    
    beforeNavigateAway(newEditor: EditorModel): void {
        if (this.isRelatedTo(newEditor)) return; // survive as secondary
        this.secondaryView = undefined; // don't survive
    }
    
    onMainEditorChanged(newMainEditor: EditorModel | null): void {
        if (!newMainEditor || newMainEditor === this) return; // guard self-notification
        if (!this.isRelatedTo(newMainEditor)) {
            this.secondaryView = undefined; // remove self if unrelated
        }
    }
}
```

## Step 2: Register panel components

In [`register-editors.ts`](../../../src/renderer/editors/register-editors.ts):
```typescript
secondaryViewRegistry.register({
    id: "my-panel",
    labelKey: "shell.myPanel",                 // a MessageKey, shown to the user
    label: englishMessage("shell.myPanel"),    // stays English, for agents
    icon: "paste",                             // optional; without it the editor's icon is used
    loadModelClass: async () => (await import("./my-editor/MySecondaryModel")).MySecondaryModel,
    loadView: () => import("./my-editor/MySecondaryView"),  // the view is the default export
});
```

## Step 3: Create the native panel provider

Create a `VanillaView<SecondaryViewProps>` provider. Make its header with `createSideBarPanelHeader` and the `headerHost` from the props: the `iconElement`, a title text, an optional `badge` element, and one element with the actions ([headers](rendering-and-api.md#rendering-in-secondaryviews)). Keep the panel body and all subscriptions under the view's lifecycle ownership:

```typescript
export default class MySecondaryView extends VanillaView<SecondaryViewProps> {
    private readonly model: MySecondaryModel;
    private readonly header: SideBarPanelHeaderHandle;

    public constructor(props: SecondaryViewProps) {
        super(props, createPanelElement({ name: "my-secondary-view", flex: true }));
        this.model = props.model as MySecondaryModel;
        this.header = createSideBarPanelHeader({
            headerHost: props.headerHost,
            icon: props.iconElement,
            title: "My Panel Title",
        });
    }

    protected onMount(): void {
        this.own(() => this.header.dispose());
        this.root.append(createPanelElement({ name: "my-secondary-content" }));
    }

    protected onUpdate(props: SecondaryViewProps): void {
        this.header.update({ headerHost: props.headerHost, icon: props.iconElement, title: "My Panel Title" });
    }

    protected onDispose(): void {
        this.header.dispose();
    }
}
```

A title-only panel supplies only `headerHost`, `iconElement`, and `title`. Conditional actions are native roots: mount or update the action view only while `expanded !== false`, and pass `actions: undefined` when the panel is collapsed.

`SecondaryViewProps` also carries `expanded` — `true` when this panel is the one currently expanded in the stack, `false` when it is collapsed to its header. Panels stay mounted while collapsed, so actions that only make sense while the body is visible should be omitted when `expanded === false`. This does not gate the show-main zone: keep `onShowMain` supplied while collapsed so the chevron remains available.

To add a standardized "show main view" button at the right edge, pass `onShowMain` (a callback that calls `page.promoteToMain(model)` or an editor-specific equivalent) and optionally `showMainActive` (gives it the accent color when the editor is already main) and `showMainTitle` (tooltip override). The zone is always rendered when `onShowMain` is provided — never hidden, even when already main:

```typescript
this.header.update({
    headerHost: props.headerHost,
    icon: props.iconElement,
    title: "My Panel Title",
    onShowMain: this.showMain,
    showMainActive: this.model.page?.mainEditor === this.model,
    showMainTitle: "Show in main view",
});
```

## Step 4: Create the model and add it

**For Pattern A** — create the model and add it:
```typescript
const myModel = new MySecondaryModel();
page.attach(myModel);
// Or let the model self-register via setPage → this.secondaryView = [...]
```

**For Pattern B** — the mainEditor sets `secondaryView` on itself:
```typescript
// In the mainEditor model (e.g., in setPage or restore)
this.secondaryView = ["my-panel"];
// PageModel includes this attached model in panelEditors
```

## Step 5: Restore it after a restart (panel-only editor)

The panel list is editor state, so it is saved with the page. A panel-only editor (Pattern A) has no file to reopen, so
it needs three things, or it is lost on restart:

- an id in `InternalEditorIds` and `readonly editorId = InternalEditorIds.myPanel` on the model;
- an exported restore module next to the model, as `clipboardRestoreModule`: `restoreFromDescriptor` returns `null`
  for another `editorId`, builds the model with `descriptor.id` and `descriptor.state`, then calls
  `applyRestoreData` and `restore()`;
- in `register-editors.ts`, `editorRegistry.registerRestoreOnly(InternalEditorIds.myPanel, async () => (await
  import("./my-editor/MySecondaryModel")).myPanelRestoreModule)`.

The model's fields that shape the panel: `panelOrder` (position, default 10), `sidebarOptional` (`true`: the panel does
not force the sidebar open), `noLanguage` and `skipSave` for an editor without a document, and an empty
`beforeNavigateAway()` when the panel stays while the main editor changes. `ClipboardPanelEditor.create()` sets the
state with `secondaryView: ["clipboard"]`, so it needs no `setPage` override.

## Step 6: Label and opening

Add the message `shell.myPanel` to `src/shared/i18n/en/shell.ts`; the language packs in `assets/languages/` follow at
completion ([translations](../../standards/task-completion.md#translations-at-completion)). The view shows the text with
`t("shell.myPanel")`.

To open a panel-only editor, copy `ensureClipboardPanel` (reuse the attached model, else `create()` and
`page.attach`) and `openClipboardPanel` (`ensure`, `page.ensureSecondaryViewsModel()`,
`page.expandPanel("clipboard")`). Its close button clears `secondaryView` (`closeClipboard()`), and the page then
detaches and disposes the model.

## Step 7: Agents

A registered panel appears in `page.panels.items` and as `page.panels["my-panel"]` with the generic panel node, so
nothing is required. For a named member add a getter in `page-panels.ts` (as `clipboard`); an alias with a
specialized node is in `scripting/ai-vision/panels/` (`ALIAS_TO_PANEL_ID` in `panel-records.ts`).
