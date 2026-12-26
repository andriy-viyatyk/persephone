# US-2668: A short value for guides, and capability paths that end

Epic: [EPIC-291](../../epics/EPIC-291.md). Review findings H2 and S3 of
[ai-vision review 2026-12-26](../../reviews/ai-vision-review-2026-12-26.md).

## Goal

Reading `guides` or a guide folder gives a short list of names, `guides.tree()` gives every page without a cut, a pinned
capability provider has no second `providers`, every printed capability path can be used, and the descriptor size report
finishes without its node limit.

## Background

| Part | Owner today |
|---|---|
| `guides`, `guides.<folder>`, `guides.<page>` | `GuidesNode`, `GuideFolderNode`, `GuidePageNode` in `src/main/mcp/ai-vision/guides.ts`; `createMainGuidesNode` in `main-root.ts` |
| The value of `guides` / a folder | `summarize` → `projectTree` / `projectNodes` (the whole subtree with `title`, `summary`, `audience`, `call`, `open`, …) |
| Names written into paths | `childSegment`, `callPath`, `isIdentifier` in `guides.ts`; a copy in `src/renderer/scripting/api-wrapper/editor-guide-help.ts`; `.${method.name}` in `capabilities.ts`; `encodePath` in `src/test-host/app-proxy.ts` |
| `capabilities` tree | `AgentCapabilitiesNode` → `CapabilityNode` → `CapabilityProvidersNode` in `src/renderer/scripting/ai-vision/namespaces/capabilities.ts` |
| Non-identifier method names | only `mergeCapabilityDeclarations` (`src/shared/capability-contract.ts`) makes them, from `serviceInterfaces` |
| Size report | `qa/tools/descriptor-report.mjs` |

Path helpers of `ai-vision` 2.0.0: it exports `parsePath`, `formatPath` and `joinChildPath`. It does not export its
identifier rule (`IDENTIFIER` in `node-access.js`), and `formatPath` writes a `member` segment with a dot whatever the
name is. So Persephone needs one function of its own that chooses between the dot and the brackets.

Users of the value of `guides` today: agents over `call`, and boards through `persephone.call("guides")`
(`board-host/rpc/main-owned-call.ts` returns the value). Nothing else reads it: scripts are refused (`app.call`), the
About page and the MCP resources use the guide index directly (`getTree`), no UI test and no QA tool reads the value,
`src/test-host` has no code for it, and the bundled boards do not call it. The server instructions
(`src/main/mcp/manifest.ts`) only name `guides.$help`.

## Reproduction (dev app, 2026-12-26)

### H2

| Read | Value | Whole answer | Cut |
|---|---|---|---|
| `guides` | 19,925 | 22,394 | yes (`"…": "2 more fields"`) |
| `guides.agents` | 19,952 | 25,051 | yes |
| `guides.scripting` | 9,526 | | no |
| `guides.agents.boards` | 9,483 | | no |
| `guides.editors` | 8,401 | 11,360 | no |
| `guides.boards` | 6,590 | | no |

Cause: `summarize` returns the whole subtree. The hint below already lists every child with title and summary.

Other nodes (268 nodes walked with a browser page, a board, a log view, a grid, an explorer panel and two panels open):
**only guide nodes have a value over 2,000 characters.** The largest other values are `main.runtime` 897,
`capabilities["content.view"].providers` 725 and a page summary 720. So there is no other node with this defect.

### S3

Temporary board with `serviceInterfaces: agent.session` and one `call` method `test.tmp.echo.echo`.

| Call | Result today |
|---|---|
| `capabilities["test.tmp.echo"].providers["<name>"]` | lists `.providers` again, as member and child |
| `…providers["<name>"].providers["<name>"].providers["<name>"].echo` with args | works, without end |
| `helpSearch("pin one provider")` | hits for every `providers` collection, repeated through the pinned nodes |
| `capabilities["agent.session"]` hint | child `capabilities["agent.session"].list-sessions`, member `list-sessions()` |
| `capabilities["agent.session"].list-sessions.$describe` | `Invalid path: Expected "." or end of path, found "-" … use capabilities["agent.session"]["list-sessions"]` |
| `capabilities["agent.session"]["list-sessions"]` | method description (`channel: not callable by agents`) |
| the same with `args: []` | `Nothing was called: a name in brackets is only read.` |
| `capabilities["agent.session"].describe` with `args: []` (a channel with an identifier name) | `Error [permission-denied]: … is a channel and cannot be called by agents` |
| a manifest `methods: { "list-sessions": … }` | the declaration is rejected (`Invalid method name`); the capability is not registered |

**No capability method with a non-identifier name can be called by an agent, with or without a path for it.** New
declarations must match `[A-Za-z][A-Za-z0-9_]*` (`normalizeCapabilityDeclarations`). Other names come only from
`serviceInterfaces` (`openTypes` and the legacy v1 types), and `mergeCapabilityDeclarations` gives all of those
`kind: "channel"`, which `CapabilityNode.invoke` refuses. So the defect is only the printed path. The `.call` node or an
`invoke(name, …)` method of the epic's sentence would have nothing to call and is **not** built.

### S3, the size report

| State of the app | `visited` |
|---|---|
| no grouped pages | 282 |
| two grouped text pages | **900 (the limit)**; 586 of the paths are `page.grouped.grouped.grouped…` |
| two grouped pages, `.grouped` skipped by the tool | 302, 0 errors |

The review's explanation is wrong: the report never reaches a pinned provider, because `outOfScope` skips
`.providers[`. The endless walk is the `.grouped` child: a grouped page lists its partner, which lists it again. The
two errors of the review fit `capabilities["agent.session"].list-sessions` (seen here) and the refused
`window.screen.recording` while a private page is visible (seen here; US-2667 stops `$describe` from being refused).

## Design

### A. The value of `guides` and of a guide folder

Names only. The hint below keeps titles and summaries; the value lets an agent with `hints: "never"` go on.

`guides` (about 575 characters, was 19,925):

```json
{
  "kind": "Guides",
  "folders": ["agents", "boards", "editors", "formats", "installed-boards", "mcp-setup", "screens", "scripting", "tabs-and-navigation"],
  "pages": ["agent-tools", "catalog-repositories", "desktop-integration", "encryption", "getting-started", "index", "mneme", "shortcuts", "site-extensions", "whats-new"],
  "read": "guides[\"<folder>/<page>\"] or guides[\"<page>\"] reads a page. guides.search(query) finds by text; guides.tree() lists every page with its title."
}
```

A folder (`guides.agents` about 780, `guides.editors` about 490):

```json
{
  "kind": "GuideFolder",
  "path": "editors",
  "folders": ["browser"],
  "pages": ["archive", "board", "…"],
  "read": "guides[\"editors/<name>\"] reads one. guides.tree(\"editors\") lists every page below with its title."
}
```

`folders` is left out when there are none. (The sample arrays are printed on one line here; the answer prints one name
per line, which the sizes include.)

### B. `guides.tree(folder?)`

One method, on `guides` only. It returns `{ "<path>": "<title>" }` for every page, or for every page below `folder`
(`"agents"`, `"agents/boards"`); keys are always full paths, so `guides["<key>"]` reads the page. An unknown folder
gives the existing "Guide path … was not found" error.

It is not on the folder nodes: there a member name would hide a guide page of the same name (a board may ship
`tree.md`), and `guides.tree("agents")` says the same. No shipped root page is named `tree`.

Sizes with 148 shipped pages (indent 2, default `maxLength` 20,000):

| Form | All pages | `agents` |
|---|---|---|
| objects `{path, title, summary}` | 31,069 (cut) | 14,281 |
| lines `path — title: summary` | 23,817 (cut) | 11,439 |
| map path → summary | 19,691 (at the limit) | 9,224 |
| **map path → title (chosen)** | **8,828** | **4,340** |

Summaries cannot fit for the whole corpus. They stay in each folder's hint and in `guides.search`. `call`, `open`,
`audience` and `editorId` are dropped: the first two follow from the key, the others are not for an agent.

All paths that work today keep working: `guides["editors/grid"]`, `guides.agents.boards`, `guides.search`,
`guides.whatsNew`, `<page>.layout`, `<page>.$help`.

### C. A pinned provider has no `providers`

For a pinned node, `providers` is not listed (member, child, help), and a path that still uses it gets:

```
Provider "text-to-speech" is already pinned, so it has no ".providers". Drop the second ".providers[…]" and call the method on this path; capabilities["speech.synthesize"].providers["<name>"] pins another one.
```

How: the member stays declared but `hidden: true` (a hidden member resolves and appears in no list and in no
`helpSearch`), and the getter throws. Without the declaration the library would answer only `"providers" is not a member
of Capability`.

### D. A name that is not an identifier

`childSegment` writes `["list-sessions"]`. The member is also declared `hidden: true`, because the library builds the
path of a member hit in `helpSearch` as `<node>.list-sessions()` and offers no way to write brackets there. The live
child (with brackets, and the summary "channel: not callable by agents") stays, so the name is still listed, searched
and readable. Identifier names are unchanged.

Both designs (C and D) were run against the installed library with a model of the node: the double path gives the
thrown message, `$help` and `helpSearch` of the model print `["list-sessions"]` and never `.list-sessions` or a second
`providers[…]`.

`capabilityAgentBridgeTimeout`, `ai-vision-call-policy.ts` and the call log need **no change**: no new path form calls
anything.

### E. One owner for a name in a path

New `src/shared/ai-vision-path.ts`:

```ts
import { formatPath } from "ai-vision";

const PATH_IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** True when a path can write `name` after a dot, and so call it. */
export function isPathIdentifier(name: string): boolean {
    return PATH_IDENTIFIER.test(name);
}

/** The child segment for a name that a board, a user or a file chose: `.name`, else `["name"]`. */
export function childSegment(name: string): string {
    return isPathIdentifier(name) ? `.${name}` : formatPath([{ type: "index", key: name }]);
}
```

`guideCallPath` (two copies today) moves to `src/shared/guides/guide-links.ts`, next to `guideUrl`:

```ts
/** The `call` path that reads a guide page or folder. */
export function guideCallPath(path: string): string {
    return path.split("/").every(isPathIdentifier)
        ? `guides.${path.split("/").join(".")}`
        : `guides[${JSON.stringify(path)}]`;
}
```

| Copy | Decision |
|---|---|
| `guides.ts` `childSegment`, `callPath`, `isIdentifier` | move |
| `editor-guide-help.ts` `guideCallPath`, `isIdentifier` | move |
| `capabilities.ts` `.${method.name}` | use `childSegment` |
| `test-host/app-proxy.ts` | use `isPathIdentifier` (test-host already imports `../shared/*.js`); `encodePath` keeps its own grammar (numeric keys as `[n]`, reserved `then` / `$help`) |
| `preload-webview/webmcp-bridge.ts` `safeName` | stays: a key in a signature text, not a path, in code that runs serialized in the page world and can import nothing |
| `capabilities["<id>"]`, `providers["<name>"]`, `pages["<id>"]`, panel ids | stay: always brackets on purpose; changing them would change printed paths |
| `page-panels.ts` aliases, `main-services.ts` member names | stay: fixed identifiers |
| `.app` and WebMCP member names | stay: the library writes them (WebMCP names are already made identifiers) |

### F. The size report

The tool changes only; `pages[i].grouped` is a real relation and stays in the app (`helpSearch` already stops there,
through the page's `identity`).

## Implementation plan

Write the UI tests first and see them fail.

### 1. `src/shared/ai-vision-path.ts` (new) and `src/shared/guides/guide-links.ts`

The code of design E.

### 2. `src/main/mcp/ai-vision/guides.ts`

- Delete `childSegment`, `callPath`, `isIdentifier`, `projectTree`, `projectNodes`, `projectNode` and the types
  `GuideTreeFolder`/`GuideTreePage` casts. Import `childSegment` from `../../../shared/ai-vision-path` and
  `guideCallPath`, `guideUrl` from `../../../shared/guides/guide-links` (delete the local `guideUrl`). In `search` use
  `guideCallPath(hit.pagePath)`; in `toChildren` use `childSegment(node.name)`.
- `GUIDES_MEMBERS`: add after `search`:

```ts
{ name: "tree", kind: "method", signature: "tree(folder?)", summary: "Every page as path → title, of all guides or of one folder such as \"agents/boards\"." },
```

- Add:

```ts
const TREE_ARGUMENTS = [stringRule("folder", 'guides.tree("editors")', { required: false })] as const;

// in GuidesNode
async tree(...args: unknown[]) {
    const [folder] = validateCallArguments("guides.tree", args, TREE_ARGUMENTS, { maxArgs: 1 });
    let nodes = await this.index.getTree();
    if (folder !== undefined) {
        const found = findFolder(nodes, folder);
        if (!found) throw guideNotFound(folder);
        nodes = found.children;
    }
    return Object.fromEntries(pagesBelow(nodes).map(page => [page.path, page.title]));
}

function pagesBelow(nodes: readonly GuideTreeNode[]): readonly GuideTreePage[] {
    return nodes.flatMap(node => node.kind === "page" ? [node] : pagesBelow(node.children));
}

/** The value of `guides` (no path) and of a folder: names only; titles and summaries are in the hint. */
function folderValue(path: string | undefined, nodes: readonly GuideTreeNode[]) {
    const names = (kind: GuideTreeNode["kind"]) => nodes.filter(node => node.kind === kind).map(node => node.name);
    const folders = names("folder");
    return {
        kind: path === undefined ? "Guides" : "GuideFolder",
        ...(path === undefined ? {} : { path }),
        ...(folders.length ? { folders } : {}),
        pages: names("page"),
        read: path === undefined
            ? 'guides["<folder>/<page>"] or guides["<page>"] reads a page. guides.search(query) finds by text; guides.tree() lists every page with its title.'
            : `guides["${path}/<name>"] reads one. guides.tree(${JSON.stringify(path)}) lists every page below with its title.`,
    };
}
```

- `GuidesNode.aiVision`: `summarize: async () => folderValue(undefined, await this.index.getTree())`;
  `GuideFolderNode.aiVision`: `summarize: async () => folderValue(this.path, await this.getChildren())`.
- `GuidesNode.aiVision.summary`: change `open its "open" URL` to `open its guide URL`. `help`:
  `Search hits carry "call" (the path that reads the page) and "open" (its guide URL). A tree() key is a page path: guides["<key>"] reads it, persephone-guide://<key> shows it.`
- `GuidesNode.aiVision.provide` already skips member names, so `tree` needs no change there.

### 3. `src/renderer/scripting/api-wrapper/editor-guide-help.ts`

Delete the local `guideCallPath` and `isIdentifier`; import `guideCallPath` with `guideUrl`.

### 4. `src/renderer/scripting/ai-vision/namespaces/capabilities.ts`

```ts
import { childSegment, isPathIdentifier } from "../../../../shared/ai-vision-path";

// methodMembers()
return Object.entries(this.selected.methods).map(([name, method]) => ({
    name,
    kind: "method" as const,
    // ai-vision writes a member into a path after a dot; such a name is listed as a live child only.
    ...(isPathIdentifier(name) ? {} : { hidden: true }),
    …
}));

// children()
return [
    ...this.methodMembers().map((method) => ({ segment: childSegment(method.name), kind: …, summary: method.summary })),
    ...(this.pinnedProvider === undefined
        ? [{ segment: ".providers", kind: "CapabilityProviders", summary: "Pin one provider for a call." }]
        : []),
];

// before
get providers(): CapabilityProvidersNode {
    return new CapabilityProvidersNode(this.id, this.eligible);
}
// after
get providers(): CapabilityProvidersNode {
    if (this.pinnedProvider !== undefined) {
        throw new Error(`Provider ${JSON.stringify(this.pinnedProvider)} is already pinned, so it has no ".providers". `
            + `Drop the second ".providers[…]" and call the method on this path; `
            + `capabilities[${JSON.stringify(this.id)}].providers["<name>"] pins another one.`);
    }
    return new CapabilityProvidersNode(this.id, this.eligible);
}

// aiVision.members
members: this.methodMembers().concat({ name: "providers", kind: "property",
    ...(this.pinnedProvider === undefined ? { node: true } : { hidden: true }),
    summary: "Pin one eligible provider for a call; preferences are unchanged." }),
```

In `help()` of a pinned node, append ` Pinned for this call; preferences are unchanged.` (the hint no longer says it
through the member).

### 5. `src/test-host/app-proxy.ts`

Replace the three `/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(…)` with `isPathIdentifier(…)` from `../shared/ai-vision-path.js`.

### 6. `qa/tools/descriptor-report.mjs`

```js
// before
const outOfScope = path => /\.app(\.|\[|$)/.test(path) || /\.providers\[/.test(path);
// after: a grouped page lists its partner again, without end
const outOfScope = path => /\.app(\.|\[|$)/.test(path) || /\.providers\[/.test(path) || /\.grouped(?=\.|\[|$)/.test(path);
```

After the walk, make the limit and the errors loud:

```js
const notWalked = queue.length;
if (notWalked) console.error(`STOPPED at ${MAX_NODES} nodes with ${notWalked} paths left, such as ${queue.slice(0, 3).join(" , ")}`);
for (const error of errors) console.error(error);
if (notWalked || errors.length) process.exitCode = 1;
```

Add `notWalked` to the report JSON and to the header comment (grouped pages are out of scope). Node members keep
`path + "." + name`: no node member has a name that needs brackets.

### 7. Texts and documents

| File | Change |
|---|---|
| `assets/guides/agents/boards/files-and-app-access.md` (`persephone.call`) | `guides` gives names; `guides.tree()` (`persephone.call("guides.tree", { args: [] })`) every path with its title; `guides.search` |
| `assets/guides/agents/capabilities/errors-agent-calls-examples.md` (Agent calls) | a pinned provider has no `providers`; a channel name with a hyphen is printed `["list-sessions"]` and listed as a child only |
| `assets/guides/agents/capabilities/client-and-wire.md` (MCP call tree) | `providers` collection on the unpinned node |
| `assets/guides/whats-new.md`, 5.0.27 Improvements | two lines: guides value and `guides.tree()`; capability paths (read again directly before the edit) |
| `doc/architecture/scripting/agent-nodes.md` (`guides` root) | value of the root and folders, `tree()` |
| `doc/architecture/capabilities.md` (path tree) | `providers` only on the unpinned node, brackets for other names |
| `doc/architecture/key-files/automation-mcp.md` | row for `src/shared/ai-vision-path.ts` |

### 8. UI tests

**A. `integration-test/tests/tools/guides/guides.test.mjs`** (add; read the raw reply as
`core/mcp/unknown-options.test.mjs` does, because `ctx.call` has no length limit; `LIMIT = { maxLength: 20000 }`; the
blocks are in `reply._meta["persephone/blocks"]`):

| Test name | Steps | Without the fix |
|---|---|---|
| `guides value: a short list of names, not the tree` | `rawCall("guides", undefined, LIMIT)`: no `truncated` block, body under 1,500 characters, `folders` has `editors`, `pages` has `index`, `read` has `guides.tree()`; the same for `guides.editors`: `pages` has `grid`, `read` has `guides.tree("editors")`; `guides["editors/grid"]` reads text | fails: cut, no `folders` |
| `guides tree: every page within the default length` | `rawCall("guides.tree", [], LIMIT)`: no `truncated` block; keys include `agents/boards/bridge` and `editors/grid`, each value a non-empty string; more than 100 keys. `rawCall("guides.tree", ["agents/boards"], LIMIT)`: every key starts with `agents/boards/`; read `guides[<first key>]`. `expect.rejects` of `guides.tree` `["nope"]` with `was not found` | fails: `tree` is read as a guide path |

**B. Fixture** `integration-test/fixtures/boards/capability-paths/` (new):
`board-manifest.json` (name `Capability Paths`, `minBridgeVersion` `1.51.0`, `permissions.service`,
`service: "scripts/service.mjs"`, `serviceInterfaces: [{ "id": "agent.session", "version": 1, "title": "Capability
Paths" }]`, `capabilities`: `test.paths.echo` with one `call` method `echo(value: string)`), and `scripts/service.mjs`
(`persephone.capabilities.handle("test.paths.echo", "echo", async ([value]) => ({ value }));` and
`persephone.service.onChannel((channel) => channel.close());`).

**C. New** `integration-test/tests/capabilities/providers/paths.test.mjs` (trust with `trustFixtureBoard`, remove with
`untrustBoard`; wait until `capabilities.$help` holds `test.paths.echo`):

| Test name | Steps | Without the fix |
|---|---|---|
| `capability paths: a pinned provider has no second providers` | `pinned = 'capabilities["test.paths.echo"].providers["Capability Paths"]'`; `ctx.call(pinned + ".$describe")`: no member `providers`, no child path ending in `.providers`; `ctx.call(pinned + ".echo", ["x"])` → `{ value: "x" }`; `expect.rejects` of `pinned + '.providers["Capability Paths"].echo'` with message `already pinned`; `helpSearch` `["pin provider echo", 40]` (the result is the array of hits): no hit path has two `.providers[` | fails: the double path returns the value |
| `capability paths: a name with a hyphen is printed in brackets` | `$describe` of `capabilities["agent.session"]`: one child path is `capabilities["agent.session"]["list-sessions"]`, and `<child>.$describe` answers for every child; `helpSearch` `["list-sessions", 20]`: no path has `.list-sessions`; `ctx.call('capabilities["agent.session"]["list-sessions"]')` has a summary with `channel` | fails: the child path does not parse |

Run:

```
npm run test:ui -- --area tools/guides --test "guides value" --with virtual-desktop --desktop 2
npm run test:ui -- --area tools/guides --test "guides tree" --with virtual-desktop --desktop 2
npm run test:ui -- --area capabilities/providers --test "capability paths" --with virtual-desktop --desktop 2
```

No existing test asserts the old behaviour. Run by name as guards: `guides page reads equal` (`tools/guides`),
`capability discovery lists` and `capability call reaches` (`boards/extensions`), `speech synthesis discovery`
(`capabilities/providers`).

### 9. Checks

`npm run typecheck`, `npm run lint`, `npm run guides:check`. Size report against the dev app with two grouped pages:
`MCP_URL=http://127.0.0.1:7965/mcp node qa/tools/descriptor-report.mjs <scratch>/report` must end without `STOPPED` and
without errors. A guide question of `qa/surfaces/guide-questions.md` or the section E questions of
`descriptor-comprehension.md` runs at completion (the `guides` text changes).

## Concerns

| # | Concern | Decision |
|---|---|---|
| 1 | The epic says a method name in brackets "gets a path that can be called". | Such names are only channels, which agents may not call. Print the path correctly and add no call form. The epic sentence should say that. |
| 2 | A board that reads the tree with `persephone.call("guides")` now gets names only. | Accept: no bundled or catalog board does. `persephone.call("guides.tree", { args: [] })` is the replacement; say it in What's New. No `BOARD_BRIDGE_VERSION` bump: `window.persephone` does not change. |
| 3 | `tree()` has no summaries. | They do not fit (table in design B). Hint and `guides.search` have them. |
| 4 | Installed boards add pages to the tree. | About 330 pages fit in 20,000; `tree(folder)` is the way below that. A cut is announced by the call. |
| 5 | The value repeats the names of the hint. | Accept: without names a `hints: "never"` caller has nothing to go on. |
| 6 | Calling `…["list-sessions"]` with `args` answers the library's `Nothing was called: a name in brackets is only read.`, without the word "channel". | Accept: the member summary says it; changing the text needs the library. |
| 7 | A guide page of an installed board named `tree`. | Not affected: `tree` is a member of the root only. |
| 8 | `page.grouped.grouped…` stays an endless path in the app. | A real relation, not a copy of a node's own list. Only the report tool skips it. |

## Other findings (not this defect, not changed here)

- `guides.agents["ai-vision"]` is 20,121 characters, so the default read is cut by 121 (announced as truncated).
  `agents/board-review` (18,177) is near the limit. A small trim of the guide would fix the first.
- `helpSearch` lists one member several times (line, `$help`, pinned copies): review finding S4, library code.
- `helpSearch` hit paths of members are built by the library with a dot; a future descriptor with a non-identifier
  member name must hide it as here, or the library must write brackets.

## Acceptance criteria

- [x] `guides` and a guide folder answer with names only, under 1,500 characters, never cut.
- [x] `guides.tree()` and `guides.tree(folder)` list every page as path → title, not cut with the shipped corpus.
- [x] `guides["a/b"]`, `guides.a.b`, `guides.search`, `whatsNew`, `layout` work as before.
- [x] A pinned provider lists no `providers`; the old longer path says to drop the second `.providers`.
- [x] No printed capability path (hint, `$help`, `$describe`, `helpSearch`) writes a non-identifier name after a dot.
- [x] One module chooses between dot and brackets; the two copies of `guideCallPath` are one.
- [x] `descriptor-report` ends without its limit with grouped pages open, and fails loudly if it ever stops.
- [x] New UI tests seen failing, then passing; typecheck, lint and `guides:check` pass.

## Implementation record (2026-12-26)

Implemented as designed. One correction in the test steps: `helpSearch` answers with the array of hits, not `{ hits }`.

| Test | Before the change | After |
|---|---|---|
| `guides value: a short list of names, not the tree` | failed: the answer is cut | passed |
| `guides tree: every page within the default length` | failed: `tree` is read as a guide path | passed |
| `capability paths: a pinned provider has no second providers` | failed: `providers` is listed | passed |
| `capability paths: a name with a hyphen is printed in brackets` | failed: the child path has a dot | passed |

Guards, all passed with 0 skipped: `guides page reads equal`, `capability discovery lists`, `capability call reaches`,
`speech synthesis discovery`.

`typecheck` and `guides:check` pass. In `lint`, the one `docs-check` finding is a line of US-2666 in
`doc/architecture/key-files/shared-build.md`; the checks after it were run one by one and pass.

Sizes over `call` in the dev app (characters):

| Read | Value before | Value after | First read before | First read after |
|---|---|---|---|---|
| `guides` | 19,925 (cut) | 575 | 22,394 | 3,144 |
| `guides.agents` | 19,952 (cut) | 789 | 25,051 | 5,887 |
| `guides.editors` | 8,401 | 501 | 11,360 | 3,504 |

`guides.tree()` is 8,980 and `guides.tree("agents")` 4,399, both not cut.

Size report with two grouped pages and a browser page: `visited` 305, 0 errors, nothing left to walk; 64 kinds,
602 members, `membersPlusBody` 71,024.

Not verified: `persephone.call("guides.tree", { args: [] })` from a board (the board bridge passes `args` to the
same resolver). The guide question of the completion step is still to run.

## Files changed

| File | Change |
|---|---|
| `src/shared/ai-vision-path.ts` | new: `isPathIdentifier`, `childSegment` |
| `src/shared/guides/guide-links.ts` | `guideCallPath` |
| `src/main/mcp/ai-vision/guides.ts` | names-only value, `tree(folder?)`, shared helpers |
| `src/renderer/scripting/api-wrapper/editor-guide-help.ts` | uses `guideCallPath` |
| `src/renderer/scripting/ai-vision/namespaces/capabilities.ts` | pinned node, bracket names |
| `src/test-host/app-proxy.ts` | uses `isPathIdentifier` |
| `qa/tools/descriptor-report.mjs` | skips `.grouped`, loud limit and errors |
| `assets/guides/…`, `doc/architecture/…` | section 7 |
| `integration-test/tests/tools/guides/guides.test.mjs`, `tests/capabilities/providers/paths.test.mjs`, `fixtures/boards/capability-paths/` | tests |

## Files that need no change

- `src/main/mcp/tools/call-tools.ts` (`capabilityAgentBridgeTimeout`), `src/shared/ai-vision-call-policy.ts`, the call log
- `src/shared/capability-contract.ts`, `src/main/capability/*`, `src/renderer/api/*` capability client
- `src/shared/guides/index.ts`, `src/renderer/guides/*`, `src/main/mcp/server-factory.ts`, `src/main/mcp/manifest.ts`
- `src/main/board-host/rpc/main-owned-call.ts`, `app-wrapper`, `src/preload-webview/webmcp-bridge.ts`
- `src/renderer/scripting/api-wrapper/PageWrapper.ts` (`grouped`), `node_modules/ai-vision`
