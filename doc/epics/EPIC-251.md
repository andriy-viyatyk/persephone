# EPIC-251: Tools and site extensions from git catalogs

## Status

**Status:** Completed 2026-12-13
**Created:** 2026-12-12

## Overview

The [git board catalogs roadmap](../reviews/archive/git-board-catalogs-roadmap.md) (EPIC-225 to EPIC-230) lets boards be
installed, updated, published and released through git repos. This epic does the same for **toolsets** (Agent Tools)
and **site extensions**. Unlike boards, they are never promoted: Persephone does not download their catalogs in the
background. The user finds them on the Search screen, installs the ones they pick, and updates them by hand. One repo
can hold boards, toolsets and site extensions together, and several repos work as they do for boards today.

The epic also reorganizes the Tools & Editors screen into **Editors | Tools | Site extensions | Search**, where Search
has sub-tabs for boards, tools and site extensions.

## Goals

- A catalog repo can list toolsets in `tools-catalog.json` and site extensions in `extensions-catalog.json`, next to or
  without the boards' `catalog.json`.
- The daily background refresh stays boards-only: it reads no toolset or extension catalog and fetches none of their
  tags.
- Search → Tools and Search → Site extensions load those catalogs on demand from every enabled source, and the user
  installs an item from there.
- Installed toolsets and extensions show their source, version and an "Update available" state, checked when their
  tab opens; updates are manual and blocked by local changes, as for boards.
- A local toolset or extension can be published to a catalog and released from Persephone, like a board from Board
  Info.

## Decisions

### 2026-12-12 (with the user)

1. **One catalog file per kind.** `catalog.json` stays the boards catalog, unchanged, so older Persephone versions see
   no difference. Toolsets go in `tools-catalog.json` (`{ "schemaVersion": 1, "toolsets": [{ "id", "path" }] }`) and
   site extensions in `extensions-catalog.json` (`{ "schemaVersion": 1, "siteExtensions": [{ "id", "path" }] }`).
   Default paths are `tools/<id>` and `site-extensions/<id>`. The last path segment is the id, as for boards. A repo
   may hold any of the three files; a source is valid when at least one exists. Today a refresh fails without
   `catalog.json` (`src/main/board-catalog/catalog-repository.ts`, the `ls-tree … catalog.json` check), so that rule
   changes: a source with no `catalog.json` simply has no boards.
2. **Not promoted, loaded on demand.** Toolsets and extensions are never suggested (no file-mask or host matching
   against catalog items, no background refresh). Their catalogs load when the user opens Search → Tools or Search →
   Site extensions (one fetch per source, then one batched fetch of the release manifests), are cached for the session,
   and reload with a Refresh button. Installed items check for updates when the Tools or Site extensions tab opens,
   using the same on-demand load for the sources they came from.
3. **Releases are git tags with a kind prefix:** `tools/<id>/v<semver>` and `extensions/<id>/v<semver>`. Boards keep
   `<id>-v<semver>`. Reasons:
   - The daily refresh can exclude them with negative refspecs (below).
   - Ids may repeat across kinds in one repo: a board, a toolset and an extension can all be `uakino`. Ids must be
     unique within a kind.
   - Older Persephone versions ignore them: they accept only `<id>-v<semver>` for an id in `catalog.json`, and an id
     never contains `/`.
   - The `persephone-boards` workflow trigger `*-v*` does not match them, because a GitHub Actions `*` does not match
     `/`.

   As for boards, the manifest's `version` at the tagged commit must equal the tag's version, or the release is not
   offered. Pre-releases follow the boards' opt-in rule.
4. **Deleting tags never removes an installed item**, as for boards: the installed commit stays reachable through its
   pin ref (`refs/persephone/installed/<key>`, `board-index-store.ts`), and no downgrade is offered when the newest tag
   goes away.

### 2026-12-12 (recommended by the agent; the user may change them)

5. **The daily refresh fetches with `--no-tags` and the refspecs `+refs/tags/*:refs/tags/*`, `^refs/tags/tools/*`,
   `^refs/tags/extensions/*`.** Tested on git 2.55 in a scratch repo:
   - Without `--no-tags`, git's tag auto-follow still fetched an excluded tag that pointed at a fetched commit.
   - With `--no-tags`, excluded tags were neither fetched nor pruned by `--prune-tags`.
   - The on-demand load fetches `+refs/tags/tools/*:refs/tags/tools/*` (or the extensions namespace) with `--prune`,
     which removes only that kind's deleted tags.
   - The initial clone must not bring the excluded tags either.

   Negative refspecs need git 2.29+, and the bundled git is 2.44+. Commits and trees of the shared branch are still
   fetched daily (blob-less, a few KB); only their files and manifests wait for Search.
6. **Installing is the trust decision.**
   - A **site extension** installs into the site-extensions folder (`siteExtensionStore`, the `site-extensions.path`
     setting) as `<folder>/<id>`. The install confirmation lists its hosts, fetch hosts and request rules, and
     confirming also trusts it, so the browser does not ask again. An update that changes the hosts, fetch hosts or
     rules asks for trust again through the existing `trustChanged` rule.
   - A **toolset** installs to `<userData>/data/tools/<id>` and is registered (`toolsTrust`) by the same confirmation,
     which lists its tools and the environment variable names they need. Its `.env` is never published (already in the
     publish exclude list) and is left alone by updates, because it is an untracked file.
   - An install refuses when the target folder already exists and is not an install of the same item.
7. **One install per id per kind across sources**, like the boards' same-id rule
   (`installed-board-conflict.ts`).
8. **Toolset identity.** The catalog id is the toolset's folder name, and the release check also requires
   `tools-manifest.json`'s `name` to equal it, because tool ids are `<toolset-name>/<tool>`. `tools-manifest.json`
   gains an optional `version` field; a release requires it. A site extension's id is its folder name; its `manifest.json`
   already has `version`.
9. **Publish and Release reuse the EPIC-229 flow.** The folder stays where it is and becomes a git install in place,
   with the same review and exclude list, rebuild-and-retry, and pull request option. The entry points are in the Tools
   and Site extensions tabs, not Board Info. The catalog file entry and the tag follow decisions 1 and 3.
10. **Ownership.** Today's engine (`src/main/board-catalog/`, `src/shared/board/catalog-*.ts`) is written for boards.
    Refactoring guardrail 9 ("extract on the second copy") applies: the kind-neutral parts become a shared catalog
    engine, with a per-kind description that names:
    - the catalog file;
    - the folder prefix;
    - the tag format;
    - the manifest file and its version reader;
    - the install parent;
    - the registration step.

    Board-only rules stay with boards (file-mask promotion, editor priority, ZIP adoption, `boards-manifest.json`),
    per guardrail 2. The first task decides the exact split and the module names.
11. **Repositories are managed on the Tools & Editors screen** (user request, 2026-12-12; design below, pending user
    review).
    - Adding a source accepts a repo that has any of the three catalog files.
    - The add-confirmation wording covers tools and extensions, which also run code.
    - Settings → Board Catalogs keeps one line and a button that opens the Repositories tab, so there is one place to
      manage sources and no second copy of the list.
12. **No tools or extensions by default.** The default source (`persephone-boards`) has boards only, so a new install
    finds no toolsets or site extensions. Search says so and offers to add a repository (design below).

## Screen design (approved by the user, 2026-12-12)

### Tabs

**Editors | Tools | Site extensions | Search | Repositories**, with the filter box on the right of the tab row as
today. The `HubTab` type in `ToolsHubEditor.ts` gains `repositories`. Search remembers its last sub-tab: **Boards |
Tools | Site extensions**.

### Repositories tab

```
Repositories                                                [+ Add repository]

[✓] andriy-viyatyk/persephone-boards  (default)                       ↑  ↓  ⟳
    https://github.com/andriy-viyatyk/persephone-boards · main
    28 boards · refreshed 2 hours ago

[✓] my-extensions                                                     ↑  ↓  ⟳  🗑
    https://github.com/<owner>/my-extensions · main
    1 toolset · 6 site extensions · loaded 5 minutes ago
    ⚠ Sign-in failed. <git's message>                                  [Retry]
```

- **Each row:**
  - an enable checkbox;
  - a display name, with "(default)" for `persephone-boards`;
  - the URL and branch;
  - what the repo holds;
  - the last refresh or load time;
  - the last error with Retry;
  - move up and down (priority), Refresh, and Remove. The default source cannot be removed, as today.
- **What the repo holds** lists only the kinds it has. The board count comes from the daily refresh. Toolset and
  extension counts appear once that kind was loaded this session, from Search or from the row's Refresh, which loads
  every kind the repo has. Opening the tab fetches nothing.
- **Add repository** opens an inline form at the top: URL, branch (default `main`) and an optional name. Then come the
  existing flows:
  - the trust confirmation before any network access;
  - the first fetch, where Git Credential Manager may ask to sign in;
  - a rollback if the first fetch fails.
- **Remove** keeps the existing handling of installed items (`board-catalog-sources.ts`), extended to toolsets and
  extensions installed from that source.
- **Owner:** the list moves out of `BoardCatalogsSection.ts` into one reusable view under `src/renderer/editors/tools-hub/`.
  The operations stay in `src/renderer/api/boards/board-catalog-sources.ts`, or its kind-neutral successor from
  US-2416.

### Search → Tools and Search → Site extensions

Three different empty or partial states:

1. **No repository has that kind** (the default after install):

   ```
   No toolsets in your repositories
   Toolsets come from git repositories you add: for example a private repo you share
   between your computers, or your team's Azure DevOps repo. The default repository
   has boards only.
   [Add repository…]   [How to publish your own]
   ```

   - **Add repository…** switches to the Repositories tab with the add form open.
   - **How to publish your own** opens the in-app guide page that `/userdoc` writes at epic close. That page also links
     the site page (US-2422). Agreed guide path: `assets/guides/catalog-repositories.md` (guide route
     `catalog-repositories`); `/userdoc` creates and indexes it at epic close.
2. **The filter matches nothing:** "No toolsets match "<filter>"."
3. **A repository failed to load:** an error line for that repository with Retry, shown above the results. Results
   from the other repositories still show.

Result cards show:
- the name, description, version, and source repository;
- for site extensions, the hosts;
- for toolsets, the tool names and the environment variable names they need;
- one of Install, Installed, or Update.

## Linked Tasks

| Task | Title | Status |
|------|-------|--------|
| US-2416 | Kind-neutral catalog engine: per-kind description, kind-prefixed tags, boards-only daily refresh (`--no-tags` + negative refspecs), sources valid with any catalog file | Done |
| US-2417 | On-demand catalog load for toolsets and site extensions (catalog files, tag fetch, manifest batch, session cache, renderer model) | Done |
| US-2418 | Install, update and remove site extensions from a catalog (install = trust, update check when the tab opens, local changes) | Done |
| US-2419 | Install, update and remove toolsets from a catalog (install = registration, `version` in `tools-manifest.json`, `.env` untouched) | Done |
| US-2420 | Tools & Editors redesign: Editors, Tools, Site extensions, Search with Boards / Tools / Site extensions sub-tabs; source, version and update state on the Tools and Site extensions tabs | Done |
| US-2421 | Publish and release toolsets and site extensions to a catalog (EPIC-229 flow, kind-prefixed tags, catalog file entry) | Done |
| US-2423 | Repositories tab on Tools & Editors (shared list view moved out of Settings → Board Catalogs; add, remove, enable, order, refresh; what each repo holds) and the Search empty states | Done |
| US-2422 | Site page: your own catalog repos — add a private GitHub or Azure DevOps repo in Settings → Catalogs, the three catalog files and tag formats, publish and release boards, toolsets and site extensions, install on another computer | Not part of the epic close: the user writes the site page later (dashboard, no epic) |

US-2416 comes first; US-2417 needs it. US-2418 and US-2419 need US-2417. US-2420 can start after US-2417, and US-2423 after
US-2420. US-2421 needs US-2418 and US-2419. US-2422 comes last and is written from the shipped UI.
- **Where:** in the site repo (`C:\projects\andriy-viyatyk.github.io`), under `src/content/docs/persephone/`, linked
  from the Boards ("installing") and Site Extensions pages.
- **Scope:** adding a team board catalog has worked since EPIC-230 and is not on the site yet, so the page covers all
  three kinds.
- **Wording:** the page follows the site's editorial conventions.
- **Clip:** optional; it would use the `site-video` skill. Each task adds UI tests for its flow using a local git catalog fixture (`git` requirement).
The agent call tree (`siteExtensions`, `tools`) gets catalog search in the tasks that add the feature; an install
started by an agent still goes through the user's confirmation.

## Target repos (user, 2026-12-12)

- **Nothing goes into `persephone-boards`.** Toolsets and site extensions are published only to private repos.
- **A new private GitHub repo** shares the user's site extensions (and any toolsets) between their two computers. So
  the private-repo path is the main path, not an edge case:
  - The first fetch signs in through Git Credential Manager, which EPIC-230 already handles.
  - Both computers publish to the same repo, so the EPIC-229 rebuild-and-retry and conflict stop must work for
    toolsets and extensions too.
  - The update check when a tab opens is how changes made on the other computer arrive.
- **A company Azure DevOps repo, possibly later,** for team toolsets and site extensions, for example extensions that
  make the team's React apps easier for an agent to test. Azure DevOps sources and sign-in already work (EPIC-230).
  The UI tests use local git fixtures. A real private GitHub repo and an Azure DevOps repo are checked by hand at epic
  close.
- **Private GitHub test repo (user, 2026-12-12).** The agent may create one in the user's GitHub account with `gh`
  (signed in as the repo owner, with `repo` scope):
  - **Name:** `persephone-catalog-test`, private.
  - **When:** created when US-2417 first needs a real remote.
  - **Content:** synthetic only. One toolset whose tool echoes its input and one site extension for `example.com`,
    each with two releases. There is no `catalog.json`, so a source without boards is exercised.
    Never the user's own site extensions.
  - **Uses:**
    - sign-in through Git Credential Manager;
    - on-demand load, install, update, publish and release against a real host;
    - the two-computer case, simulated with a second clone that pushes in between.

## Out of scope

- **The site** (`andriy-viyatyk.github.io`) keeps listing boards only. It gets no published-tools or
  published-extensions pages, because no public repo holds any (user, 2026-12-12). It does get a how-to page (US-2422).
- **Site extensions on local dev servers.** A site extension runs only on HTTPS pages
  (`BrowserSiteExtensionController.ts`, `site-extension-source.ts`), and fetch grants refuse `localhost` and IP
  addresses (`src/shared/site-extension-hosts.ts`). Extensions for the team's React apps therefore work on deployed
  HTTPS environments, but not on `http://localhost:3000`. Allowing local dev servers would be a separate task with its
  own trust decision.
- **The VS Code extension** does not read catalogs and stays out of scope, as in the boards roadmap.

## Notes

### 2026-12-12

- Created from the user's request: publish tools and site extensions to git, find and install them by hand from a
  Search screen, and keep all kinds in one repo or several.
- The user approved the screen design and asked for an autonomous run of the epic with Codex: Codex investigates and
  implements each task, Claude reviews the plans.
