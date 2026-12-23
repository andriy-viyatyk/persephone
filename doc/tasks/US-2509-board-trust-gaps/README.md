# US-2509: Two gaps in board trust

Epic: [EPIC-267](../../epics/EPIC-267.md) (the design there is binding). Done.

## Goal

A board never gets a permission that the user did not accept, also after a rename or when its folder was replaced.

## Reproduced on the unfixed code

`integration-test/tests/boards/permissions/identity/board-identity.test.mjs`, run with
`npm run test:ui -- --area boards/permissions/identity --with virtual-desktop,git --desktop 2`:
**0 passed, 7 failed, 0 skipped.**

| Test | What the unfixed code does |
|---|---|
| Rename with a pending wider manifest | The record gets `themes: true` without a question. |
| Another board at the path, app closed | The new board's code runs without a question. |
| Another board at the path, app running | Same. |
| Record without identity | Opens, but no identity is stored. |
| Old record, folder gone, a board appears later | The new board runs without a question. |
| Folder away for one start, then back | The stored `uses` are erased (`[]`). |
| Broken manifest | A "Board permissions changed" dialog offers **Unrestricted** to a folder that has no readable manifest. |

The sixth row is a third defect: `reduceGrants` treats a missing manifest as "declares no uses" and saves that. It also removes
the `service` flag from a legacy grant.

## Background

### Where trust lives

- `BoardTrustService` ([board-trust-service.ts](../../../src/main/board-trust-service.ts)) owns the records
  (`trustedBoards.json`). Every change runs in one `SerialQueue`.
- `rebuild()` reads the manifest of every trusted root and calls `buildBoardTrustSnapshot`
  ([board-trust-snapshot-builder.ts](../../../src/main/board-trust-snapshot-builder.ts)). Every consumer reads that snapshot or
  the service's records: capability registry, module-service supervisor, browser URL claims, file access, window broadcaster,
  `getGrant` (board protocol, pipe, RPC, watches), browser sessions, permission policy.
- `rebuild()` runs on: `init` (app start), `refresh` (`getBoardSnapshot`, so every `boardRegistry.reload()`;
  `getBoardServiceProviders`; the service RPCs), `setTrust`, `setDisabledBundledBoards`, and a late read of a locked list.
- `getGrant` does **not** rebuild.

### Ways a trusted path can change its `author` / `name`

| Way | Changes identity? | Result with the rule | Right? |
|---|---|---|---|
| Catalog ZIP update, rollback, install of a version (`installVersion`) | Only if the publisher changed `author` or `name` | Trust ends, the next open asks | Yes. The user accepted the update, not the permissions of a renamed board. |
| Git switch, discard (`boardCheckoutService.switch` / `discard`) | Same: only if the checked-out tree differs | Same | Yes |
| Git adoption, publish | No. Adoption builds an index. Publish writes no manifest identity. | Kept | Yes |
| Release | No. It writes `version` only. | Kept | Yes |
| Board Info | No. It does not write the manifest. | Kept | Yes |
| `createBoardFromTemplate` (`stampNewBoardManifest`, then `trust`) | Stamps before trust | The stamped identity is stored | Yes |
| **A user or agent edits `name` or `author` in `board-manifest.json`** | Yes | Trust ends on the next rebuild. Permissions, uses and remembered paths are gone. | Yes by the design. It is the common case, see Concerns. |
| Board rename (`renameBoard`) | No. It moves the folder. | Record moves | Yes |
| Bundled replacement | No. Selection is by identity and happens after the comparison. A replaced trusted root keeps its record. | Kept | Yes |

### Starting code from the folder without a rebuild

At app start `init` compares before anything is served. A board page mount compares too: `BoardEditorView.preflightWebview`
calls `requestBoardTrust`, which calls `boardRegistry.reload()`. These paths do **not** rebuild, so a folder replaced while the
app runs gets the old snapshot:

- a frame that loads files without a mount preflight: `location.reload()` in a page, a sidebar panel
  (`BoardSecondaryView` checks only `isPermitted`), a lazy `import` or `<script>` of an open page;
- a module-service start: capability call to a provider board, link or content provider, service channel
  (`ModuleServiceSupervisor.start` only awaits `ready()`);
- a program or script start from a board page (`events.ts`, `RunnerChannel.start`);
- a browser-session site script (`BoardBrowserSessions.readScript` reads it from disk).

Each gets one call to the new `recheckBoardAt` (step 4). A service or page that is already loaded keeps running the old
board's code until the next rebuild.

### A folder without a readable manifest, today

`readBoardManifest` returns `null` for a missing file, broken JSON, a missing folder, a drive that is away and a locked file.
`manifestPermissions(null)` is `{ kind: "legacy", service: false }`, and `grantedFor` gives the **stored** grant.

| Consumer | Today |
|---|---|
| `getGrant`: board protocol, pipe, RPC, watches, permission policy | Stored grant |
| File access and remembered paths | Stored grant and paths |
| Browser sessions | Stored declarations |
| Capabilities, service, URL claims, guides | Nothing (the manifest declares nothing) |
| Permission-change dialog | Offers **Unrestricted** (stored flags differ from "legacy") |
| Stored record | `uses` erased and saved; legacy `service` removed and saved |

`readBoardManifest` also caches a failed read under the file's signature. A file that was locked for a moment stays `null`
until it is written again.

### Owners

| Rule | Owner |
|---|---|
| "Which board is this" (`author` + `name`) | `src/shared/board/board-stable-identity.ts` |
| "Does this record still belong to the board at its path", and what a folder without a manifest gets | `board-trust-snapshot-builder.ts` |
| "Is the folder gone or only unreachable", recheck, move | `BoardTrustService` |
| Stored shape and its validation | `board-trust-store.ts` |

## Design decisions

- **Identity** is `{ author, name }`, both trimmed, a missing field is `""`. It is not `stableBoardIdentity`: that one is
  `undefined` when a field is missing, and boards without `author` are normal.
- **Stored shape:** `identity?: { author: string; name: string } | null` on each record.
  - absent: not known yet (an older record). The board that is there is adopted.
  - `null`: no board matches. The next readable board ends the record.
  - any other shape: read as `null`, with a `console.warn`. It fails closed and the record stays until a board is there.
- **Older versions** of Persephone read the same file. Their validator copies only the fields it knows, so `identity` does not
  break them. Their next save drops it, and the board is adopted again after an upgrade.
- **Drive check:** "gone" means `stat(root)` fails with `ENOENT` and `stat(path.parse(root).root)` works. A missing drive letter
  or UNC share stays unknown. On Linux the root is `/`, so a record of an unmounted disk is marked once and asked about.
- **No manifest, no permissions.** The board stays listed. It gets `BoardGrant.NONE`, no uses, no "change pending". Its record
  is not touched. Nothing is asked and nothing is lost while a drive is away or a checkout writes files.
- **No trust without a manifest.** `setTrust(true)` fails when the manifest cannot be read. Today this case loops: main compares
  "legacy" with the dialog's empty set, reports "permissions changed", and the dialog opens again.
- **Ending trust** removes the record (permissions, uses, remembered paths) and writes a board-log line. The next open shows the
  usual untrusted page with the Trust button, and the usual Trust dialog. No new UI text.
- **Category pins** of the path stay. They grant nothing.
- **Rename** moves the record. It reads no manifest. The rebuild inside the move compares the identity at the new path.

## Implementation plan

Keep each file's line endings.

- [x] **1. `src/shared/board/board-stable-identity.ts`**
  ```ts
  export interface BoardTrustIdentity { readonly author: string; readonly name: string }
  /** Which board a trust record belongs to. A missing field is "". */
  export function boardTrustIdentity(manifest: IdentitySource): BoardTrustIdentity {
      return { author: text(manifest?.author), name: text(manifest?.name) };
  }
  export function sameBoardTrustIdentity(stored: BoardTrustIdentity | null | undefined, current: BoardTrustIdentity): boolean {
      return !!stored && stored.author === current.author && stored.name === current.name;
  }
  ```

- [x] **2. `src/main/board-trust-store.ts`**
  - `TrustedBoardGrant.identity?: BoardTrustIdentity | null`.
  - `validateTrustFile` copies it (it drops every field it does not copy):
  ```ts
  function storedIdentity(value: unknown, root: unknown): BoardTrustIdentity | null | undefined {
      if (value === undefined || value === null) return value;
      const { author, name } = value as { author?: unknown; name?: unknown };
      if (typeof author === "string" && typeof name === "string") return { author, name };
      console.warn("[BoardTrustService] Malformed board identity; the next board at this path is asked about", { root });
      return null;
  }
  // before
  result.push({ root: ..., permissions: ..., folderGrants: ..., fileGrants: ..., uses: normalizeServiceUses(record.uses) });
  // after: also
  identity: storedIdentity(record.identity, record.root),
  ```

- [x] **3. `src/main/board-trust-snapshot-builder.ts`**
  - `BoardSource.folderGone?: boolean`. `BoardTrustBuild` gets `ended: string[]` and `identityChanged: boolean`.
  - New function, run **first** in `buildBoardTrustSnapshot`:
  ```ts
  function matchIdentities(grants, trusted) {
      const ended: string[] = [];
      let identityChanged = false;
      const next = grants.flatMap((grant) => {
          const source = trusted.find(({ root }) => BoardRoot.from(root).equals(grant.root));
          if (!source) return [grant];
          if (!source.manifest) {
              if (grant.identity !== undefined || !source.folderGone) return [grant];
              identityChanged = true;
              return [{ ...grant, identity: null }];
          }
          const current = boardTrustIdentity(source.manifest);
          if (grant.identity === undefined) { identityChanged = true; return [{ ...grant, identity: current }]; }
          if (sameBoardTrustIdentity(grant.identity, current)) return [grant];
          identityChanged = true;
          ended.push(grant.root);
          return [];
      });
      return { grants: next, ended, identityChanged };
  }
  ```
  - **Filter the ended roots out of `sources.trusted`** before reduction, selection, the service snapshot, claims and entries.
    Without this an ended root has no record, and `grantedFor` gives it the manifest's permissions.
  - `reduceGrants`: `if (!source?.manifest) return grant;`.
  - `grantedFor`:
  ```ts
  // before
  return source.bundledId ? manifestPermissions(source.manifest) : storedGrant?.permissions ?? manifestPermissions(source.manifest);
  // after
  if (!source.manifest) return BoardGrant.NONE.clone();
  return source.bundledId ? manifestPermissions(source.manifest) : storedGrant?.permissions ?? BoardGrant.NONE.clone();
  ```
  - `isManifestChanged`: `false` without a manifest.
  - `buildEntries` and `buildServiceSnapshot`: without a manifest, `manifestPermissions` is `BoardGrant.NONE.clone()` and `uses`
    is `[]`.

- [x] **4. `src/main/board-trust-service.ts`**
  - `rebuild()`: for a trusted source with `manifest === null` and `identity === undefined`, set `folderGone`:
  ```ts
  private async folderGone(root: string): Promise<boolean> {
      const missing = await fs.stat(root).then(() => false, (error: NodeJS.ErrnoException) => error.code === "ENOENT");
      return missing && fs.stat(path.parse(root).root).then(() => true, () => false);
  }
  ```
  - `rebuild()` applies the build **in memory first**, then saves. A failed save is logged and does not keep the old snapshot:
  ```ts
  if (build.identityChanged || build.reductions.length) {
      this.grants = build.grants;
      this.paths = build.grants.map(({ root }) => root);
      await this.saveGrants(build.grants).catch((error) => console.error("[BoardTrustService] Failed to save", error));
      // board log: the reduction lines as today, and for each ended root:
      // "Another board is at this path now. Its trust was removed; the next open asks again."
  }
  this.snapshot = build.snapshot;
  if (build.reductions.length || build.ended.length) {
      await this.notifyBoardAccessChanged([...build.ended, ...this.grants.map(({ root }) => root)]);
  }
  ```
  The ended roots must be in the list: watches and browser sessions of those roots close only through it.
  - `setTrust(root, true)`, after the one manifest read (the identity comes from the same read):
  ```ts
  if (!manifest) throw new Error("The board manifest cannot be read, so the board cannot be trusted. Fix board-manifest.json and try again.");
  const identity = boardTrustIdentity(manifest);
  const stored = this.grants.find(/* same root */);
  const sameBoard = !!stored && (stored.identity === undefined || sameBoardTrustIdentity(stored.identity, identity));
  if (stored && !sameBoard && expectedPermissions) {
      throw new Error("Board permissions changed while the trust dialog was open. Review the updated permissions and try again.");
  }
  const previous = sameBoard ? stored : undefined; // only the same board keeps remembered paths
  // the new record also has `identity`
  ```
  The thrown message makes `requestBoardTrust` reload. The rebuild then ends the old record and the first-trust dialog opens.
  - New, the one entry check before code from a folder is loaded or started:
  ```ts
  /** Rebuild when the folder no longer holds the board of its trust record. Never call it inside the queue. */
  async recheckBoardAt(boardRoot: string): Promise<void> {
      await this.ready();
      const root = BoardRoot.from(boardRoot);
      const record = this.grants.find((entry) => BoardRoot.from(entry.root).equals(root));
      if (!record) return; // bundled or not trusted
      const manifest = await readBoardManifest(root);
      if (manifest ? sameBoardTrustIdentity(record.identity, boardTrustIdentity(manifest))
          : BoardGrant.same(this.getGrantFromSnapshot(boardRoot), BoardGrant.NONE)) return;
      await this.refresh();
  }
  ```
  Do not put this into `getGrant`: `rebuild` notifies listeners that call `getGrant` inside the queue, and the queue is not
  reentrant.
  - New move operation:
  ```ts
  async moveTrust(fromRoot: string, toRoot: string): Promise<string[]> {
      return this.change(async () => {
          // both must be absolute strings
          const from = BoardRoot.from(fromRoot), to = BoardRoot.from(toRoot);
          const record = this.grants.find(({ root }) => BoardRoot.from(root).equals(from));
          const others = this.grants.filter(({ root }) => !BoardRoot.from(root).equals(from) && !BoardRoot.from(root).equals(to));
          if (!record && others.length === this.grants.length) return [...this.paths];
          const next = record ? [...others, { ...record, root: to.path }] : others; // a record at the target is replaced
          await this.saveGrants(next);
          this.grants = next;
          this.paths = next.map(({ root }) => root);
          if (!from.equals(to)) this.dropFromSnapshot(from);
          const applied = this.publish(await this.rebuild());
          applied.catch((): undefined => undefined);
          await this.notifyBoardAccessChanged([from.path, to.path]);
          await applied;
          return [...this.paths];
      });
  }
  ```

- [x] **5. Entry checks** (`await boardTrustService.recheckBoardAt(root)`, then the existing permission check):
  - `src/main/board-protocol-service.ts`, `serveBoardFile`: after `hostToRoot.get(host)`, before `getGrant`. Then add
    `if (!grant) return new Response("Not found", { status: 404 });` (today an untrusted root is still served). A frame is only
    created for a permitted board, and bundled boards have a grant.
  - `src/main/module-service-supervisor.ts`, `start`: after `awaitTrustReady()`, **before** `requireRecord`.
  - `src/main/board-host/rpc/events.ts`, `RunnerChannel.start`: before `allows(entry.root, "execute")`.
  - `src/main/board-host/BoardBrowserSessions.ts`, `readScript`: before `getGrantFromSnapshot`.

- [x] **6. `src/main/board-manifest-reader.ts`**: do not cache a failed read.
  ```ts
  const manifest = await entry.manifest;
  if (!manifest) { if (cache.get(root.key) === entry) cache.delete(root.key); return null; }
  return structuredClone(manifest);
  ```

- [x] **7. Rename**
  - `src/ipc/contracts/boards.ts`: `moveBoardTrust: (fromRoot: string, toRoot: string) => Promise<string[]>;` and
    `boardTimeoutExemptions.moveBoardTrust: "Trust queue, persistence, rebuild, and notification are not request-bounded."`.
  - `src/ipc/main/board-handlers.ts`: `moveBoardTrust: async (_event, from: string, to: string) => boardTrustService.moveTrust(from, to)`.
  - `src/renderer/api/boards/board-registry.ts`:
  ```ts
  /** Carry a renamed board's trust record to its new root. Grants nothing. */
  async move(fromRoot: string, toRoot: string): Promise<void> {
      await api.moveBoardTrust(fromRoot, toRoot);
      await this.pullAfterMutation();
  }
  ```
  - `src/renderer/api/boards/board-lifecycle.ts`, `rename`:
  ```ts
  // before
  const wasTrusted = boardRegistry.isTrusted(boardRoot);
  ...
  if (wasTrusted) {
      await boardRegistry.untrust(boardRoot);
      await boardRegistry.trust(newRoot);
  }
  // after
  await boardRegistry.move(boardRoot, newRoot); // also drops a stale record at the new path
  ```
  Keep `editorCategories.moveBoardRef` before it. `move` adds no key to `requestedUntrustKeys`, so `removedHere` stays empty and
  no pin is pruned. The module service is already stopped before the folder moves; the rebuild drops the old root's service
  record, file picks, watches and browser sessions.
  - A case-only rename returns early (`BoardRoot` keys are equal). No change.
  - If `move` fails after the folder was renamed, `rename` rejects. The record stays at the old path with its identity, and the
    board at the new path is untrusted. No permission moves to another board. No rollback.
  - No other caller does untrust and then trust for a board.

## Concerns

- **Editing `name` or `author` ends trust.** A new board is stamped with the folder name and often an empty `author`. An agent or
  author who fills them in later is asked again, and remembered paths are gone. Git publishing can also lead to such an edit.
  The design asks for this. The guides must say it.
- **A service or page that is already loaded** runs the old board's code until a rebuild. Its files on disk are already the new
  board's, so it cannot load or start them: the four entry checks compare first.
- **A swap while the first-trust dialog is open** that keeps the same permissions and uses is trusted under the new name. The
  window is the life of the dialog. Closing it needs a new IPC argument; not planned.
- **Jobs a busy board started** are not changed by this task when its trust ends.
- **Out of scope:** board storage (`board-storage/`) and the `board://` origin data are keyed by path only, so a later trusted
  board at the same path reads them. Unregister does not clear them either. Add a backlog line.
- **Two boards with no `author` and no `name`** have the same identity.

## Acceptance criteria

- Renaming a board with a pending wider manifest grants nothing new, and its remembered paths stay.
- A different board at a path that was trusted before is asked about like a new board.
- A record without an identity takes the board that is there, without a question.
- A record without an identity whose folder is gone while its drive is there is asked about.
- An unchanged board is not asked about, also after its folder was away. Its record keeps permissions, uses and paths.
- A folder whose manifest cannot be read runs with no permissions, and its record is not changed.

## Tests

- `integration-test/tests/boards/permissions/identity/board-identity.test.mjs` — the seven tests in the table above
  (`requires: ["launch"]`).
- `integration-test/tests/boards/helpers.mjs` — trust-file and remembered-path helpers, now shared with
  `permission-change.test.mjs`. **`permission-change.test.mjs` has not been run since it imports them.** `run.mjs --list` loads
  both modules.
- Not covered by a UI test: the four entry checks other than the page mount, and the move failure.
- Check by hand after the change: these existing modules rename boards or rewrite manifests, and have not been run:
  `boards/lifecycle`, `boards/info`, `boards/permissions`.
- `npm run typecheck`, `npm run lint`, and a live check: rename a trusted board, then edit the `name` of a throwaway board.

## Documents to update at completion

- `assets/guides/boards/trust-and-permissions.md`, "Board trust gate": trust belongs to the folder path **and** the board's
  `author` and `name`; another board at the path is asked about; a folder without a readable manifest has no permissions; a
  rename in Persephone keeps trust and leaves a pending change pending; an update that renames the board asks again.
- `assets/guides/agents/boards/permissions.md`: changing `name` or `author` of a trusted board ends its trust and drops
  remembered paths. Set them before testing, or answer the Trust dialog again for a board you are building.
- `assets/guides/boards/getting-started.md`, "Rename a locally-created board": a rename in the file system asks for trust
  again; `app.boards.renameBoard` keeps it.
- `assets/guides/whats-new.md`, Bug Fixes of the upcoming version: "**Board trust follows the board.** A rename no longer
  accepts a pending permission change or forgets remembered files, and a different board put into a trusted folder is asked
  about."
- `doc/architecture/boards.md`, the trust paragraphs: the identity rule, the no-manifest rule, the move, the entry check.
- Key-files rows of `board-trust-service.ts`, `board-trust-store.ts`, `board-trust-snapshot-builder.ts`.

## Files that need no change

- `request-board-trust.ts`: the existing reload, dialogs and "changed while open" retry cover every case.
- `board-scaffold.ts`: it stamps the manifest and then calls `trust`, which stores the identity.
- `board-install.ts`, `board-git-install.ts`, `board-checkout.ts`, `board-publish.ts`, `board-release.ts`,
  `board-git-adoption.ts`: the rebuild compares whatever they leave.
- `BoardEditorView.ts`, `BoardSecondaryView.ts`, `UntrustedBoardView.ts`, `BoardFrameSession.ts`: they already react to a board
  leaving the snapshot.
- `board-file-access.ts`, `capability-registry.ts`, `capability-router.ts`, `board-pipe-service.ts`,
  `permission-policy-service.ts`, `board-trust-subscribers.ts`, `board-bundled-replacement.ts`: they read the snapshot.
- `editor-categories.ts`, i18n catalogs, `BOARD_BRIDGE_VERSION` (no bridge change).

## Files changed

| File | Change |
|---|---|
| `src/shared/board/board-stable-identity.ts` | Trust identity and its comparison |
| `src/main/board-trust-store.ts` | `identity` field, validation |
| `src/main/board-trust-snapshot-builder.ts` | Match identities, filter ended roots, no manifest means no permissions |
| `src/main/board-trust-service.ts` | Rebuild order, folder-gone check, `setTrust`, `recheckBoardAt`, `moveTrust` |
| `src/main/board-manifest-reader.ts` | No cached failures |
| `src/main/board-protocol-service.ts` | Recheck, 404 without a grant |
| `src/main/module-service-supervisor.ts` | Recheck before start |
| `src/main/board-host/rpc/events.ts` | Recheck before a program or script start |
| `src/main/board-host/BoardBrowserSessions.ts` | Recheck before reading a site script |
| `src/ipc/contracts/boards.ts`, `src/ipc/main/board-handlers.ts` | `moveBoardTrust` |
| `src/renderer/api/boards/board-registry.ts` | `move` |
| `src/renderer/api/boards/board-lifecycle.ts` | Rename uses `move` |

## Result

- Implemented as planned, with these differences. `recheckBoardAt` compares against what the last rebuild read
  (`unreadableRoots`) and runs serially per root, so callers continue in arrival order. All four runner events
  recheck through one helper, so stdin cannot overtake a start.
- `board://` 404 without a grant: only the board frame loads these URLs, and it mounts only for a root in the
  snapshot. Dialog and pipe routes are handled earlier. Screenshots come from catalog URLs.
- Recheck cost: about 0.13 ms per file (stat and clone).
- Tests run: `boards/permissions/identity` 8 passed, 0 skipped; "permission change:" 7 passed, 0 skipped.
