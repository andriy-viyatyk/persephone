# Review of the move to persephone-ui-kit, 2026-12-31

> **Status:** open. The fixes are planned in [EPIC-294](../epics/EPIC-294.md).
>
> Reviewed: Persephone at `99d8b7d8f` with `uikit/` divided into `view/` and `controls/`, compared with `50fe39f56` (before [EPIC-293](../epics/EPIC-293.md)), and the kit at `e3a5a82`.
> Eight reviewers read one area each. Line numbers drift; search by symbol when they no longer match.

## 1. Verdict

**The move is sound. No crash, no leak and no security hole was found, and nothing that the user has saved is lost by the new components.** File operations, Markdown from foreign sources, the saving of
settings, and the contract with boards and agents work as before.

What is wrong falls into four groups:

1. **Two faults that write something nobody asked for** (section 2.1). One came with the kit, the other is older.
2. **The kit takes an option that is given again for a new one.** Persephone's views always give all options. So lists scroll back, closed branches open, panels jump while they are resized. Four reviewers found
   it from different sides. One change in the kit ends it.
3. **The keyboard loses its place**: after a row is deleted, after a button in a row is pressed, after a popover is closed by the page.
4. **Small behaviour that got lost** in single pages.

The kit's own API should be made equal in a few places before boards get copies of it; afterwards each change breaks somebody.

## 2. Bugs

The reports have 73 entries. Ten of them describe the same fault as another one, so there are **63 bugs: 2 High, 21 Medium, 40 Low**. BASE-B1 was Medium in its report; it is High here, because a published release
can't be taken back.

**Confirmed** means: seen in the running Persephone, or the whole path read again in the source after the reviewer. The others were reproduced or traced by the reviewer only: **reproduce them before fixing**.

### 2.1 High

| Bug | What happens | Checked |
|---|---|---|
| [BASE-B1](ui-kit-review-2026-12-31/04-base-shell-build.md) = [CROS-B1](ui-kit-review-2026-12-31/08-across.md) | Enter in a one-line field presses the main button of every dialog. In the publish dialog it **publishes to the remote repository**, in the commit dialog it commits. Before the kit it did nothing there. | Confirmed in the source |
| [KGRD-B1](ui-kit-review-2026-12-31/03-data-grid.md) | In a CSV without a header row, a column that was moved once **changes places in the file again** at every later visit with an edit. Older than the kit. | Confirmed in the application: four visits, four changes |

### 2.2 Medium

| Bug | What happens |
|---|---|
| [TREE-B4](ui-kit-review-2026-12-31/05-trees-lists.md) | Folder page and Explorer: Delete, Ctrl+C and Ctrl+X take the clicked row, not the one that the arrow keys marked. Ctrl+X and paste moves the wrong file without a question. The Explorer did it before. Confirmed in the source |
| [TREE-B2](ui-kit-review-2026-12-31/05-trees-lists.md) | "New File", "New Folder" and "Paste" on the row "No items" of an empty folder go to the root. |
| [KCOR-B1](ui-kit-review-2026-12-31/01-kit-core.md) = [CROS-B2](ui-kit-review-2026-12-31/08-across.md), with [APPS-B3](ui-kit-review-2026-12-31/07-browser-settings-boards.md) | Lists, trees, open selects and the browser's tab list jump back to the selected item at any change of the page. Confirmed in the source |
| [APPS-B4](ui-kit-review-2026-12-31/07-browser-settings-boards.md) | A panel jumps back while it is resized, and its new width can be lost. |
| [KCOR-B2](ui-kit-review-2026-12-31/01-kit-core.md) = [TREE-B3](ui-kit-review-2026-12-31/05-trees-lists.md) | After the active row is deleted or renamed, the next arrow key goes to the top. Confirmed in the source |
| [KCOR-B3](ui-kit-review-2026-12-31/01-kit-core.md) | After a click on a button in a row (Copy, Edit, Delete) the list ignores the keyboard. |
| [KCOR-B4](ui-kit-review-2026-12-31/01-kit-core.md) | An open folder has no tooltip in any tree, also when its name is cut off. |
| [TREE-B1](ui-kit-review-2026-12-31/05-trees-lists.md) | Enter in the Explorer's search takes the selected folder instead of the first match. |
| [APPS-B1](ui-kit-review-2026-12-31/07-browser-settings-boards.md) | Tab doesn't leave the address bar while suggestions are open. |
| [APPS-B2](ui-kit-review-2026-12-31/07-browser-settings-boards.md) | After a text without a match, the address bar shows no suggestions any more. Confirmed in the source |
| [BASE-B2](ui-kit-review-2026-12-31/04-base-shell-build.md) | The popover of a page pinned at the right closes when work started in it takes longer than 300 ms. Confirmed in the source |
| [KGRD-B2](ui-kit-review-2026-12-31/03-data-grid.md) | A column without a header text can't be hidden any more. |
| [KGRD-B3](ui-kit-review-2026-12-31/03-data-grid.md) | A filter for a day works by the computer's time zone, the cell shows the raw text. |
| [KGRD-B4](ui-kit-review-2026-12-31/03-data-grid.md) | One empty cell takes the calendar and the range away from a CSV column with dates. |
| [KGRD-B5](ui-kit-review-2026-12-31/03-data-grid.md) | A right click in a table of the log opens two menus. |
| [KADV-B2](ui-kit-review-2026-12-31/02-kit-markdown-advanced-dates.md) | The number filter reads "0,125" as 125. |
| [KADV-B1](ui-kit-review-2026-12-31/02-kit-markdown-advanced-dates.md) = [CONT-B3](ui-kit-review-2026-12-31/06-content-editors.md) | Links to headings that begin or end with an emoji do nothing. |
| [CONT-B1](ui-kit-review-2026-12-31/06-content-editors.md) | Ctrl+wheel or a pinch over a picture zooms the whole application as well. Confirmed in the source |
| [CONT-B2](ui-kit-review-2026-12-31/06-content-editors.md) | Moving a picture with the right button ends with a menu. Confirmed in the source |
| [CONT-B4](ui-kit-review-2026-12-31/06-content-editors.md) | The Mermaid page loses zoom and place at every change. It did before, too. |
| [CONT-B5](ui-kit-review-2026-12-31/06-content-editors.md) | The Mneme search field loses the focus after every search. |

### 2.3 Low

- [Kit core](ui-kit-review-2026-12-31/01-kit-core.md): KCOR-B5 to B14 (B8 = APPS-B7).
- [Markdown, advanced, dates](ui-kit-review-2026-12-31/02-kit-markdown-advanced-dates.md): KADV-B3 to B11 (B6 = CONT-B8, B10 = CONT-B7).
- [Data grid](ui-kit-review-2026-12-31/03-data-grid.md): KGRD-B6 to B8.
- [Shell and build](ui-kit-review-2026-12-31/04-base-shell-build.md): BASE-B3 to B8 (B3 = CROS-B4, B8 = CROS-B3).
- [Trees and lists](ui-kit-review-2026-12-31/05-trees-lists.md): TREE-B5 to B10.
- [Content editors](ui-kit-review-2026-12-31/06-content-editors.md): CONT-B6, B9 to B11.
- [Browser, settings, boards](ui-kit-review-2026-12-31/07-browser-settings-boards.md): APPS-B5, B6.

## 3. Refactoring

What more than one reviewer asks for, or what is cheap only now:

| What | From | Why |
|---|---|---|
| `View.update` of the kit passes on only what is different | CROS-R1, APPS-R1, KCOR-R1 | Ends the second group of section 1 at one place |
| One rule for who closed a popover, and for where the focus goes | APPS-R2, CROS-R8 | Pages have to know which of four ways to call |
| `document` handlers leave alone what is handled already (`defaultPrevented`) | CONT-R1 | The kit can't know that it has to stop events |
| One named rule for which rows a key is for | TREE-R3 (first half) | Belongs to TREE-B4 |
| The kit's texts come as one typed object per package | CROS-R6, BASE-R2 | A forgotten text is seen by nobody |
| The grid doesn't get its own rows again | KGRD-R1 | 104 ms for each mouse step with 100,000 rows |
| Loading a folder draws the tree once, and only one side knows that it loads | TREE-R1, TREE-R2 | 2 to 3 seconds of work at the start with 100 open folders |
| Prefix for the kit's CSS variables, `name` on every item, equal conventions, exported base classes | CROS-R3 to R5, APPS-R3 | Breaking once boards have copies |

## 4. What nobody has checked

- The running application, but for KGRD-B1. The reviewers were told to leave it alone; many of them used the real classes in a browser without a window instead.
- The production build and the packaged app. The renderer was built with the kit into a temporary folder without an error; the CSS layers are in the right order there.
- Agent input into a web page while a dialog of Persephone is open: the page is `inert` then.
- Linux, themes, looks, touch, a running Mneme server.
