# Scripting System

persephone includes a JavaScript/TypeScript execution environment that allows users to:
- Transform content programmatically
- Automate repetitive tasks
- Connect to databases and APIs
- Process data with full Node.js access

TypeScript support is provided via [sucrase](https://github.com/alangpierce/sucrase) (~275 KB), which strips type annotations before execution. `ScriptLibrary` loads sucrase dynamically when script preparation first runs; it also supplies the transform used by library module handlers.

All scripting code lives in `/src/renderer/scripting/`.
Type definitions for the script API live in `/src/renderer/api/types/*.d.ts`.

## Security Considerations

Scripts have full Node.js access. This is by design for power users, but means:
- Scripts can access filesystem
- Scripts can make network requests
- Scripts can execute any Node.js code

This is appropriate for a developer tool where the user writes/controls the scripts.

## Pages

| Question | Page |
|---|---|
| What can a script call: `page`, `ui`, `io`, `app.events`, Node.js? | [globals.md](scripting/globals.md) |
| What is on `app`: capabilities, boards, site extensions, processes? | [app.md](scripting/app.md) |
| Board service requests and board browser sessions | [board-requests.md](scripting/board-requests.md) |
| Library imports, script panel, autoload, type definitions | [libraries.md](scripting/libraries.md) |
| How does a script run: engine, context, output, triggers, worker? | [runner.md](scripting/runner.md) |
| What does `page.editor` offer? | [editor-facades.md](scripting/editor-facades.md) |
| Automation, locators, recording, mute, displays | [automation.md](scripting/automation.md) |
| How do the script wrappers work? | [wrappers.md](scripting/wrappers.md) |
| How does an agent's `call` path resolve? Timeouts, events, `.app` trees | [agent-call.md](scripting/agent-call.md) |
| Which special nodes does the `call` tree have? | [agent-nodes.md](scripting/agent-nodes.md) |
