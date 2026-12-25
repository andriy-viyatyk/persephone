# Mneme — agent guide

Mneme is a **knowledge base** built on folders of markdown documents. Each registered folder is a **root**: a wiki, notes, a worklog, or any markdown folder. The **files on disk are the source of
truth**; the search index is derived and rebuilt from them.

## Addresses

| Form | Example | Use |
|---|---|---|
| Address `{root}/{path}` | `work/C# notes.md` | Every tool argument, written as is. `search`, `glob` and `grep` answer with it. |
| Resource URI `mneme://{root}/{path}` | `mneme://work/C# notes.md` | `resources/read` and subscriptions, not percent-encoded. `tree` and `timeline` answer with it in `uri`. |
| Link | `mneme://work/C%23%20notes.md` | Inside documents and in Persephone. Space, control characters and ``% # ? ( ) [ ] < > " \ ` `` are percent-encoded. |

A link is not a tool argument: remove `mneme://`, drop a `#fragment` and decode the `%XX` sequences first. `list_roots` gives the root names.

- **Path tools** (`read`, `write`, `upload`, `edit`, `delete`, `mkdir`, `rename`) take a file or folder below a root; a bare root is refused. `stat` takes `{root}` or `{root}/{path}`.
- **Scopes** (`path` of `glob`, `grep`, `tree`, `reindex`; `subtree` of `search`, `timeline`, `tags`) take `{root}` or `{root}/sub`. Omit them for all roots. `reindex` of a sub path covers the whole root.
- Refused in every path: `.` and `..`, `.mneme` in any letter case, temporary names `.mneme-tmp-*.tmp`, and a link that leads outside the root or to a missing target (`delete` and `rename` act on such a
  link itself). A link that stays inside works in an address; `glob`, `grep` and `tree` neither list links nor go through them.
- On Windows `\` works as `/`; `:`, a trailing dot or space and device names such as `NUL` are refused; letter case of a path inside a root does not matter. On Linux it does. A root name and a `glob`
  pattern are case-sensitive everywhere.
- An unknown root is an error. A scope that does not exist gives an empty result. For `glob`, `grep` and `tree` a scope that leads outside the root is an error.

## Files and documents

The file tools see the **whole root** like a file system: every file, markdown or not; only `.mneme/` and Mneme's temporary files are hidden. A root's `include` / `ignore` globs decide only what is
**indexed** (`search`, `tags`, `timeline`, and the `tags` / `dateRange` filters).

Optional YAML frontmatter at the top of a document:

```yaml
---
title:    My Document        # else the first H1, else the file name
tags:     [work, postgres]   # else none
created:  2026-01-15         # YYYY-MM-DD; else the file's creation time
verified: 2026-06-13         # "still valid as of"
---
```

`timeline` lists documents that carry the tag `log` and whose file name starts with `YYYY-MM-DD` (the usual place is `log/YYYY/YYYY-MM-DD.md`).

## File tools

- `read { path, offset?, limit? }` — UTF-8 text with its frontmatter; `offset` is the first line (from 1), `limit` the number of lines. A png, jpg, gif or webp of at most 5 MiB comes as a picture.
  A larger image, other binary files and text in another encoding give a notice.
- `write { path, content }` — create or replace a whole text file; parent folders are created.
- `upload { path, contentBase64 }` — create or replace a binary file from standard base64. A file that matches `include` is indexed like any other.
- `edit { path, old_string, new_string, replace_all? }` — exact replacement in a UTF-8 file. `old_string` must occur once unless `replace_all`. CRLF and LF match each other; line endings and the byte
  order mark are kept. UTF-16, other encodings and binary files are refused.
- `delete { path }` — a file, **or a folder with everything in it**, permanently (no Recycle Bin). A whole root is refused.
- `mkdir { path }` — an empty folder, with its parents.
- `rename { from, to }` — move or rename a file or folder, also between roots on one drive. An existing destination is refused, except a change of letter case only.
- `glob { pattern, path? }` — files whose address matches `pattern` (`work/**/*.md`; `*` does not cross `/`).
- `grep { pattern, path?, -i?, -n?, context?, output_mode?, tags?, dateRange? }` — regular expression over the text files (binary and UTF-16 files are skipped). `output_mode`:
  `files_with_matches` (default), `content` or `count`. `-i` ignores case; `-n` (default true) gives line numbers and `context` surrounding lines in `content`. `tags` (all required) and
  `dateRange { from?, to? }` (on `created`) keep only indexed documents.
- `stat { path }` — `{ exists, isDir, size?, mtime? }` (`size` for files). `mtime` is RFC 3339 UTC with nanoseconds: compare it as a string.

`write`, `upload` and `edit` replace a file in one step, so it holds the old or the new content; a read-only file is refused. `write`, `upload`, `edit`, `delete`, `mkdir` and `rename` answer `ok`
when the files are as asked. A second text block of `write`, `edit`, `delete` or `rename` names what the search index still lacks; the change to the files is made all the same.
`glob` and `grep` name up to 20 unreadable entries in `skipped`.

## Search and views

- `search { query, mode?, subtree?, tags?, excludeTags?, dateRange?, topK? }` → `{ results: [{ uri, title, tags, snippet, score }], note? }`. One result per document, best first; `uri` is an address.
  `mode` is `text` (words), `vector` (meaning) or `hybrid` (both, the default). `topK` is 5 by default and at most 4096. Use the order, not `score`: its scale differs by mode.
- `tree { path?, depth? }` → `{ entries: [{ uri, name, isDir, depth }] }`, folders also when empty. `depth` of an entry counts the `/` in its address (a root is 0). The argument `depth` limits the
  levels below `path` (`1` = its immediate children); omit it for everything. The folders above what is listed are listed too.
- `timeline { subtree?, tags?, from?, to? }` → `{ entries: [{ uri, title, date, tags }] }`, newest first.
- `tags { subtree? }` → `{ tags: [{ tag, count }] }`.

## Roots and service

- `add_root { folder, name? }` — register an existing folder. `name` (default: the folder name, so give one when that has spaces) has no spaces, `/` or `\`, and is unique; a folder inside or around
  another root is refused. Indexing then runs in the background.
- `remove_root { root }` — stop serving a root; the files stay. Its `.mneme` index folder is deleted when the root is `ready` or `noIndex` (and kept when the root is still busy).
- `list_roots {}` — `{ roots: [{ name, folder, state, error? }] }`.
- `root_config { root, include?, ignore? }` — read the globs (give neither) or replace the given list; the other stays. A `ready` root is indexed again and the change is saved to the config.
  `include` is `["*.md"]` by default and when empty.
- `reindex { path? }` — opens a root that is not ready, then waits until its files are scanned and embedded. Per root: `name`, `scanned`, `indexed`, `refreshed`, `skipped`, `vectorized` (documents
  that got vectors), `deleted`, `errors`, `error?`. You do not need it after your own changes or changes on disk, unless `list_roots` says the root is not watched.
- `status {}` — per root: `name`, `folder`, `state`, `error?`, `docCount`, `model`, `precision`, `schemaVer`, `indexPath`, `indexBytes`, `reindex?` (`phase`, `processed`, `total`, `errors`,
  `error?`); and `model`: `name`, `precision`, `version`, `dir`, `complete`, `files`, `download`, `engine` (`missing`, `idle`, `loading`, `loaded`, `failed`), `engineError?`.
- `index_delete { root, modelId, schemaVer }` — delete an index database that is no longer used, `.mneme/<modelId>/index-v<schemaVer>.db`. The active one is refused; `status` shows only that one.
- `model_update { model? }` — download and check the configured embedding model in the background; follow `status` → `model.download` (`phase`, `bytesDone`, `bytesTotal`, `error?`). `model` may only
  repeat the configured name.

## When the index or the model is not ready

**Root states** (`list_roots`, `status`; Mneme tries again by itself, except for an invalid root name):

- `ready` — everything works. An `error` here is a remark, for example that the folder is not watched.
- `opening` — being opened; only `list_roots`, `status`, `root_config`, `remove_root` and `reindex` work with it (`reindex` may answer `still opening`).
- `noIndex` — the database cannot be opened (locked, read-only folder): file tools work; `search`, `tags`, `timeline` and the `tags` / `dateRange` filters do not.
- `unavailable` — folder missing, invalid name or overlap: only `list_roots`, `status`, `root_config`, `remove_root` and `reindex` work with it.

A named root that cannot answer is an error. A question about all roots leaves it out; `search` names it in `note`.

**Indexing.** It starts a few seconds after Mneme and follows every change in a watched root. Until a pass ends, `search` can miss documents: see `status` → `reindex.phase`. Text search has a change
first, vector search a moment later. A damaged index is renamed to `*.bad` and built again.

**Model.** `text` needs none. Without a usable model, or when the embedder stays busy for 10 s or fails, `vector` and `hybrid` answer by text and `note` says why (for example
`embedding model not provisioned (run model_update); returned text-mode results`). After a model arrives no restart is needed.

## Resources

`resources/read`: `mneme://{root}/{path}` (text for UTF-8 files, else a base64 blob), `mneme://guide` (this page), `mneme://status` (`status` as JSON). Subscribe to a document URI to get
`resources/updated` when it changes, or when a folder above it is created, moved or deleted. `resources/list_changed` says that files were added, removed or renamed, that a folder could not be
watched or was replaced, or that a root became unavailable or usable again.
