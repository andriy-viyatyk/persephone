# Editor catalog

Which editors exist, what each one opens, and what is special about single editors. How an editor is registered is in [registration](registration.md).

## Editor Catalog

29 registered editor IDs (`register-editors.ts`; `GridEditor` serves three of them). `explorer`, `boards`, `clipboard` and `draw-view` are restore-only registrations. Compare mode is not a registered editor (`CompareEditor` is a view that `PageContentView` mounts). The `Text host?` column indicates whether the editor exposes a `TextFileModel` through `contentHost`; these editors can switch between each other on the same page. The `Trait?` column indicates whether the editor exposes `CONTENT_HOST_TRAIT` — these participate in owner-orchestrated switching.

| Editor ID | Class | File types | Text host? | Trait? |
|-----------|-------|------------|---------------|--------|
| `monaco` | `MonacoEditor` | `*` (all — the fallback when nothing else claims the file) | ✓ | ✓ |
| `grid-json` | `GridEditor` | `.json`, `.grid.json` | ✓ | ✓ |
| `grid-csv` | `GridEditor` | `.csv`, `.grid.csv` | ✓ | ✓ |
| `grid-jsonl` | `GridEditor` | `.jsonl`, `.ndjson`, `.grid.jsonl` | ✓ | ✓ |
| `md-view` | `MarkdownEditor` | `.md`, `.markdown`, … (opens by default) | ✓ | ✓ |
| `svg-view` | `SvgEditor` | `.svg` | ✓ | ✓ |
| `html-view` | `HtmlEditor` | `.html` | ✓ | ✓ |
| `mermaid-view` | `MermaidEditor` | `.mmd`, `.mermaid` | ✓ | ✓ |
| `link-view` | `LinkEditor` | `.link.json` | ✓ | ✓ |
| `log-view` | `LogViewEditor` | `.log.jsonl` | ✓ | ✓ |
| `env-vars-view` | `EnvVarsEditor` | `.env.json` | ✓ | ✓ |
| `file-diff` | `FileDiffEditor` | (switch — "Git Diff", offered for files in a git repo) | ✓ | ✓ |
| `image-view` | `ImageEditor` | `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.bmp`, `.ico` | — | — |
| `archive-view` | `ArchiveEditor` | `.zip`, `.epub`, `.docx`, `.xlsx`, etc. | — | — |
| `category-view` | `CategoryEditor` | `tree-category://` links and unclaimed directories | — | — |
| `git-tree` | `GitTreeEditorModel` | `.git` directories (resolved folder links) | — | — |
| `mneme-root` | `MnemeRootEditorModel` | `.mneme` directories (resolved folder links) | — | — |
| `browser-view` | `BrowserEditor` | (none — opened via UI) | — | — |
| `mcp-view` | `McpInspectorEditorModel` | (none — opened via UI) | — | — |
| `about-view` | `AboutEditor` | (none — opened via UI) | — | — |
| `settings-view` | `SettingsEditor` | (none — opened via UI) | — | — |
| `video-view` | `VideoEditor` | `.mp4`, `.webm`, `.ogg`, `.m3u8`, `.m3u`, `.mp3`, `.wav`, `.aac`, `.flac`, `.m4a`, `.wma`, `.opus`, `.avi`, `.mkv`, `.mov` | — | — |
| `storybook-view` | `StorybookEditorModel` | (none — opened via UI) | — | — |
| `mneme-config` | `MnemeConfigEditorModel` | (none — opened via UI) | — | — |
| `restore-failed` | `RestoreFailedEditor` | (none — stands in for an editor that could not be restored) | — | — |
| `board-view` | `BoardEditorModel` | folders carrying `board-manifest.json` (opened via `persephone-board://`; also acts as a custom editor for files via `fileMasks` or for folders via `folderEditorMasks` — see [Custom-Editor Boards](custom-editor-boards.md)) | — | — |
| `toolset-view` | `ToolsetEditorModel` | folders carrying `tools-manifest.json` (opened via `persephone-toolset://`) | — | — |
| `board-info` | `BoardInfoEditorModel` | (none — "+" switch entry / board toolbar … → Board properties / Tools & Editors hub) | holder | ✓ |
| `tools-hub-view` | `ToolsHubEditor` | (none — Tools & Editors panel "Open in new tab" / tab-bar "+" dropdown "Show All…") | — | — |

> **REST Client board:** REST collections are handled by the bundled board in `/assets/boards/rest-client/`, outside the native editor registry. Its manifest claims `.rest.json` files and JSON content with the `rest-client` collection marker. Board pages use the `board-editor:<root>` page editor id; scripts reach the board model through `pages[i].editor.app`.

> **Toolset editor:** `ToolsetEditorModel` is a lightweight read-only viewer for one registered *toolset* (a folder holding `tools-manifest.json` + tool scripts — the Agent Tools registry). It has no matcher rules, so it is never resolved from a filename; it is opened by the `persephone-toolset://` link scheme (encode/decode in `content/persephone-toolset-link.ts`, registered in `content/builtin-schemes.ts` → `target: "toolset-view"`, built by its module's `newEditorModel` through `editor-factory.ts`, and restored by the editor registry's default no-host descriptor path). Opening it from a normal click on `tools-manifest.json` is deliberately *not* wired — that still opens the JSON in Monaco; instead the file gets an "Open Toolset" trailing icon in the Explorer tree (register-gated via `RegisterToolsetDialog` when the folder is untrusted), mirroring `board-manifest.json`'s "Open Board" icon. The view shows the manifest's metadata, a registered chip, Open-Folder / Open-Log buttons, and a card per declared tool. The registry/trust/executor layer it reads (`api/tools/`) is intentionally kept off the `app` model and every script `.d.ts`, so scripts can neither self-register nor execute tools — the same rule that keeps the internal board registry unscriptable.

> **Image content pipe integration:** `ImageEditor` has `ensurePipe()` to reconstruct the pipe from `filePath` on app restart (the shared helper is `content/rebuild-pipe.ts`). For non-local sources (HTTP URLs, archive entries) it reads content through the pipe and caches to disk as `{pageId}.img` for offline restart recovery; cache files are cleaned up on page dispose. Custom-editor boards reach the same outcome through `persephone.getFilePath()` — see [Custom-Editor Boards](custom-editor-boards.md#custom-editor-boards).
>
> **Image URL support:** `ImageEditor` can display images from external URLs (e.g. browser context menu "Open Image in New Tab"). For HTTP URLs, an `HttpProvider` pipe is created (serializable, re-fetches on restart). The image binary is also cached to disk as a fallback. For blob URLs (REST client, drawing export), the binary is cached to disk immediately since blob URLs don't survive restart. URL-based images show a "Save Image to File" toolbar button.

### Log View text and entries

`JsonlLogDocument` keeps the text that its entries stand for. When the new text is the old text plus
complete lines, only those are parsed; else all of it is. A line that cannot be read is skipped and
reported, and the other entries stay. Entries are matched to lines by position, not by id, because a
program that starts again repeats its ids. A changed entry that is not written yet survives a new text
only when its line is unchanged.

### Grid column identity

Grid uses each column's `key` as its identity. Generated blank columns use the next available
spreadsheet-style name (`a` through `z`, then `aa`, `ab`, and so on). `GridEditor` also remembers
keys minted during an av-grid batch until `onColumnsChange` reports the committed column set;
av-grid may call `newColumn` several times before publishing the batch, so committed state alone
is not sufficient to allocate unique keys. Header-free CSV rows are normalized to the same letter
sequence, while headered CSV uses the header text as the key. A repeated header gets `a (2)`, an
empty header cell or a field past the header gets the letter of its position, and `Column.name`
keeps the original header text (`""` for the last two). The header line is written from
`Column.name`, so with a header row the caption is file text: remembered column settings do not
rename it, and changing it is an edit.

Column settings, filters, and sorting refer to these keys. When a file's detected keys change,
unmatched persisted column settings are not applied to another column; the user's next column change, or
a new delimiter or header row choice, drops them. There is
deliberately no migration from the former numeric ordinal keys: a numeric key can also be a valid
CSV header, so it does not identify which naming scheme produced it.

A persisted filter or sort naming a column that is gone is therefore routine — toggling the CSV
header row renames every column at once — and av-grid validates both loudly, failing the whole
grid over one casualty (`Unknown column "0" in filters[0]`). So `GridBodyView` passes only the
filters whose column is live, and `setGrid` applies a remembered sort only when its column is
there. Both prune on the way to av-grid rather than in state, so a filter whose column comes back
— the same header toggle, undone — is still there when it does.

Each format has a codec in `editors/grid/formats/`. `codec.parse(content, options)` returns a
`GridDocument` (`GridCodec.ts`): the rows, the columns, an optional `error`, `newRow(rowKey)` and
`serialize(rows, columns)`. Everything needed to write the text back (root shape, plain-value rows,
delimiter, line breaks, final line break) stays in that closure, so a new format fact belongs in
`parse`, not in `GridEditor`. `newRow` gives a blank row of the document's shape: a plain value in a
list of plain values, an array in a list of arrays, else an object. Numbers that a double cannot hold
are kept as source text by `utils/exact-numbers.ts`. `GridEditor` selects the codec from its editor
id, owns the CSV options, and publishes the rows to the view.

**The source text is the base of a write**, so only what the user changed gets new text. Nothing
tracks changed rows: `serialize` reads the source piece of a row again (rows are found by row key)
and keeps it only when it gives the same keys and values as the live row, so a change made by a
script needs no report and a mapping mistake cannot write stale data. `source-text.ts` holds a text
as a head, items with the gap before each one, and a tail, and writes a new list from it; it serves
the rows of all formats, JSON members and array elements. The written text is the source of the next write.
The pieces are found at the first write, so a file that is only viewed pays nothing for them; when
their number differs from the number of parsed rows, the whole text is written from the values.
`json-source.ts` (JSON and JSONL) keeps the text of the members that did not change and formats new
text like the file. `csv-source.ts` (with `csv-records.ts` for the borders of records and fields)
keeps quoting, empty lines and short rows.

The CSV delimiter has one decision, `csvDelimiterFor` in `csv-delimiter.ts`, taken at the first text
that is not blank: a delimiter chosen by the user or a script is always used, a remembered one stays
while it splits the text, else it is detected outside quoted text.

`GridEditor.canWrite` is the one write gate: it is false while the text could not be read or the
document is locked. Nothing is written then, mutators throw (`assertCanWrite`), and the view is not
editable. While no grid is mounted, the model holds the rows: releasing the grid takes the live rows
back.

Rows are plain objects, and JavaScript lists integer-like keys (`"2024"`) before all others, so the
column order cannot be read back from the rows. A codec whose format has a source order passes it to
column detection (the CSV codec does, from the header row). Serialization follows the column order,
so a CSV file with year columns saves in its original order too.

Column detection takes the keys from every row; a sample of about 1000 rows decides types and widths,
and the rows that carry a key decide for one that the sample lacks. The source-order and sampled keys
are always columns; other keys fill up to 1000 columns, and the footer (in Log View, a notice line)
shows how many are left out.

A page can start with editor settings already chosen: `PagesLifecycleModel.addEditorPage` takes an
optional internal `editorSettings` argument and stores it on the new host, as if the user had chosen
those settings earlier. The Markdown table's **Open in Grid editor** uses it to open a CSV grid with
the first row as column names. The scripting wrapper passes no editor settings, so scripts cannot seed
settings. Boards reach the same path only through `openContent({ csvHeaderRow: true })`, which
`board-open-content.ts` maps to that one setting for `grid-csv`.

### Link editor serialization

`LinkEditor` serializes structured changes to its text host after a short debounce. Its `modified`
state also compares current data with the last serialized snapshot, so a change still inside that
debounce is treated as unsaved. It flushes serialization before the release prompt and before the
host is extracted during an editor switch, ensuring the prompt and the next editor see the latest
collection.
