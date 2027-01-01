# Contributing to Persephone

Thank you for your interest in contributing to Persephone! This document provides guidelines for contributing to the project.

## Getting Started

### Prerequisites

- Node.js 18 or higher
- npm 9 or higher
- Git

### Setting Up Development Environment

1. Fork and clone the repository:
   ```bash
   git clone --recurse-submodules https://github.com/andriy-viyatyk/persephone.git
   cd persephone
   ```
   The UI is built from the source of [persephone-ui-kit](https://github.com/andriy-viyatyk/persephone-ui-kit), a submodule in `ui-kit/`. In a
   clone that has an empty `ui-kit/`, run `git submodule update --init`.

2. Install dependencies:
   ```bash
   npm install
   ```

3. Start development mode:
   ```bash
   npm start
   ```

### Development Commands

| Command | Description |
|---------|-------------|
| `npm start` | Run in development mode with hot reload |
| `npm run dist` | Build NSIS installer + ZIP (electron-builder) |
| `npm run dist:publish` | Build and publish to GitHub Releases (draft) |
| `npm run lint` | Run ESLint |

`npm run build-prod` and `npm run dist` replace the development build, so they refuse to run until `npm start` is stopped.

## Project Structure

Persephone is an Electron application with the following structure:

```
/src
  /main              # Electron main process
  /renderer          # Frontend: plain TypeScript, no framework
    /api             # Object Model — app.settings, app.pages, app.fs, app.events, etc.
    /ui              # Application shell — MainPage, tabs, sidebar, dialogs
    /editors         # ALL editors (text, grid, markdown, pdf, browser, etc.)
    /scripting       # Script execution, context, library require, autoload
    /components      # Shared views that need the application
    /controls        # What Persephone adds to persephone-ui-kit
    /view            # What every view is built on
    /core            # State primitives, utilities
    /theme           # Styling and color tokens
  /ipc               # Inter-process communication
/ui-kit              # persephone-ui-kit, a git submodule
```

For detailed architecture documentation, see [/doc/architecture/](doc/architecture/).

## How to Contribute

### Reporting Bugs

1. Check if the issue already exists in [GitHub Issues](https://github.com/andriy-viyatyk/persephone/issues)
2. If not, create a new issue with:
   - Clear title and description
   - Steps to reproduce
   - Expected vs actual behavior
   - Screenshots if applicable
   - Version information

### Suggesting Features

1. Check existing issues and the [backlog](doc/tasks/backlog.md)
2. Create a feature request issue with:
   - Clear use case description
   - Proposed solution (if any)
   - Alternatives considered

### Submitting Code

1. **Pick an issue** - Look for issues labeled `good first issue` or `help wanted`
2. **Create a branch** - Use descriptive names like `feature/json-export` or `fix/tab-close-crash`
3. **Make changes** - Follow the coding standards below
4. **Test** - Ensure the app works correctly
5. **Submit PR** - Reference the issue number

## Coding Standards

### General

- Use TypeScript for all new code
- Write views as `VanillaView` classes with the components of persephone-ui-kit: see [Writing UI in Persephone](src/renderer/controls/CLAUDE.md)
- Style with a CSS file beside the view, in the layer of its folder
- Keep views focused

### Naming Conventions

| Type | Convention | Example |
|------|------------|---------|
| Files | PascalCase for classes | `ButtonView.ts` |
| Files | kebab-case for utilities | `file-utils.ts` |
| Views | PascalCase with `View` at the end | `PageToolbarView` |
| Functions | camelCase | `parseJsonContent` |
| Constants | UPPER_SNAKE_CASE | `MAX_FILE_SIZE` |
| Types/Interfaces | PascalCase with prefix | `TDialogModel`, `ITreeProvider` |

### Code Style

```typescript
// Good: Clear, typed, focused
function calculateSum(values: number[]): number {
  return values.reduce((sum, val) => sum + val, 0);
}
```

### Important Patterns

1. **Dynamic Imports** - Use `import()` for editors to maintain code splitting
2. **Direct Imports** - Prefer direct imports over barrel imports to avoid circular dependencies
3. **State Management** - Use Object Model APIs (`app.settings`, `app.pages`, etc.) and state primitives in `/src/renderer/core/state/`
4. **No Hardcoded Colors** - All colors from `color.ts` or the kit's `--pk-…` variables
5. **No Direct `require("path")`** - Use `file-path` utility; only `file-path.ts` may import `path`
6. **No Direct `require("fs")`** - Use `app.fs`; only `fs.ts` and documented exceptions may import `fs`

For complete coding standards, see [/doc/standards/coding-style.md](doc/standards/coding-style.md).

## Adding New Features

### Adding a New Editor

See [/doc/standards/editor-guide.md](doc/standards/editor-guide.md) for step-by-step instructions.

### Adding a UI Component

See [/doc/standards/component-guide.md](doc/standards/component-guide.md) for guidelines.

## Pull Request Guidelines

1. **One feature/fix per PR** - Keep PRs focused
2. **Descriptive title** - Summarize the change
3. **Link issues** - Reference related issues with `Fixes #123` or `Related to #456`
4. **Description** - Explain what changed and why
5. **Screenshots** - Include for UI changes
6. **No breaking changes** - Unless discussed first

### PR Checklist

- [ ] Code follows project coding standards
- [ ] `npm run lint` passes
- [ ] App runs without errors (`npm start`)
- [ ] Production build works (`npm run dist`)
- [ ] Changes are documented if needed

## Documentation

- **Developer docs** are in `/doc/` - architecture, standards, tasks
- **User-facing guides** are in `/assets/guides/` - guides for end users, shipped inside the app

The guides in `/assets/guides/` are the canonical copy: the app serves them from its own
installed copy, and users read them in the About page or with `F1`. Editing them on GitHub and
editing what ships are the same act.
- Update relevant docs when making changes

## Questions?

- Check the documentation in `/doc/`
- Open an issue for discussion
- Review existing PRs and issues for context

## License

By contributing, you agree that your contributions will be licensed under the same license as the project.
