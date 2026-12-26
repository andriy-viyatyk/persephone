# Object model

The single typed API (`app.*`) that native views, boards, user scripts and coding agents use. The implementation is
in `src/renderer/api/`. The short version is in [overview.md](overview.md#object-model).

## App service descriptors

The service-valued members of `app` are declared in the descriptor table in
[`api/app-service-registry.ts`](../../src/renderer/api/app-service-registry.ts). Each descriptor contains the public
key, a dynamic `load()` function, and an optional `initialize(value)` hook. The table currently covers `settings`,
`themes`, `languages`, `editors`, `recent`, `fs`, `window`, `shell`, `ui`, `downloads`, `menuFolders`, `proc`,
`boards`, `siteExtensions`, `boardVars`, and `capabilities`. A type-level exhaustiveness check keeps the table
aligned with `IApp`.

`app.initServices()` walks this table in declaration order, stores each loaded value behind the corresponding app
getter, and invokes that descriptor's initializer when present. Loading and initialization failures are recorded per
service and reported after the pass; one failed service does not prevent the remaining descriptors from being
loaded. This generic path is why a service with startup work does not require a special case in `App` (the current
example is `downloads`).

## Type definitions

Type definitions live in `/src/renderer/api/types/*.d.ts` and serve triple duty:
1. TypeScript compilation contracts
2. Monaco IntelliSense for user scripts (auto-copied to `assets/editor-types/`)
3. Documentation via JSDoc comments

## The `ai-vision` description of the tree

The `ai-vision` npm package describes this live object model for path-based callers without creating a second
hierarchy. Renderer wrappers and editor facades expose descriptors next to the objects they describe; the shared
resolver walks those descriptors, including dynamic page/editor children, restricted nodes, assignments, and bounded
result shaping. `AppWrapper.call()` and the Board `persephone.call()` bridge are renderer-rooted: they resolve the
page/app tree only, so `main.*` and `windows` are not available there. How the MCP `call` tool routes the
main-owned roots is in [mcp-server.md](mcp-server.md#the-call-tool); what a board can reach is in
[board-bridge.md](board-bridge.md#bridge-windowpersephone).

An AiVision descriptor may own a `provide(name)` seam for members that are computed from renderer state rather than
stored on the described object. The renderer uses that seam for curated `elements` declarations and `highlight(name,
message?)`: declarations are indexed for discovery, visibility is measured live from the DOM, and highlighting calls
the existing overlay after resolving the declared selector.

Path calls, `$help` and `$describe` are described in [scripting.md](scripting/agent-call.md#aivision-path-calls).
