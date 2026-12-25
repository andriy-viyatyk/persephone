# Editor System Architecture

## Overview

Every editor in Persephone is a top-level `EditorModel` subclass. There is one uniform editor architecture — no separation between "content-views" and "standalone" editors. Text-bearing editors (Monaco, Grid, Markdown, etc.) compose a `TextFileModel` for content I/O and expose a `CONTENT_HOST_TRAIT` so the page can switch editor types by transferring host ownership.

Each editor:
- Subclasses `EditorModel<TState>` (`/src/renderer/editors/base/EditorModel.ts`)
- Has its own state, lifecycle hooks, and reactive `state: TOneState<TState>`
- Renders a specific UI for the file type
- Is loaded asynchronously for code splitting
- Can expose a scripting facade through the current-page `page.editor` node

All editor code lives in `/src/renderer/editors/`. Construction shared by page lifecycle and
navigation code is centralized in [`editor-factory.ts`](../../src/renderer/editors/editor-factory.ts);
the editor registry owns editor-module loading and registration, while the factory composes those
modules into page-ready editor models.

| Question | Page |
|---|---|
| Which editors exist, what files does each open, grid columns, Log View text? | [catalog](editors/catalog.md) |
| What is `EditorModel` / `TextHostEditorModel`, the content host, icons, tab titles, the tab menu? | [models](editors/models.md) |
| How is a view mounted, Monaco hosted, Markdown sanitized, an image exported? | [rendering](editors/rendering.md) |
| How is an editor registered, constructed, scripted or added? | [registration](editors/registration.md) |
| Which editor opens a file or folder, and how does a page switch editors? | [switching](editors/switching.md) |
| How does a board claim a file or folder? | [custom-editor-boards](editors/custom-editor-boards.md) |
| How does a board edit a document that Persephone owns? | [content-host-boards](editors/content-host-boards.md) |
| What does a board page own: frames, secondary views, shared state, AiVision? | [board-editor](editors/board-editor.md) |
| What do Board Info and the Tools & Editors hub do? | [board-info-and-hub](editors/board-info-and-hub.md) |
