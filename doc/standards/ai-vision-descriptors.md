# Writing ai-vision descriptors

The text an agent reads through `call` is its whole map of Persephone: member lines, `$help` bodies, node summaries,
the root overview, the `call` tool description and the MCP server instructions. Every character is paid for by every
agent that reads it. This standard keeps that text short and correct. Applied to the whole tree, it halved the text
without removing a member; follow it in every change that adds or edits descriptor text, so the text does not grow
back.

Applies to: descriptors under `src/renderer/scripting/ai-vision/`, editor facades (`*Facade.ts`, `EditorFacadeBase.ts`),
dialog adapters, the main-process nodes (`src/main/mcp/`), `src/main/mcp/manifest.ts` (server instructions) and
`src/main/mcp/tools/call-tools.ts` (tool description). It does not apply to the guide corpus in `assets/guides/` or
to board and site models (`.app`), which their authors own; board authors get a short version of these rules in
`assets/guides/agents/ai-vision.md`.

## 1. What a sentence must earn

Write for a model that already knows Playwright, VS Code, Electron, Node and the DOM. Keep only what would surprise
it:

- Persephone-specific names: paths, members, option names, entry types, setting keys.
- Behaviour that differs from what such a model would guess: `openUrlInBrowserTab` returns before the document
  loads; a grid's `content` is a string; reading `grouped` creates a page; `logView.push` returns before the user
  answers.
- Trust, consent and data-loss rules.

Delete what it would guess: that `close()` closes, that `zoom(delta)` zooms, that a getter is read-only when it has no
setter, that clicking changes the UI.

## 2. One short sentence per member

A member line is the signature plus one sentence, about 100 characters after the signature. It says what the member
is for, not how it works.

- **Signatures keep parameter and option names and drop obvious types.** Drop `Promise<void>`, `: void` and
  primitive types (`: string`, `: number`, `: boolean`). Keep a type name only when it is explained; else print the
  option names or values, or drop it ([lint checks names and options](#9-the-lint-check)). Keep literal unions an agent
  must choose from (`'primary' | 'largest'`).
- **Detail goes to the member's own help.** Anything longer — option semantics, edge cases, return shapes, examples —
  goes in `IAiMember.help` (ai-vision 1.6), which `<path>.<member>.$help` returns and member lists never print.
- **A member explains its own options** in that help, not in the body of the node, which says only what many of its
  members take (`tabId`). Text that several members repeat is one constant in the source (`NAVIGATION_HELP`).
- **Return shapes are named, not spelled out.** Name the shape once, in the body of the node that owns it
  ("returns a page summary, see `pages.$help`") or in the help constant that its members share; never repeat a
  17-field object in three member lines.

Before → after (`window.ts`):

```ts
// Before: 300+ chars, the detail is in the member line
{ name: "moveToDisplay", kind: "method",
  signature: "moveToDisplay(target: number | 'primary' | 'largest' | 'smallest' | 'other', options?: { maximize?: boolean; fullscreen?: boolean }): Promise<IWindowMoveResult>",
  summary: "Center this window on a display; largest/smallest use DIP bounds area and other is relative to this window. A video already in fullscreen goes fullscreen again on the new display." },

// After: one sentence; the rest is one $help away
{ name: "moveToDisplay", kind: "method",
  signature: "moveToDisplay(target: number | 'primary' | 'largest' | 'smallest' | 'other', options?: { maximize, fullscreen })",
  summary: "Center this window on a display.",
  help: "largest/smallest compare DIP bounds area; other is the first display that is not this window's. A video already in fullscreen goes fullscreen again on the new display." },
```

## 3. One owner per fact

A fact lives on the node that owns the behaviour. Other nodes at most name the owner's path ("output to the user:
`pages.logView`"). The tool description, the server instructions and the root overview together carry one overview,
not three: the tool description says how `call` works, the server instructions say what Persephone is for and where to
start, and the root overview maps the top-level areas. No sentence appears in two of them.

Members shared by several hosts (the browser page facade, the board facade and `window.screen`) are declared once, in
`src/renderer/scripting/ai-vision/browser-automation-members.ts`. That file also holds the one statement of the locator
grammar. Each host's own text covers only its differences.

**Groups** (`IAiMember.group`, ai-vision 1.6) put member lines under titles:

- One list of groups owns the order and the titles. `member-groups.ts` sorts the rows by it and fails for a row
  without a known group.
- The shared members form three groups: read, act, wait. A shared group holds the same members on every host, because
  a later host prints only its names. A host with many members of its own adds groups around them.
- A title is printed where a member line would be, so it is words and never looks like an identifier. The title
  `automation (shared; …)` was read as a path (`window.screen.automation.snapshot`). The first shared title says that
  the members are called on the node itself.

**Unlisted duplicates.** Of two members that do the same, list one. Hide the other only when the listed one does
everything that it does. The hidden row (`hidden: true`) stays callable, its text names the listed member
("Not listed: use …"), and so does the body of the node. Two members that differ in a result or an error are both
listed, and their text says when to use which (`getText`, `innerText`).

## 4. What a body holds

A `$help` body holds only what member lines cannot:

- workflows that span several members ("`push` returns ids at once; poll `dialogResult(id)`");
- gotchas and surprising behaviour;
- the rules of the node (trust, coordinate space, what an index means).

A body never restates a member line, never names a source file, a task id, a test helper, an internal class or a
phase of past work, and never lists what the node does not do. One exception: an absence stays when the feedback log
([reviews/archive/ai-vision-feedback.md](../reviews/archive/ai-vision-feedback.md)) or a QA run shows agents reaching
for it ("there is no `goForward`; use `navigate`").

If a body would only repeat the summary or the member list, leave `help` out.

## 5. Cautions only for the non-obvious

A `caution` tag is printed on every member list, so it must change what an agent does. Use it only for:

- deleting or overwriting user data;
- running processes or code;
- blocking on the user (a dialog that waits for an answer);
- persisting a setting;
- affecting other windows or the whole application;
- a getter with side effects.

"Changes the visible UI", "creates a visible window" or "changes the visible application window" is not a caution.
Keep the tag short: `caution: "deletes the file"`, not a sentence.

## 6. Live children stay short

A live-children list prints on every read. Summaries in it are a few words. ai-vision 1.6 caps listed children (20 by
default, `childrenLimit` to change it) and prints a "+N more" line; give that line a pointer to the full list
(`childrenMore`) when the node has a list method. Say what the listed entries lack and that the method is one
read-only call ("these entries carry no roots; every local board with its root in one read-only call: boards.list()").
A bare "full list: boards.list()" led one agent to read 76 children one by one.

## 7. Size budgets

| Text | Budget |
|---|---|
| Member line | about 100 chars after the signature |
| One node's first hint (summary, children, members) | at most 6,000 chars |
| First automation host's hint | at most 6,000 chars; each further host at most 1,500 |
| Live children in a hint | about 20 lines |

Measure with `node qa/tools/descriptor-report.mjs <outBase>` against a running instance (MCP on port 7865, or set
`MCP_URL`). It walks the tree with `$describe` and writes per-kind sizes, duplicate member lines and caution counts to
`<outBase>.json`, and the full agent-visible text to `<outBase>.txt`. Open a browser page, a board, a grid and other
editors first so their kinds are reached. Board and web-page models, board capability providers and `.grouped` are not
walked. The run fails on any error and when the node limit stops the walk.

## 8. Checking that agents still understand

A descriptor change that deletes or moves a fact an agent depends on is checked with the comprehension bank
([qa/surfaces/descriptor-comprehension.md](../../qa/surfaces/descriptor-comprehension.md)) and the gate
([qa/surfaces/gate.md](../../qa/surfaces/gate.md)): run the affected questions with Haiku (`mcp-test-agent-call`) and
Codex Luna (an empty working folder, `call` only; `qa/tools/codex-call-trace.mjs` lists its calls). When an answer
gets worse, first state the missing fact better, then — if two rewordings fail — restore the original text and mark it
with a one-line comment naming its feedback-log entry.

## 9. The lint check

`scripts/describe-tables-check.mjs` runs inside `npm run lint` (also `npm run describe-tables:check`). It reads the
sources with the TypeScript parser only (no program, no type checker) and fails on drift:

- **Facade list from the registry.** Every `new XFacade(...)` in `register-editor-facades.ts` and
  `editor-facade-registry.ts` is checked, so a new registration needs no edit to the script. Every class with an `aiVision`
  getter in `scripting/api-wrapper/browser/` (the storage, clipboard and clock sub-facades) is checked too.
- **Both directions, getters included.** A public method or getter with no row, a row with no class member, and a
  method/property kind mismatch each fail. Imported member arrays are followed by their relative import path.
- **Hidden rows.** A `hidden: true` row may lack a `.d.ts` entry but never an implementation: it must be a class
  member or a key of the alias provider (`provideBrowserPlaywrightAlias`, listed in `ALIAS_PROVIDERS`), and every
  alias key needs its hidden row.
- **Namespace pairs.** `NAMESPACE_PAIRS` compares a namespace descriptor with its `.d.ts` interface in both
  directions. To cover another namespace, add one line there with the descriptor. Element rows that ai-vision
  generates (`<x>.members` of a `createElements(...)` result) are not compared here.
- **A member is a real getter or method.** A script reads the object, not the descriptor, so `provide` serves only
  what a script must not have. Each name that a `provide` block in `api-wrapper/` or `ai-vision/` (not `dialogs`,
  `menus`) compares needs a `MEMBER_ALLOWLIST` reason; `<x>.provide` of a `createElements` result is allowed only in
  the namespaces, and each of those needs `elements` / `highlight` reasons. A new alias provider states its `reason`.
- **Element rows.** A class that extends `ElementEditorFacade` or `PageElementNode` gets `elements` and `highlight`
  as rows and as the base's public members, so a removed member fails on each class.
- **Declared for scripts.** Every visible row of a registered facade, a sub-facade and a page node is in its `.d.ts`
  interface: the `implements I…` clause (with `extends` and `Omit`), `declared` for `PageWrapper` and `PageCollectionWrapper`,
  and `IBrowserX` for `BrowserXFacade`. A `hidden` row and an allow-listed one are exempt.
- **Page nodes.** `PAGE_NODE_CLASSES` pairs `PageWrapper`, `PageCollectionWrapper`, the page nodes and the panel
  classes with their member tables, both directions. A new node goes there.
- **Namespace coverage.** Every file in `scripting/ai-vision/namespaces/` is named by a pair or listed in
  `NAMESPACE_FILES_WITHOUT_INTERFACE` with a reason: today `index.ts` (registration), `events.ts` and
  `clipboard.ts` (agent-only nodes with no script interface), `ui-elements.ts` and `ui-guide.ts`. A new namespace file
  fails until it is paired or listed, and a stale entry fails.
- **Call policy (guardrail 10).** Every key of `CALL_MEMBER_POLICY` (`src/shared/ai-vision-call-policy.ts`) must be
  carried by the row on each host it lists (`browser`, `board`, `screen`; `storage.x` / `clipboard.x` keys on the
  sub-facade), and a row takes `wait` / `sensitive` only as `callWaitPolicy("<key>")` / `callSensitivePolicy("<key>")`
  with a string-literal key that names the same member and a table entry that declares that field. A new sub-facade
  with policy keys goes into `SUBHOST_CLASSES`.
- **Browser tiers.** Every browser-only row (`BrowserEditorFacade` and the sub-facades under
  `scripting/api-wrapper/browser/`) declares `tier: "open" | "page" | "test"`. A `page`/`test` member calls
  `requireTier("<name>")`; an `open` member calls it too or delegates through `this.automation.` (the `AutomationSurface`
  access hook gates an agent caller), or is named in `MEMBER_ALLOWLIST`. Shared automation rows and aliases carry no tier.
- **Inherited automation members.** The shared automation members are not class members of `BrowserEditorFacade` / `BoardEditorFacade`: `applyAutomationMethods(<Class>)` adds them from `AUTOMATION_METHOD_NAMES`, and the check counts them as class members. `IWindowScreen` (and any interface) may extend `IAutomationMethods` or `Omit<IAutomationMethods, ...>`; the check follows exactly those bases. The list, `BROWSER_AUTOMATION_MEMBERS` and `IAutomationMethods` must name the same members.
- **Option names.** `call-options.ts` (`scripting/ai-vision/`) names the options of each member for the `call`
  warning. Every visible method whose `.d.ts` signature has a parameter named `options`, `opts`, `filter` or `timing`, or
  typed by an object literal or an `…Options` / `…Filter`, needs an entry at that position (a hidden method may have
  one, and it is then checked the same way), typed from the interface that
  declares the method: `names: { … } satisfies OptionNames<IX["member"], N>`, so `npm run typecheck` fails on a missing
  or extra name. A `window.screen` member with its own signature has a `SCREEN_OPTIONS` entry; a hidden alias that
  passes options is in `ALIAS_OPTIONS`. A stale entry fails. Required object parameters that are not options are listed
  in `NOT_OPTION_PARAMETERS`, entries without a `.d.ts` method in `HAND_TYPED_OPTIONS`, both with a reason.
- **Type names are explained.** A capitalized identifier in the signature of a visible row (quoted text ignored) is
  in the member's summary or help, or in the help of each node that lists the row. Names that JavaScript declares
  (`Promise`, `RegExp`) are derived from TypeScript's `lib.es*.d.ts`; there is no list of exceptions. This rule and the
  next one are in `scripts/lib/describe-row-text.mjs`, which reads every member table under `src/`, so a new table
  needs no registration.
- **Option names are printed.** Every name that `call-options.ts` has for a visible member is in its signature, summary
  or help. Only `tabId` may be explained by the help of a node that lists the row (the browser page says once that its
  members take it). A name that a member accepts and ignores is printed with that fact.
- **Allow-list.** `MEMBER_ALLOWLIST` holds `"Owner.member": "one-line reason"` entries for intentional omissions. An
  entry that no longer excuses a violation fails as stale.

## 10. Answers, names and refused nodes

An answer holds what the agent needs for its next step, and nothing that it did not ask for.

- **The value of a node is short.** The list of its entries is in the hint below it; a full listing is a method
  (`guides.tree()`).
- **A method that opens a page returns that page** (its summary). A method that moves between known pages returns
  nothing.
- **A call does not wait for the user** unless its member has a `caution` that says so. `ui.notify` answers with a
  `runId` and the answer of the user is read with `script.result`.
- **A name that a board, a user or a file chose** goes into a child segment through `childSegment`
  (`src/shared/ai-vision-path.ts`). A member whose name is not an identifier is `hidden`, so no dotted path is
  printed for it.
- **Web text in a child summary** cannot end its own field: a title is written with `JSON.stringify`, and a URL only as
  host and path (`shortPageAddress`), and not at all for a page that is private to the user.
- **A node that can be `restricted` stays explainable.** Its `kind`, `summary`, `members`, `groups` and `help` are
  shown while it is refused, so they hold no data of the node. A child node that may be explained then is declared with
  `declareRefusedChild`
  ([Help below a refused node](../architecture/scripting/agent-call.md#help-below-a-refused-node)).
- **A node that only exists to be read** (`editors["browser-view"]`) is declared with `declareHelpOnlyNode`; its
  `restricted` text says that it is help only and where the members are called
  ([how it answers](../architecture/scripting/agent-call.md#help-below-a-refused-node)).
