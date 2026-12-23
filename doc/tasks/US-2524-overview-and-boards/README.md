# US-2524: A short overview, a boards page, the capability call path

**Epic:** [EPIC-267](../../epics/EPIC-267.md) · **Findings:** NAV-5
([11-navigability.md](../../reviews/code-review-2026-12-21/11-navigability.md)), PLAT-11
([02-board-platform.md](../../reviews/code-review-2026-12-21/02-board-platform.md))

## Goal

A new agent reads `doc/architecture/overview.md` (under 30 KB, correct today) before its first feature. The board
and subsystem detail lives in the page that owns it, and `capabilities.md` says which files one capability call
crosses.

## Background

- `overview.md` is 116,091 bytes. It opens with "Editor categories". The board material ("Board Subsystem" and most
  of "Capabilities") is about 55 KB.
- `capabilities.md` (33 KB) explains rules, not files.
- **PLAT-3 and PLAT-5 were not done.** EPIC-264 lists PLAT-3 to PLAT-11 under "Left out". `audio-backend.ts`,
  `terminal-backend.ts`, `capability-backend-registry.ts`, `ServiceCapabilityClientAdapter` and `board-bridge.ts`
  exist today. EPIC-264 did PLAT-1 and PLAT-2 (`ModuleServiceProcess` scope, `capability-invocation.ts`). The hop
  table describes today's code, forwarding hops included.
- Documentation only. No source file changes.

### Stale statements found in `overview.md` (correct while moving)

| Statement | Code today |
|---|---|
| Services table lacks three members | `api/app-service-registry.ts` also has `themes`, `languages`, `siteExtensions` |
| "The draw editor owns the image/diagram handlers" | Bundled `assets/boards/excalidraw` declares `image.edit` and `diagram.edit`; `rest-client` declares `http.request.open` |
| 18 guide resources | `main/mcp/manifest.ts` lists 21 |
| 8 themes: 6 dark, 2 light | 4 dark, 4 light (`isDark` in `theme/themes/*.ts`) |
| 32 editor IDs, 28 editor facades | Drop the counts; link `editors.md` |
| `board-base.css` ported from `uikit/Toolbar.tsx`, `Button.tsx`, `Input.tsx` | `uikit/Toolbar/`, `Button/`, `Input/` hold `.ts` views and `.css` files |
| Startup phase lists | `api/app-startup.ts` also has board Git catalog, board vars watch, keep-screen-awake, voice typing, browser sessions store |
| "counts as of EPIC-177" under Dependency Rules | Old counts and roadmap phase numbers; see concern 2 |

The list is from a partial check. The implementation checks every sentence that stays in `overview.md`, and every
file and symbol name in moved text.

## Page plan

All new pages are in `doc/architecture/`.

| Page | Content | Expected size |
|---|---|---|
| `overview.md` | Reading order: what the app is, processes, layers, dependency rules, object model, startup, one paragraph and a link per subsystem, design principles, file naming, related pages | 24-28 KB |
| `boards.md` (new) | What a board is, structure, isolation, trust and grants, reload and logs, chrome layer, lifecycle, editor claims, bundled boards, discovery | 16 KB |
| `board-bridge.md` (new, split from `boards.md`, which was 28 KB) | The bridge, lifetimes, page behavior, versions missing from the guide | 12 KB |
| `board-services.md` (new) | Module services, trust sync, channels, cross-board services, request paths and leases, providers, storage, settings, download claims, single instance, browser sessions | about 17 KB |
| `board-catalogs.md` (new) | Published catalog, sources, Git checkout, toolset and extension catalogs, publish and release | about 9 KB |
| `object-model.md` (new) | Interfaces, service descriptors, type definitions, `ai-vision` description of the tree | about 7 KB |
| `platform.md` (new) | Platform identity, backends, application profiles | about 6 KB |
| `data-files.md` (new) | Data file rules, owners, electron-store | about 4 KB |
| `main-process-security.md` (new) | IPC sender guard, fuses, CSP, download marking | about 3 KB |
| `mcp-server.md` (new) | HTTP server, sessions, `call` routing and results, private endpoint, guide resources | about 9 KB |
| `ui-test-runner.md` (new) | Runner processes and host classes | about 2.5 KB |
| `theming.md`, `mneme.md`, `clipboard-history.md`, `voice-typing.md` (new) | The sections of the same names; voice typing with the app's host service channel | 2-6 KB each |

## Heading map of `overview.md`

"Compare" means: read both texts, keep in the target every true fact that is stated nowhere else, then delete.

| Heading (bytes) | New home | Note |
|---|---|---|
| Title (25) | stays | |
| Editor categories (836) | `editors.md`, new section | Also gets the category and board-ref facts of "Discovery & switching". Overview keeps one sentence under Editor System |
| Application Type (370) | stays, opens the page | |
| Process Architecture (1666) | stays | Add the other processes the code starts: utility hosts, the hidden audio window, Rust sidecars |
| Key Characteristics (278) | stays | |
| Platform identity and feature availability (3309) | `platform.md` | Partly repeat of `standards/coding-style.md` "Platform-specific behavior": compare, link it |
| Application profiles (2403) | `platform.md` | Overview keeps 2 sentences under Process Architecture |
| UI test runner (2319) | `ui-test-runner.md` | `integration-tests.md` belongs to US-2526; only link it. The no-UI-test rule is not restated |
| Data files (3748) | `data-files.md` | The rule "do not write a data file with `fs.writeFile`" also stays in overview |
| Main-Process Security Boundaries (2209) | `main-process-security.md` | The rule "every `ipcMain` registration is guarded" also stays in overview |
| Object Model (661) | stays | |
| Key interfaces (1032) | stays, completed | |
| App service descriptors (3627) | `object-model.md` | Descriptor walk is a repeat of `pages-architecture.md` §1 "Layer 1": compare. The `app.capabilities` paragraph goes to `capabilities.md`. Type definitions, `ai-vision` and `provide(name)` go to `object-model.md`, compared with `scripting.md` "AiVision path calls" |
| Bootstrap Sequence (4162) | heading stays, about 1.2 KB; detail to `pages-architecture.md` §1 | Partly repeat of §1: compare. Change the sentence there that says the overview holds "the ordered startup table" |
| Renderer Architecture (1269) | stays | |
| Layer Responsibilities (1928) | stays | |
| Dependency Rules (4831) | stays | Heading and rules 1-14 word for word; "Layer roles" paragraph stays |
| Key Subsystems (19) | stays | One paragraph per subsystem |
| 1. State Management (279) | stays | |
| 2. Editor System (535) | stays | |
| 3. Scripting System (609) | stays | |
| 4. MCP Integration (8934) | `mcp-server.md` | `call` routing is partly a repeat of `scripting.md` "AiVision path calls": compare |
| 5. Content Delivery Pipeline (4504) | `content-pipeline.md` | Providers, 3 layers, drafts, stream-host: repeat of the same page. Link handlers: repeat of `capabilities.md` "Board link handlers". Tree providers, `openTree`, `watch`, `readOnly`, `parseProviderResult`, `TreeTransfer`: compare with "Board provider and scheme registrations", add what is missing |
| 6. Trait System (658) | paragraph only | Repeat of `trait-system.md` (owned by another task, not edited): compare; a fact it lacks stays in the overview paragraph |
| 7. Theming System (1534) | `theming.md` | |
| 8. Mneme (3288) | `mneme.md` | Crate facts: repeat of `mneme/README.md`, compare. Renderer side is stated only here |
| 9. Clipboard History (2722) | `clipboard-history.md` | Panel behavior: repeat of `secondary-views.md` "Clipboard panel", compare |
| 10. Board Subsystem (37166) | three board pages, `voice-typing.md` | Table below |
| Capabilities (19111) | first paragraph: repeat of `capabilities.md` intro | The rest under this heading is board text: table below |
| Design Principles, 1-4 (about 1080) | stays | Check "Consistent Editor Structure" against the editor folders and agree with US-2523's editor guide |
| File Naming Conventions (301) | stays | |
| Related Documentation (678) | stays, extended | Lists every new page |

### Board text, by paragraph

| Paragraph (approx. lines) | New home | Note |
|---|---|---|
| Definition, security model (634-640) | `boards.md` | "Boards never nest" is kept |
| Trust and capability grants (642) | `boards.md` "Trust" | Final wording after US-2509 |
| Module services, environment, supervisor owners, trust sync (644-678) | `board-services.md` | |
| Own and cross-board channels, bridge 1.56 (680-709) | `board-services.md` | Channel limits: partly in `capabilities.md`; link |
| Voice Typing host channel and service (711-749) | `voice-typing.md` | |
| Service host entry, host settings (751-767) | `board-services.md` | Request handlers: partly repeat of `scripting.md` "Board module-service requests": compare |
| Browser-download claims, single instance (769-788) | `board-services.md` | |
| Board browser sessions (790-799) | `board-services.md` | Partly repeat of `scripting.md` "Board browser sessions": compare |
| Bridge: `call`, `.app`, port, port contract, lifetimes, frame channel, `execute` (801-808) | `boards.md` "Bridge" | |
| Integration tier member list (809) | `boards.md`, short | Member list: repeat of guides `agents/boards/integration-tier.md` and `files-and-app-access.md`: compare, keep only host-side facts |
| Page navigation, clipboard writes (810-811) | `boards.md` | |
| Version history bullet (812) | deleted in part | Repeat of guide `agents/boards/bridge-versions.md`. The guide has no entry for 1.14-1.17, 1.53, 1.56: those go to a small table in `boards.md` |
| Busy boards, resumable channels, theme, theme operations, page lifecycle (813-817) | `boards.md` | Resumable channels: repeat of `capabilities.md`, link |
| Request channels and leases, storage, board settings (819-852) | `board-services.md` | |
| Bridge 1.43 and 1.44 notes (854-858) | deleted | Repeat of the bridge-versions guide: compare |
| Reload and failure reporting, structure, chrome parity, lifecycle and open-by-link, editor claims, bundled boards (868-898) | `boards.md` | `app.boards`: partly repeat of `scripting.md`: compare. Editor claims: compare with `editors.md` "Custom-Editor Boards", link |
| Git catalog, toolsets and extensions, install record, add a kind, publish, published catalog, sources (900-914) | `board-catalogs.md` | Published catalog and screenshot: compare with `editors.md` "Editor Catalog" notes |
| Discovery and switching, panels, footer, MCP automation, recommended components (916-927) | `boards.md` | Clipboard panel sentence: to `clipboard-history.md` |

## Links

Search: `git ls-files` for `overview.md`, "architecture overview" and "Dependency Rules" in docs, `src`,
`eslint.config.mjs`, `scripts`, skills, guides, `qa`, `integration-test`, epics and tasks. `eslint.config.mjs`,
`src`, guides, `qa` and `.claude/` have no link or mention.

| Link | What happens |
|---|---|
| `pages-architecture.md:18` → `overview.md#bootstrap-sequence` (the only heading anchor) | Heading stays; the sentence is changed |
| `agents-common.md:276` "Dependency Rules" in `overview.md` | Heading and rules stay. No edit |
| `agents-common.md:10, 156, 278` page links | Still valid. No edit |
| `editors.md:72` "See the architecture overview for the ZIP fallback ... refresh flow" | Retarget to `board-catalogs.md` |
| `content-pipeline.md:545` "Section 5 covers the pipeline" | Reword |
| `key-files.md:12`, `standards/editor-guide.md:8`, `doc/README.md:21` | Still valid. `doc/README.md` also gets the new pages |
| `.agents/skills/review/SKILL.md:19`, `.agents/skills/document/SKILL.md:24` | Still valid. No edit |
| Mentions in `epics/EPIC-030.md`, `epics/EPIC-155.md`, `tasks/completed.md`, `reviews/**` | History. No edit |
| `browser-editor.md`, `scripting.md` → `capabilities.md#well-known-capability-*` | Anchors stay |

## Implementation plan

- [x] 1. Create `boards.md`, `board-services.md`, `board-catalogs.md` from the board table. Check names against
      `src/main/board-host/`, `src/main/module-service*`, `src/main/board-catalog/`, `src/shared/board/`.
- [x] 2. Create the other new pages; add the sections to `editors.md`, `content-pipeline.md`,
      `pages-architecture.md`.
- [x] 3. Rewrite `overview.md`. Verify each kept sentence against the code. Each subsystem paragraph ends in a link.
- [x] 4. `capabilities.md`: add "Platform `open` capabilities" (ids, `pageId`, conversion-failed, who declares them),
      "Where one call goes" (hop table below), "Add a main-owned provider". Nothing from the overview's
      "Capabilities" paragraph is repeated.
- [x] 5. Fix the links of the table above and `doc/README.md`.
- [ ] 6. After US-2509 is implemented: check the trust text of `boards.md` against `board-trust-service.ts`,
      `board-trust-store.ts`, `board-stable-identity.ts` (rename, replaced board at a path, records without identity).
- [x] 7. Checks: every heading of the old page is accounted for; a script confirms that relative links and anchors of
      the touched pages resolve; `overview.md` under 30,000 bytes, each new page under 25 KB; `npm run lint`.
      Line endings kept (`git diff --stat`).

## Dropped from the old pages, and why

| Dropped | Reason |
|---|---|
| Capabilities summary in the overview; `app.capabilities` paragraph wording | Stated in `capabilities.md`; the `open` ids moved there |
| Content pipeline section of the overview, except tree providers, `watch`, `readOnly` | Stated in `content-pipeline.md` (providers, layers, drafts, stream-host) and `capabilities.md` (link handlers) |
| Integration tier member list | Stated in the guides `integration-tier.md` and `files-and-app-access.md`, each member checked. `torrent:` in the accepted schemes is gone from the code |
| Version history bullet, the 1.43 and 1.44 paragraph, `1.56.0` paragraph | In the guide `bridge-versions.md`, or in the version table of `board-bridge.md`. The read-only settings bridge fact is kept in `board-services.md` |
| Editor, facade and theme counts; "Only `ILink` has a registered TraitSet"; "replaces React-DnD" | Wrong or go stale |
| Old import counts and roadmap phases; task ids and "bridge 1.x added" notes | History |
| "Flows were exercised end to end", `eCapabilityOpen*`, `CapabilityBus` removal notes | History |

## `capabilities.md`: content to add

### Where one call goes (board page calls a method that another board's service answers)

Symbols are checked again when the table is written.

| # | File (under `src/`) | Symbol | Does |
|---|---|---|---|
| 1 | `board-shim/capability-api.ts` | `getCapability` | asks for the provider, builds the request |
| 2 | `shared/capability-client.ts` | `createCapabilityProxy` | method proxy |
| 3 | `board-shim/main-port-channel.ts` | `rpc` | request id, port post |
| 4 | `ipc/board-bridge/port-protocol.ts` | `BoardPortMethods.capabilityInvoke` | the contract |
| 5 | `main/board-host/BoardBridgeConnection.ts` | port listener, `capabilities` | the frame's `CapabilityClient` and identity |
| 6 | `main/board-host/rpc/dispatch.ts`, `table.ts`, `capabilities.ts` | `handleBoardMessage`, `capabilityInvoke` | live-frame gate, handler |
| 7 | `main/capability-client.ts` | `CapabilityClient.invoke` | validation, duplicate ids, cancel, bind |
| 8 | `main/capability-router.ts` | `invoke`, `invokeCall` | authorization, JSON check |
| 9 | `main/capability-invocation.ts` | `CapabilityInvocation` | deadline, slot, cycle, watches, re-authorization |
| 10 | `main/capability-registry.ts` | `capabilityRegistry` | registrations and board lookup |
| 11 | `main/capability-backend-registry.ts` | `getBackend` | backend by kind |
| 12 | `main/board-service-backend.ts` | `BoardServiceBackend.call` | wire message |
| 13 | `main/module-service-supervisor.ts` | `callCapability` | service record |
| 14 | `main/module-service/capability-client-adapter.ts` | `ServiceCapabilityClientAdapter.call`, `handleResult` | starts the service, matches the reply |
| 15 | `main/module-service/process.ts` | `ModuleServiceProcess` | post and receive |
| 16 | `module-service-host/index.ts` | parent message switch | routes to the host |
| 17 | `module-service-host/capabilities.ts` | `createCapabilityHost`, `runCall` | runs the handler |

`main/board-bridge.ts` wires 5 and 6 when the port is made. Types: `shared/capability-contract.ts`,
`ipc/capability-bus-channels.ts`, `ipc/module-service-channels.ts`, `main/capability-backend.ts`. Other callers enter
at step 7: a window through `ipc/main/capability-handlers.ts` (`capabilityClientForWindow`), a service through
`capability-client-adapter.ts` (`handleClient`).

**`channel` adds:** `main/channel-delivery.ts`, `main/module-service/channel-broker.ts`, `ipc/renderer/api.ts`
(`onBoardServiceChannel`), `renderer/editors/board/frame/BoardFrameSession.ts` (port forward),
`board-shim/service-api.ts` (`waitForServiceChannel`), `board-shim/service-port-inbox.ts`,
`shared/service-channel.ts`; `main/capability-resume/` when resumable.

**`open` replaces steps 11-17 with:** `ipc/renderer-rpc.ts`, `main/renderer-rpc.ts`, `renderer/api/renderer-rpc.ts`,
`renderer/api/capabilities/open-dispatch-server.ts`, then `builtin-open-handlers.ts` with
`platform-payload-validators.ts`, or `BoardCapabilityDispatcher.ts`, `board-capability-frame-adapter.ts`,
`editors/board/frame/board-frame-composition.ts`, `BoardFrameEndpoint.ts`, and the shim's `capabilities.intent`
handler; `main/board-link-window-router.ts` for link handlers.

### Add a main-owned provider

Checked against `terminal@1` (the smaller one) and `audio@1`. Both are main-owned. `certificate.view` is not: a
board provides it.

1. `shared/capability-constants.ts`: the platform id.
2. `shared/platform-capabilities.ts`: methods table, `PLATFORM_BACKEND_CAPABILITIES` row, `CapabilityBackendKind`.
3. `shared/capability-contract.ts`: reserve the id for boards (or allow it, as for `terminal` in
   `capability-registry.ts` `isBoardDeclarable`).
4. `shared/board/board-service-declarations.ts`: whether a board may name it in `uses`.
5. `main/<name>-service.ts`: authorize (`assertCallerUses` and the own grant check), `call`, channel open
   (`MainChannelTable`, `deliverConsumerPort`, `resumable-open.ts`).
6. `main/<name>-backend.ts`: implements `CapabilityBackend`.
7. `main/capability-backend-registry.ts`: dependency and `registerBackend`.
8. `main/main-services.ts`: service row (start, dispose) and the backend in the "capability routing" row.
9. As needed: `renderer/api/boards/board-permission-copy.ts` (trust dialog text), `board-shim/capability-api.ts`
   (client adapter), a utility host with its build entry in `scripts/dev.mjs`, `scripts/build-prod.mjs` and
   `electron-builder.yml`, and the contract page under `assets/guides/`.

`capability-registry.ts` needs no edit for the registration: it builds rows from `PLATFORM_BACKEND_CAPABILITIES`.

## Concerns / Open questions

1. **Many new pages.** Eleven small pages keep one home per subject. The alternative is to grow large pages
   (`scripting.md` is 127 KB). Recommended: the new pages.
2. **The "not enforced" list under Dependency Rules** (six edges with import counts) follows the fourteen rules.
   Recommended: keep the edges, drop the counts and phase numbers. They go stale and US-2520 moves imports.
3. **Not edited, the owner should pass on:** `key-files.md` / its area pages need rows for the new pages (US-2521);
   `folder-structure.md` likewise; US-2526 may link `ui-test-runner.md`. `.agents/skills/document/SKILL.md` lists
   architecture pages and could name `boards.md` (suggestion only).
4. **US-2509** changes the trust facts. Step 6 runs after it.
5. `capabilities.md` grows to about 40 KB. It is not split: other pages link its anchors and one read holds it.

## Acceptance criteria

- `overview.md` is under 30,000 bytes, starts with what the app is, and has the headings "Dependency Rules" (rules
  word for word) and "Bootstrap Sequence".
- Every heading and board paragraph of the old page is in the home of the tables, or deleted after comparison.
- No new page is over 25 KB.
- `capabilities.md` has the hop table, the `channel` and `open` files, and a section "Add a main-owned provider".
- All relative links and anchors in the touched pages resolve.

## Files changed

| File | Change |
|---|---|
| `doc/architecture/overview.md` | rewritten |
| `doc/architecture/{board-bridge,boards,board-services,board-catalogs,object-model,platform,data-files,main-process-security,mcp-server,ui-test-runner,theming,mneme,clipboard-history,voice-typing}.md` | new |
| `doc/architecture/capabilities.md` | three sections added |
| `doc/architecture/{editors,content-pipeline,pages-architecture}.md` | moved facts, two links |
| `doc/README.md` | page list |

Not changed: `key-files.md`, `folder-structure.md`, `agents-common.md`, `coding-style.md`, `trait-system.md`,
`editor-guide.md`, `integration-tests.md`, `active-work.md`, `EPIC-267.md`, guides, source.
