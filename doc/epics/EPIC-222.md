# EPIC-222: Board link handlers

## Status

**Status:** Completed (2026-12-04)
**Created:** 2026-12-03

## Overview

A trusted board can claim a URL scheme (for example `db:`) and bind it to one of its own capabilities that has an
`open` method. When the user clicks a link in that scheme anywhere in Persephone (Markdown, a grid cell, another
board's `openRawLink` or iframe anchor, a browser page after per-site consent, `pages.openUrl`), Persephone opens the
board's page or focuses the page that is already open, and delivers the URL to it as a capability intent. The board
validates the URL and acts on it.

**Origin.** A database-browser board (a plain board: `execute: true`, no service) generates a lineage graph of a
warehouse and opens it in the Force Graph board. Each table node's tooltip carries `[open](db://catalog.schema.table)`.
Clicking it should bring the database-browser board forward and run `SELECT * FROM catalog.schema.table LIMIT 1000`.

| Area | Today | File |
|---|---|---|
| Scheme ownership | One `OwnershipRegistry` for all schemes; `HARD_RESERVED_SCHEMES` (`http`, `https`, `file`, `data`, `blob`, `mneme`, `persephone-*`) refused for boards | `src/renderer/content/scheme-registry.ts` |
| Content-provider schemes | Board claims a scheme, its *service* returns bytes, a new page opens; registered on registry refresh | `src/renderer/api/boards/custom-editor-registry.ts` |
| Link pipeline actions | `ILinkAction` union with a `capability` kind (today hard-coded to `image.edit` and `http.request.open`), executed by `runOpenStep` / `dispatchOpenAction` | `src/renderer/api/types/io.link-data.d.ts`, `src/renderer/content/open-actions/` |
| Capability `open` | Main router picks a provider (supports a `provider` option), dispatches `capabilityOpen` to the **caller's** renderer; the renderer dispatcher reuses an existing page of that board **in that window only** and queues until the frame is ready; the shim holds the intent until `intent.onRequest` registers | `src/main/capability-router.ts`, `src/renderer/api/capabilities/BoardCapabilityDispatcher.ts`, `src/board-shim/capability-api.ts` |
| Board `openRawLink` | Allows file/http/https/mailto, absolute paths, PNG data URLs, and schemes **the calling board** owns; anything else rejects with "The Board does not own this link scheme." and a host toast | `src/renderer/api/boards/board-host-rpc.ts` (`isAllowedBoardLinkTarget`) |
| Browser pages | A link to a board-claimed scheme asks once per partition/origin/scheme (session-scoped) before handing off | `src/renderer/editors/browser/BrowserPageLinkOpener.ts`, `src/renderer/content/page-scheme-handoff.ts` |
| Main-side frame registry | Board frames registered with host `WebContents`, `boardHost`, `pageId` — enough to find a board page in any window | `src/main/board-host/BoardFrameRegistry.ts` |
| Bridge | `BOARD_BRIDGE_VERSION` 1.69.0 | `src/shared/board-bridge-version.ts` |

## Goals

- A board declares `linkHandlers: [{ schemes: ["db"], capability: "<its capability id>" }]`; a link in that scheme
  reaches that board's capability `open` with payload `{ url, source }`.
- One routing path for every link surface: the existing scheme registry and link pipeline, no call-site special cases.
- An open board page is reused and focused; a cold board page receives the URL once it registers `intent.onRequest`.
- No new cross-process protocol: delivery is the existing capability `open` route, pinned to the claiming board.

## Decisions

1. **Manifest shape: a separate `linkHandlers` field bound to an existing capability.** Scheme ownership is a board
   rule (normalized in `src/shared/board/`), while the capability declaration stays in `capability-contract`. The
   binding names only the capability id; its version and `open` method come from the board's own declaration. No
   implicit capability is synthesized.
2. **Delivery is a plain capability intent.** The board handles it with the existing `persephone.intent.onRequest`
   (payload `{ url, source }`, `source` informational and untrusted). No `persephone.links.*` API and no change to the
   shim's intent delivery. The bridge version is still bumped (1.70.0) so boards can gate on `minBridgeVersion`.
3. **Pipeline reuses the existing `capability` link action**, generalized to carry a pinned provider (board root) —
   not a parallel action kind.
4. **Trust: disclosed, not re-approved.** The trust dialog names the claimed schemes alongside capabilities. Link
   handlers are not persisted in grants and do not trigger "Board permissions changed" — the same rule content-provider
   schemes and capabilities follow today. A browser-page link still needs the per-site consent.
5. **One meaning per scheme.** A content-provider claim wins over a link-handler claim (same or other board); among
   handlers the first accepted trusted board wins; refused claims show in Board Info.
6. **Matching:** case-insensitive scheme, `db://x` and `db:x` both accepted, empty payload and single-letter schemes
   refused (Windows drive paths).
7. **Window:** task 1 delivers in the caller's window (today's capability behaviour). Task 2 extends selection to an
   existing page in any window, including board-mode windows.

## Linked Tasks

| Task | Title | Status |
|------|-------|--------|
| US-2278 | Board link handlers: declaration, ownership, routing and delivery in the caller's window | Done |
| US-2279 | Link handlers focus the board's existing page in another window | Done |
| BT-116 (persephone-boards) | Force Graph passes custom-scheme links through instead of rewriting them to `file:///` | Done |

Order: US-2278 → US-2279. BT-116 is independent and can ship first; without US-2278 a Force Graph `db:` link still
rejects in `isAllowedBoardLinkTarget`.

## Notes

### 2026-12-03
- Converted from the single task US-2278 after the first investigation showed the scope (manifest, registry, pipeline,
  cross-window routing, trust copy, Board Info, guides) is more than one task.
- Review of the first plan dropped: grant persistence and re-approval of link bindings (no precedent: capabilities and
  content-provider schemes are disclosed only); a `persephone.links.onOpen` adapter and the shim `deliverIntent`
  refactor it required; a new `board-link` action kind (the `capability` action exists).
