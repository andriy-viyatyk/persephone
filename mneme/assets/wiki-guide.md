# Mneme — agent guide

Mneme is a personal **knowledge base** built on a tree of markdown documents. A root may be a
wiki, notes, worklog, or any markdown folder. The **files on disk are the source of truth**; the
search index is derived and rebuildable. You interact with it through the MCP tools and
`mneme://` resources.

> **Search modes.** `search` supports `text` (full-text / FTS), `vector` (semantic KNN), and
> `hybrid` (FTS + vector fused with Reciprocal Rank Fusion) — **`hybrid` is the default**.
> `vector`/`hybrid` need the embedding model: until it is provisioned (`model_update`) they
> automatically fall back to text results with a `note`. Everything else (read/write/edit,
> filters, tree, timeline, tags, root management) always works.

## Addressing

Every document address is `{root}/{path-within-root}` — the same form as the resource URI
`mneme://{root}/{path}`. `root` is a registered root **name** (unique). Examples:
`work/postgres/indexing.md`, `personal/log/2026/2026-06-13.md`.

The file tools (`read`/`write`/`edit`/`glob`/`grep`/`tree`) see the **entire root like a
filesystem** — every file, markdown or not (`.html`/`.png`/`.pdf`/…) — with only `.mneme/` (the
derived index) hidden. The per-root `include`/`ignore` config governs **indexing/search only**
(what `search` and FTS cover), not what the file tools list or read.

- **Path tools** (`read`/`write`/`upload`/`edit`/`delete`/`mkdir`/`rename`) take the full `{root}/{path}`; a bare
  root is refused.
- **Scope-able tools** (`search`/`tree`/`timeline`/`tags`/`reindex`) take a `{root}` or
  `{root}/sub` prefix to scope — always provide the root (e.g. `personal` or
  `personal/contacts`); use `list_roots` if you don't know it.

## Paths and encodings

- Refused in every path: `.` and `..`, `.mneme` in any letter case, and a link that leads outside the root or to a
  missing target. A link that stays inside the root works.
- On Windows `\` works as `/`, and `:`, a trailing dot or space and device names such as `NUL` are refused.
- A path in other letter case reaches the same file.
- `read` shows UTF-8 text only. `edit` needs UTF-8: CRLF and LF match each other, and the file keeps its line
  endings and byte order mark. A file in another encoding or in UTF-16 is never changed by `edit`; `write`
  replaces a whole document with the given text.
- `write`, `upload` and `edit` replace a file in one step: it has the old or the new content, never a part.
  A read-only file is refused.

## Documents & frontmatter

Documents are markdown with optional YAML frontmatter at the top (all fields optional):

```yaml
---
title:    My Document        # fallback: first H1, else filename
tags:     [work, postgres]   # default: []
created:  2026-01-15         # fallback: file birthtime
verified: 2026-06-13         # "valid / verified as of" freshness date
---
```

`write` takes the **whole file** (frontmatter included as text). `edit` does exact
string replacement for surgical changes. Daily logs live at `log/YYYY/YYYY-MM-DD.md` and carry a
`log` tag — they feed `timeline`.

## Tools

**File-like** (mirror your local file tools):
- `read { path, offset?, limit? }` — UTF-8 text → content + parsed frontmatter (another encoding → a notice); **images
  (png/jpg/gif/webp) → a viewable picture** (you see it, like `Read`); other binary (pdf/zip/…) →
  a short "not displayable" notice (read those through the UI, not as text).
- `write { path, content }` — write the whole file; indexed synchronously. **Text/markdown
  only** — for binary use `upload`.
- `upload { path, contentBase64 }` — create/overwrite a **binary** file (image/PDF/diagram)
  from base64. Stored and listable (`glob`) but **not** indexed/searched.
- `edit { path, old_string, new_string, replace_all? }` — exact replacement in a UTF-8 file.
- `delete { path }` — delete a file, **or a folder and everything under it** (recursive, like `rm -r`), permanently
  (no Recycle Bin). A whole root is refused: `remove_root` stops indexing it and keeps its files.
- `mkdir { path }` — create an empty folder (≈ `mkdir -p`). You don't need it before `write`/`upload`
  (those create parent folders); use it to make an empty folder up front.
- `rename { from, to }` — move/rename a file **or folder** (also extension changes). Refuses any existing
  destination; a change of letter case only is allowed. Works between roots on one drive.
- `glob { pattern, path? }` — find by path/name across **all** files in the root
  (`work/**/*`), markdown or not; only `.mneme/` is hidden.
- `grep { pattern, path?, -i?, -n?, context?, output_mode?, tags?, dateRange? }` — literal/regex
  content scan over the root's **text** files (binary and UTF-16 files are skipped). `tags`/`dateRange`
  restrict to matching `.md` documents (frontmatter only); `-n` toggles line numbers in `content`
  output (default on).

**Search & views**:
- `search { query, mode?, subtree?, tags?, excludeTags?, dateRange?, topK? }` — ranked
  search → `{ uri, title, tags, snippet, score }` (one per document, **returned best-first**;
  `score` is a mode-dependent ranking scalar — rely on the order, not the number). `mode` is
  `text` | `vector` | `hybrid` and **defaults to `hybrid`**; `vector`/`hybrid` need the embedding
  model and fall back to text (with a note) until it is provisioned (`model_update`).
- `tree { path?, depth? }` — flat depth-first `{ uri, name, isDir, depth }` (`depth` = absolute slash
  count); lists real directories, **including empty ones**. The `depth` arg limits levels below `path`
  (`1` = path node + immediate children; omit = whole subtree).
- `timeline { tags?, from?, to?, subtree? }` — daily-log feed, newest first.
- `tags { subtree? }` — distinct tags + counts.

**Management**:
- `add_root { folder, name? }` — register a folder. If it fails, nothing is registered.
- `remove_root { root }` — works also for a root that is not ready. Deletes the root's `.mneme` index folder
  (rebuilt on re-add), but not for an `unavailable` root.
- `list_roots {}` — roots with their `state` and, when not ready, the `error`.
- `root_config { root, include?, ignore? }` — read (omit both) or live-update a root's
  include/ignore globs; a SET re-applies filters, reindexes the root, and persists to the config.
- `reindex { path? }` — synchronous reconcile; returns per-root stats. A root that is not ready is
  opened again first.
- `status {}` — roots, index inventory, model, document counts. Each root has `state` and, when
  something is wrong, `error`.
- `index_delete { root, modelId, schemaVer }` — remove a stale versioned index DB.
- `model_update { model? }` — deferred in this build (no embeddings).

**Root states** (Mneme retries by itself):
- `ready` — everything works.
- `opening` — just started; no tool serves it yet.
- `noIndex` — the database cannot be opened (locked, read-only folder): files work, search does not.
- `unavailable` — folder missing, invalid name or overlap with another root: no tool serves it.

A damaged index is renamed to `*.bad` and rebuilt from the files. Questions without a root leave out roots
that cannot answer; `search` names them in `note`.

## Resources

Read any document or binary attachment by URI via `resources/read`:
`mneme://{root}/{path}` (text for UTF-8 files, a base64 blob for anything else). This guide is at
`mneme://guide`. A JSON snapshot of `status` is at `mneme://status`.
