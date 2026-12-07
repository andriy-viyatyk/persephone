# US-2305: Settings: Board catalogs section

[EPIC-230](../../epics/EPIC-230.md) · Planned · depends on [US-2304](../US-2304-catalog-sources-engine/README.md).

## Goal

Add a Settings section that lets users inspect, add, order, enable, refresh and remove board catalog sources, with explicit trust confirmation before network access.

## Background

[EPIC-230 decisions 1–5 and 11](../../epics/EPIC-230.md#decisions) govern this task. US-2304 supplies ordered `listBoardCatalogSources`, source mutation RPCs, classified failures and source-list broadcasts; US-2306 owns published-list, update and Publish-picker changes. A source row needs the source key, URL, branch, optional user name, display name, enabled/default flags, last successful refresh time and last error code/message. The list may retain an earlier successful time when the latest refresh failed; show the error in preference to the time.

`src/renderer/editors/settings/SettingsView.ts` registers view factories; `settings-catalog.ts` declares `SETTINGS_CATALOG` and `SETTINGS_SECTION_HEADER_METADATA`. `SettingsLayoutModel` consumes those descriptors, and `SettingsView.appendSectionPanel` assigns each descriptor's `elementName` to the wrapper and `panelName` to the panel. `sections/GitIntegrationSection.ts` shows the native `VanillaView`, `TComponentModel`/driver, owned subscriptions and `settings-native.ts` helpers pattern. `src/renderer/scripting/ai-vision/namespaces/settings.ts` derives its `sections` and named elements from the same catalog; it is a Settings-key catalog, not a separate source-management facade. The existing `site-extensions` row demonstrates a non-setting named section entry: `settings-catalog.ts:13` explicitly admits its key outside `AppSettingsKey`, and `:237-245` adds it to the catalog. `src/renderer/scripting/ai-vision/namespaces/settings.ts:11-19,25-36,140-142` exposes catalog rows through `settings.elements`, `settings.highlight("board-catalogs")`, and `settings.sections` with a selector for the section wrapper. It does not make the row a catalog-backed setting. However, `src/renderer/api/settings.ts:78-88,100-109,200-232` accepts arbitrary string keys: `get` initially returns `undefined` for an unset key, while `set` can create and persist that key, after which `get` returns it. The ai-vision `set` wrapper delegates at `namespaces/settings.ts:143-155`. This applies equally to `site-extensions`; do not claim unknown keys are rejected or that the source list is returned by `get`. Follow `doc/architecture/ui-element-contract.md` for stable `data-name` addressing and `src/renderer/uikit/CLAUDE.md` for ownership, layout, styling and accessibility.

`src/renderer/api/boards/board-install-registry.ts` owns `installedBoards.json`: `load()`, `listInstalled()`, `remove(id)` and `record()` reload/persist; entries without `source` are ZIP installs and belong to the default source. Source removal is forbidden for the default, so the remove confirmation for a removable source selects only entries whose `source` equals its key. `remove(id)` only drops metadata; it does not delete board roots, trust, grants or board data. `src/renderer/api/dialogs/ConfirmationDialog.ts` exposes `showConfirmationDialog`, returning the chosen button ID; `dialogButton(DialogButton.add/remove/cancel)` supplies translated button labels.

## Implementation plan

- [x] **Register only — `src/renderer/editors/settings/SettingsView.ts`, `settings-catalog.ts`.** Add import and `"board-catalogs": () => new BoardCatalogsSectionView({})` to `SECTION_VIEW_FACTORIES`. Add header metadata and one catalog entry under Integrations with title key `settings.groupTitleBoardCatalogs`, stable `elementName: "settings-section-board-catalogs"`, `panelName: "settings-panel-board-catalogs"`, `where: "Settings > Integrations > Board Catalogs"`, description and a `rows` entry `{ key: "board-catalogs", label: "Board catalogs", purpose: ... }`. Extend `SettingsCatalogRow.key` at `settings-catalog.ts:13` from `AppSettingsKey | "site-extensions"` to `AppSettingsKey | "site-extensions" | "board-catalogs"`, exactly following the existing non-setting row precedent. This makes ai-vision `sections`, `elements`, and `highlight` discover the section; state in its purpose that the row locates UI and is not a source-list setting. Do not add a schema key or source-management facade. Arbitrary `settings.set` can still create an unrelated key, exactly as for `site-extensions`; it does not modify catalogs. Host files gain registration only.

  ```ts
  // before
  "git-integration": () => new GitIntegrationSectionView({}),
  // after
  "git-integration": () => new GitIntegrationSectionView({}),
  "board-catalogs": () => new BoardCatalogsSectionView({}),
  ```

- [x] **Section owner — new `src/renderer/editors/settings/sections/BoardCatalogsSection.ts`.** Follow `GitIntegrationSectionView`: `createSectionRoot`, `panel`/`text`, `VanillaView`, explicit model/view lifetimes, `this.child`, `this.listen`, `this.own` and `SubtreeSwap`/`KeyedList` where appropriate. The section owns transient loading, form, pending/error and refresh state, not source identity or validation rules. Load `api.listBoardCatalogSources()` in registry order; subscribe to `rendererEvents.eBoardCatalogSourcesChanged` and `eBoardCatalogRefreshed` and re-read the list on either. Use a generation/dirty-and-reload guard to prevent stale asynchronous results from replacing newer state, and dispose subscriptions and ignore late results. Refresh the list after each local operation even if a broadcast is missed. Show a translated load failure and a retry action.
- [x] **Rows.** Render display name, `url · branch`, enabled checkbox/toggle, latest error sentence plus safe Git detail or a localized last-success time (and a translated never-refreshed state). Use `Intl.DateTimeFormat(getActiveLocale())` from `src/shared/i18n/active-locale.ts`; do not translate or alter Git detail. Offer move up/down (disabled at boundaries), Refresh (disabled for a disabled source or while busy), and Remove only for non-default sources. Prevent duplicate actions while a mutation is pending, announce progress/errors accessibly, and reconcile rather than assume another window did not change order/state. Use stable source-key-based `data-name` values such as `board-catalog-<key>-refresh`, `-enabled`, `-move-up`, `-move-down`, `-remove`; name the form inputs and Add button too. Use `ButtonView`, the existing UIKit checkbox/input primitives and native section helpers with labels/ARIA; no clickable divs. Use only `theme/color` tokens and established spacing/theme tokens; any local CSS belongs to this section and must not style by `data-name`.
- [x] **Add flow.** Form fields are URL, branch initialized to `main`, and optional name. Submit guards re-entry and captures the values. Use shared `parseCatalogSource` for local validation/sanitized URL preview, leaving authoritative duplicate and safety validation to US-2304. Reject invalid/password-bearing URL without echoing it. Before invoking the add RPC, call the real modal helper with sanitized URL and translated text explaining that boards from this source can run code on this computer:

  ```ts
  // before: no add action
  // after: confirm before the first call that can touch the network
  const choice = await showConfirmationDialog({
      title: t("settings.boardCatalogAddTitle"),
      message: t("settings.boardCatalogTrustConfirm", { url: source.url }),
      buttons: [dialogButton(DialogButton.add), dialogButton(DialogButton.cancel)],
  });
  if (choice !== DialogButton.add) return;
  const result = await api.addBoardCatalogSource({ ...source, name: optionalName });
  ```

  Show a translated in-progress message that a sign-in window may open until the RPC finishes; disable conflicting submit actions. Success clears the form and reloads sources. On `{ ok: false, code, message }`, leave input for correction and show the translated sentence for the code plus detail; show a distinct generic operation/rollback failure if the RPC rejects. The first refresh and rollback are engine-owned; never register separately in the renderer. The first refresh uses the 300-second-per-network-command budget, and GCM availability depends on local configuration.
- [x] **Remove flow.** After `boardInstallRegistry.load()`, select `listInstalled().filter(entry => entry.source === source.key)` and show each installed board's name or ID (ID is always available) in a translated confirmation that explains they become local and folders/data remain. Recheck the current source and installed list after confirmation, and if the list changed, show the updated confirmation before proceeding. On confirm, remove those install-registry entries *before* `api.removeBoardCatalogSource(key)`, as decision 11 requires. Add an explicit `removeBySource(key)` to `board-install-registry.ts` that reloads and filters/persists the matching set in one operation, retaining unrelated entries, and reports persistence failure without invoking engine removal. Use the registry's existing persistence owner and state notification. Surface an engine-removal failure clearly: entries already dropped remain local, and retry is available; do not silently claim success. Re-read the entries immediately before the batch write and abort if the confirmed set changed. The existing renderer-owned file has no cross-window read-modify-write transaction: keep this limitation explicit and reload on the source-list event in every window; do not invent an IPC locking protocol. Do not touch folders, trust, grants or board data.

  ```ts
  // before: per-id removal only
  await boardInstallRegistry.remove(id);
  // after: one registry-owned source removal, then engine cleanup
  await boardInstallRegistry.removeBySource(source.key);
  await api.removeBoardCatalogSource(source.key);
  ```

- [x] **Translations — `src/shared/i18n/en/settings.ts`.** Add catalog entries for section title/help, all controls and accessible names, no-status/refresh time, trust and remove confirmations, progress, validation, retry and each US-2304 error code. Use `t()` with named placeholders for URL, board list, timestamp and error detail, with notes where needed; follow `doc/standards/localization.md`. Do not concatenate translatable sentence fragments. The normal epic completion process translates every built-in language pack and runs `npm run i18n:check`; this task plans English keys only until that completion.

## Concerns

- Removing install entries and the main source is a cross-process, multi-window sequence, not an atomic transaction. The install registry currently reloads and saves per operation without a cross-window transaction; a source install in another window can race it. Revalidation narrows but cannot eliminate the race between the final read and write; surface partial failure and document that concurrent installs should be retried. The existing source queue ends before the renderer records an install, so it is not a cross-window install-registry transaction. Do not claim otherwise or add a new lock protocol.
- Git output can contain sensitive host-provided detail. US-2304 must sanitize credentials before persisting/returning detail; UI must not echo the unsanitized form URL on failure. GCM may appear behind the app or be unavailable due to machine policy.
- `app.settings` ai-vision catalog is built at module load from section descriptors. Follow the existing `site-extensions` section/element contract; `settings.get/set` are permissive for arbitrary keys and must not be described as source-management operations. No `window.persephone` change is expected; bump `BOARD_BRIDGE_VERSION` and its history only if implementation actually changes that bridge. No EPIC-230 decision is made impossible by the inspected code.

## Acceptance criteria

- Board Catalogs appears in Settings navigation and existing agent section/element discovery; stable names identify its controls. Host changes only register the new section.
- Rows follow persisted priority and show name, URL, branch, enabled state and appropriate last refresh/error. Controls persist, respect default-removal and disabled-refresh rules, and update across windows without stale status.
- Add never reaches the network before explicit trust confirmation; progress mentions possible sign-in; successful refresh adds one source, and all classified failures show translated text and detail while failed adds roll back.
- Remove confirmation names every affected install; confirmed removal drops only those registry entries before engine removal. Folders, trust, grants and data remain. Changes observed before the batch write require renewed confirmation, and partial failures are visible and recoverable.
- All new UI strings use the English catalog, controls are keyboard/ARIA accessible, colors use theme tokens, views clean up subscriptions and pending work. Verify manually with two windows, disable/re-enable, first-refresh failure and sign-in, changing order, cancellation and removing a source with boards. Run `npm run typecheck`, `npm run lint` and `npm run i18n:check` as appropriate; no unit tests or harnesses.

## Files changed

| Path | Change |
|---|---|
| `src/renderer/editors/settings/sections/BoardCatalogsSection.ts` | Section, model, views, interaction and event lifecycle |
| `src/renderer/editors/settings/sections/BoardCatalogsSection.css` | Only if section-specific scoped styling is needed |
| `src/renderer/editors/settings/SettingsView.ts`, `settings-catalog.ts` | Factory and catalog/header registration |
| `src/renderer/api/boards/board-install-registry.ts` | Source-based install-entry removal and necessary coordination |
| `src/shared/i18n/en/settings.ts` | English messages and translator notes |

**No change:** `src/renderer/scripting/ai-vision/namespaces/settings.ts` derives discovery from the catalog; no new facade. `src/renderer/editors/settings/SettingsEditor.ts`, `SettingsLayoutModel.ts` and `settings.css` already host registered sections. `src/ipc/board-bridge/`, `BOARD_BRIDGE_VERSION`, trust/grants and board folders are unchanged. Source engine/IPC are US-2304; published list and picker are US-2306. No tests or harnesses. Keep board rules in shared board/registries, no protocol code, no roadmap section 2.3 god-file growth, no import-zone workaround, and strict-folder null fixes type-only.
