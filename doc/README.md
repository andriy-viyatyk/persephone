# Documentation Index

This folder contains developer documentation for Persephone.

## Structure

| Folder | Purpose |
|--------|---------|
| [/architecture](./architecture/) | Technical architecture reference; `browser/`, `scripting/`, `editors/`, `pages/`, `secondary-views/` and `key-files/` hold the pages of the router page with the same name |
| [/standards](./standards/) | Coding standards and guidelines |
| [/tasks](./tasks/) | Active work and task tracking |
| [/epics](./epics/) | Larger efforts made of several tasks |
| [/reviews](./reviews/) | Code reviews and roadmaps |

## For Users

User-facing guides are in [/assets/guides](../assets/guides/) - guides for end users, shipped inside the app (separate from developer docs).

The in-app copy in `/assets/guides/` is canonical: users read these guides in the About page or with `F1`.

## Quick Links

- [Architecture Overview](./architecture/overview.md), [Folder structure](./architecture/folder-structure.md),
  [Key files](./architecture/key-files.md)
- Core pages: [Pages and tabs](./architecture/pages-architecture.md), [Editors](./architecture/editors.md),
  [Content pipeline](./architecture/content-pipeline.md), [Text documents](./architecture/text-documents.md),
  [Scripting](./architecture/scripting.md),
  [State management](./architecture/state-management.md), [Browser editor](./architecture/browser-editor.md),
  [Secondary views](./architecture/secondary-views.md), [Context menu](./architecture/context-menu.md),
  [Drag-and-drop traits](./architecture/trait-system.md), [UI element contract](./architecture/ui-element-contract.md)
- Subsystem pages: [Boards](./architecture/boards.md), [Board bridge](./architecture/board-bridge.md),
  [Board services](./architecture/board-services.md), [Board catalogs](./architecture/board-catalogs.md),
  [Capabilities](./architecture/capabilities.md),
  [Platform capabilities](./architecture/platform-capabilities.md), [Board content delivery](./architecture/board-content-delivery.md),
  [Object model](./architecture/object-model.md),
  [Platform](./architecture/platform.md), [Data files](./architecture/data-files.md),
  [Main-process security](./architecture/main-process-security.md), [MCP server](./architecture/mcp-server.md),
  [UI test runner](./architecture/ui-test-runner.md), [Theming](./architecture/theming.md),
  [Mneme](./architecture/mneme.md), [Clipboard history](./architecture/clipboard-history.md),
  [Voice Typing](./architecture/voice-typing.md)
- [Active Work Dashboard](./active-work.md)
- Standards: [Coding style](./standards/coding-style.md), [How to add](./standards/how-to-add.md),
  [Editor guide](./standards/editor-guide.md), [Component guide](./standards/component-guide.md),
  [Model-view pattern](./standards/model-view-pattern.md), [Vanilla views](./standards/vanilla-views.md),
  [UIKit vs components](./standards/uikit-vs-components-split.md),
  [ai-vision descriptors](./standards/ai-vision-descriptors.md), [Guide structure](./standards/guide-structure.md),
  [Localization](./standards/localization.md), [Integration tests](./standards/integration-tests.md),
  [Task completion](./standards/task-completion.md), [Release process](./standards/release-process.md)
- [Shared agent guidelines](./agents-common.md), [Linux development](./linux-development.md)

## Future Work

Future ideas and architectural improvements are tracked in [backlog.md](./tasks/backlog.md).
