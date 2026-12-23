# EPIC-236: Typed provider wire and one write session

## Status

**Status:** Completed
**Created:** 2026-12-10
**Completed:** 2026-12-10

## Overview

Roadmap item **1.3** of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md) (§3.4). The
private host↔renderer provider wire has no typed client: the renderer writes request, envelope check and error mapping
four times (`moduleService.requestTree`, `ProxyTreeProvider.request`, `ProxyProvider.request`, the proxy write
session), and one tree result is validated three times. Chunked writes have three copies of one lifecycle
(`FileWriteSession`, `ProxyWriteSession`, the host `ProviderWriteSessions`), and the two renderer copies poll with
`setTimeout(0)` instead of awaiting the running operation. On the host, `provider-dispatch.ts` grew from 412 to about
500 lines because status subscriptions stayed inline when watches moved out.

This epic extracts each shared part once (guardrail 9, "extract on the second copy"). It is a refactor: the
board-facing `persephone.treeProviders.register` / provider registration contract, its coded errors
(`provider-invalid-result`, `provider-payload-too-large`, …), the script-facing `IProviderWrite` interface and its
"terminated / cancelled" error texts, status throttling (250 ms) and the `null` status clear event do not change.

Findings: TREE-4, TREE-7, TREE-10 (area report [02](../reviews/archive/refactoring-2026-12/02-tree-providers.md)). The other
TREE findings belong to roadmap epic 2.2 (tree item capabilities: TREE-1, -2, -3, -5, -6, -9, -11, -12) and epic 5.2
(TreeTransfer split: TREE-8) and are out of scope here.

## Goals

- One shared module defines the provider wire result shapes and the per-operation result parser; the renderer checks
  each result once, through one client (`providerRequest`), which owns transport, envelope check and error mapping.
  `moduleService.requestTree` is gone; `ProxyProvider`, `ProxyTreeProvider` and the proxy write session call the
  client. Wire types (tree link kind, tree capabilities, the tree implementation interface) are declared once.
- One status-snapshot copy rule (`copyProviderStatus`, host truncation semantics) shared by host and renderer.
- One write-session lifecycle (`WriteSessionLifecycle` in `src/shared/`) that owns state, the running operation
  promise, signal wiring and settle-once; abort awaits the running operation (no `setTimeout(0)` polling).
  `FileWriteSession`, `ProxyWriteSession` and the host `ProviderWriteSessions` supply only their I/O. One error for an
  oversized chunk.
- `provider-dispatch.ts` shrinks: status subscriptions move to `provider-status-subscriptions.ts` (sharing the
  unsubscribe function with watches), the operation `if` chain becomes a handler table keyed by `ProviderOperation`,
  and one `isNamespacedProviderType` serves both dispatchers.

## Design (shared by all tasks)

**Owners and import direction.**

- `src/ipc/provider-wire.ts` (US-2333): the per-operation result parser, used by the renderer client. `src/ipc/` may
  import only `src/ipc/` and `src/shared/`; both the host and the renderer already import `src/ipc/`. The host keeps
  its strict copy-out (`copyTreeItems` / `copyTreeStat` own size limits, path and href rules); the renderer checks the
  envelope and the operation's result shape through the parser, once.
- `src/renderer/content/providers/provider-client.ts` (US-2333): `providerRequest(boardRoot, message, signal)` owns
  `moduleService.request`, the parser, `providerResultError` and `mapProviderRequestError`. `module-service.ts` keeps
  only its transport and lease roles (its own correlator predates the baseline and is out of scope).
- `src/shared/provider-status.ts` (US-2333): `copyProviderStatus`, host rule (truncate `text` to 120, `detail` to 512).
- `src/shared/write-session-lifecycle.ts` (US-2334): generic, no provider or file knowledge; host and renderer import
  it.
- `src/module-service-host/provider-status-subscriptions.ts` (US-2335), beside `provider-watch-subscriptions.ts`.

**Unchanged contracts.** Board-facing registration (`persephone.providers.register`, `persephone.treeProviders.register`)
and its error strings and codes; `ProviderWireErrorCode` values; `IProviderWrite` and the error texts
"Provider write session has terminated…" / "Provider write was cancelled."; `PROVIDER_OPERATION_POLICY` deadlines and
request classes; status throttle 250 ms and the `null` clear; the capabilities announcement message. The private wire
shapes may move freely (they ship together, roadmap §7).

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2333](../tasks/US-2333-provider-wire-client/README.md) | Typed provider wire: one result parser, one renderer client, wire types and status copy declared once | TREE-4 | Done |
| [US-2334](../tasks/US-2334-write-session-lifecycle/README.md) | One write-session lifecycle with an awaited drain for file, proxy and host write sessions | TREE-7 | Done |
| [US-2335](../tasks/US-2335-provider-status-subscriptions/README.md) | Provider status subscriptions extracted; operation handler table in `provider-dispatch.ts` | TREE-10 | Done |

Order: US-2333 → US-2334 → US-2335 (US-2334 builds on the client; US-2335 on the shared status copy).

## Notes

### 2026-12-10
- Epic created by the roadmap autorun (Opus owner; Sonnet agents investigate and implement, per D6).
- **Decision (US-2333): one status type.** `ProviderStatusSnapshot` (host) had the same shape as the ipc
  `ProviderWireStatus`; it is deleted and `copyProviderStatus` returns `ProviderWireStatus`.
- **Decision (US-2333): status text from a non-host sender is truncated, not rejected.** The roadmap picks the host
  rule; the host already truncated, so host traffic is unchanged.
- **Decision (US-2333): the renderer parser is never weaker than before.** It checks the union of the old renderer
  checks, plus tree item basic types and `error.code` membership in `PROVIDER_WIRE_ERROR_CODES` (stricter only for a
  non-host sender). Host copy-out (limits, path and href rules) stays host-only; owned-href checks stay in
  `ProxyTreeProvider` (epic 2.2).
- **US-2333 verified:** typecheck and lint pass; UI tests `boards/trees` and `boards/extensions`: 61 passed.
- **Decision (US-2334): the host session uses the shared lifecycle too.** It needed a `starting` state
  (`finishStart` / `discard`), a per-request signal and a "commit was cancelled" text; all three are lifecycle options,
  so there is one state machine, not two.
- **Decision (US-2334): three accidental differences unified.** `FileWriteSession` now rethrows the original error when
  its cleanup also fails (as the proxy session did), settles even when cleanup throws (the old code leaked the signal
  listener and the `FileProvider` session entry), and an oversized chunk throws
  `ProviderOperationError("provider-payload-too-large")` with one text in both renderer sessions.
- **Decision (US-2334): `ProviderOperationError` moved to `provider-operation-error.ts`.** Importing
  `proxy-provider-errors.ts` from `file-write-session.ts` would close an import cycle through `registry.ts`.
- **Decision (US-2334): `file-write-session.ts` keeps `require("fs")`** and is listed in the coding-style exceptions;
  `app.fs` has no file-handle API.
- **US-2334 verified:** typecheck and lint pass; UI tests `boards/trees` (including the multi-chunk transfer and
  cancel-mid-transfer cases) and `sidebar/explorer`: 38 passed.
- **Decision (US-2335): the handler table lives in a sibling module.** `provider-operations.ts` executes one validated
  request through a table typed `{ [K in ProviderOperation]: Handler<K> }` (a missing operation fails compilation);
  `provider-dispatch.ts` keeps validation, registration, capability announcement and request bookkeeping and went from
  499 to 188 lines. Status subscriptions moved to `provider-status-subscriptions.ts`; watch and status unsubscribe share
  `unsubscribeProviderSubscription`; one `isNamespacedProviderType` in `validation.ts`.
- **Added in review (US-2335): one failed-result builder.** The host spelled the `{ kind: "provider-result", ok: false,
  error: { kind: "provider-error", … } }` envelope eight times (dispatch, both subscription modules, five in the tree
  dispatcher). `providerFailure(code, message)` in `src/ipc/provider-wire.ts` now builds it everywhere.
- **US-2335 verified:** typecheck and lint pass; UI tests `boards/trees`, `boards/extensions`, `sidebar/explorer`,
  `capabilities/module-service`: 74 passed. Provider `status()` has no UI test, so it was checked live on a cold dev
  start with a scratch board whose provider emits every 20 ms with a 200-character text: the page status label updated
  about 4 times a second (250 ms throttle, latest value wins), the text arrived cut to 120 characters, and closing the
  page called the board's status disposers.
- **Closing.** `/review` (no findings), `/document` (key-files, folder-structure, overview, content-pipeline) and
  `/userdoc` (the board services guide now says over-long status text and detail are truncated) ran as Sonnet agents.
  No catalog messages changed, so there are no translations. `npm run build-prod` passes.
- **Not verified live:** a host write session cancelled by the renderer's request signal mid-commit
  ("commit was cancelled"), a begin aborted before the board returns a handle, and a failing cleanup in
  `FileWriteSession` (the original error is now rethrown).
