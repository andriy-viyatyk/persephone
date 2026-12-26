---
title: "Persephone User Guide"
audience: user
summary: "A powerful notepad for developers, built with Monaco Editor."
---

# persephone User Guide
A powerful notepad for developers, built with Monaco Editor.

## What is persephone?

persephone is a Windows Notepad replacement designed for developers. It combines the simplicity of Notepad with powerful features from VS Code:

- **Monaco Editor** - The same editor that powers VS Code
- **Syntax Highlighting** - 50+ programming languages
- **JavaScript & TypeScript Execution** - Run scripts to transform content
- **Multiple Editors** - Grid view for JSON/CSV, Markdown preview, the bundled Excalidraw, REST Client, and Terminal boards, Video Player, and more (PDF viewing is available as an opt-in [board](./boards/index.md) install)
- **Tab Management** - Multiple files with drag-and-drop, grouping, and compare

## Quick Start

1. **Open a file**: File → Open or drag a file onto the window
2. **Edit**: Just like any text editor
3. **Save**: Ctrl+S to save

To browse this guide collection inside Persephone, open the Menu Bar and choose **About**, or press `F1`.
You can also press `F1` when focus is outside a Monaco editor; it opens the guide for the active
editor when one is available, or the guide contents otherwise.

## Documentation

- [Getting Started](./getting-started.md) - Installation and first steps
- [Editors](./editors/index.md) - Overview of all editor types
- [Grid Editor](./editors/grid.md) - Spreadsheet-like data editor for JSON/CSV
- [Terminal](./editors/terminal.md) - Bundled local terminal and external terminal option
- [Browser](editors/browser/index.md) - Built-in web browser with profiles, bookmarks, downloads, and scripting/MCP automation
- [Site Extensions](./site-extensions.md) - Trust and manage scripts that add reusable models to browser pages
- [Scripting](scripting/index.md) - JavaScript/TypeScript execution and content transformation
- [Scripting API Reference](./scripting/api/index.md) - Complete API for `page`, `app`, `io`, and other script namespaces
- [MCP Server Setup](mcp-setup/index.md) - Connect AI agents (Claude, ChatGPT, Gemini) to control persephone
- [Boards](./boards/index.md) - Build custom HTML-page apps inside a project folder, backed by local scripts and themed to match the app
- [Agent audio capability](./agents/audio.md) - Capture and playback contract for board pages and services
- [Agent Tools](./agent-tools.md) - Register reusable, parameterized tools (scripts in any language) that AI agents discover and run over MCP — executable memory for recurring integrations
- [Catalog Repositories](./catalog-repositories.md) - Add Git repositories to publish and install boards, toolsets, and site extensions across computers
- [Mneme Knowledge Base](./mneme.md) - Local full-text & semantic search over folders of Markdown — browsable in-app and MCP-accessible (optional, off by default)
- [Tabs & Navigation](tabs-and-navigation/index.md) - Tab management, grouping, sidebar, and session restore
- [Encryption](./encryption.md) - Password-based file encryption
- [Keyboard Shortcuts](./shortcuts.md) - Complete shortcut reference
- [Linux desktop integration](./desktop-integration.md) - Default browser, board launchers, file clipboard and drag, notifications, and tray behavior

## Key Features

### For All Users
- Powerful text editor powered by Monaco, the engine behind VS Code
- Syntax highlighting for 50+ languages
- Find and replace
- Multiple tabs with session restore
- Recent files and folder bookmarks
- Drag-and-drop file opening
- 8 color themes — 4 dark + 4 light (Persephone, Default Dark, Solarized Dark, Monokai, Persephone Light, Light Modern, Solarized Light, Quiet Light), plus custom themes you create

### For Developers
- Run JavaScript or TypeScript to transform content, with Log View for structured output and inline dialogs
- JSON/CSV grid view with sorting, filtering, and full keyboard navigation
- Built-in web browser with profiles, Incognito, Tor mode, DRM video support, and full scripting/MCP automation
- Markdown preview with syntax highlighting and Mermaid diagrams
- File comparison (diff view)
- File encryption
- Full Node.js access in scripts
- AI agent integration — connect external tools like Claude Desktop, Claude Code, or ChatGPT to control persephone via HTTP (MCP)
- **Boards** — build fully custom HTML-page applications inside a project folder; call backend scripts (any language) via `persephone.execute()`, and theme the UI automatically with the `--p-*` CSS-variable contract; AI agents can author and test boards over MCP. You can also discover and install ready-made boards published by the project, with safe updates and rollback
- **Agent Tools registry** — turn a working integration script into a reusable, parameterized tool (any language) that AI agents discover with `tools.search` and run with `tools.execute` over MCP; user-gated by a registration/trust dialog
- **Git integration** — on by default, with Git Tree for repository history and a Git Diff switch for tracked text files. Persephone includes Git; working-copy operations use a suitable system Git when available or the bundled Git, configurable in Settings.
- **Mneme knowledge base** (optional, off by default) — index folders of Markdown for full-text and semantic search; browse and edit documents in-app, and let AI agents read, search, and maintain the knowledge base over MCP

## Getting Help

- Open the in-app guide browser from Menu Bar → **About** or with `F1`
- [GitHub Issues](https://github.com/andriy-viyatyk/persephone/issues) - Report bugs
- [What's New](./whats-new.md) - Latest changes
