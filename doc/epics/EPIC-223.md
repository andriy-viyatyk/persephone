# EPIC-223: Kudu board (remote trees phase 5)

## Status

**Status:** Completed (2026-12-04)
**Created:** 2026-12-04

## Overview

Phase 5 of the [remote trees roadmap](../reviews/archive/remote-trees-roadmap.md). A new **Kudu** board in the
`persephone-boards` repo (`boards/kudu/`) lets the user save Azure App Service connections, open the app's `/home`
folder (`site/wwwroot`, `LogFiles`, …) as an Explorer tree through Kudu's file API (VFS), open and save remote files,
and copy or move files between that tree and local or other board trees. It covers App Service apps where SSH/SFTP is
not reachable, on Windows and Linux plans alike.

The host side is already complete: board trees, chunked writes, cross-tree transfer, file and folder watches, restore
after the window is ready and write state after a service restart all shipped in EPIC-217..EPIC-220. This epic is
expected to be board work only. A host change found during planning becomes its own `US-` task in this epic.

| Area | Today | File |
|---|---|---|
| FTP board (the pattern to copy) | Connections page, env-var records + secret vars, session pool with idle disconnect, `readRange`, staged chunked writes, file and folder watches by polling, `readOnly` root listing | `persephone-boards/boards/ftp/` |
| SSH board | Same pattern; temp-name writes; host-key trust from the page only | `persephone-boards/boards/ssh/` |
| Board trees | `persephone.treeProviders.register` (list/stat, optional mkdir/rename/delete/watch); Explorer shows only implemented actions | `src/module-service-host/tree-provider-dispatch.ts`, `src/renderer/content/tree-providers/ProxyTreeProvider.ts` |
| Board content | `persephone.providers.register` with `readRange`, chunked `beginWrite`, `watch` | `src/module-service-host/provider-dispatch.ts`, `assets/guides/boards/content-providers.md` |
| Cross-tree move | `TreeTransfer` copies, then deletes fully copied sources; needs no `rename` | `src/renderer/content/tree-providers/` |
| Bridge | `BOARD_BRIDGE_VERSION` 1.70.0; FTP and SSH boards need 1.68.0 | `src/shared/board-bridge-version.ts` |

**Kudu VFS API** (`https://<scm-host>/api/vfs/<path>`, rooted at the app's home folder: `D:\home` on Windows,
`/home` on Linux):

- `GET .../folder/` (trailing slash) returns a JSON array of entries: `name`, `size`, `mtime`, `crtime`, `mime`
  (`inode/directory` for folders), `href`, `path`.
- `GET .../file` returns the bytes with an `ETag`.
- `PUT .../file` writes the body; overwriting an existing file needs `If-Match` (an ETag or `*`), else `412`.
- `PUT .../folder/` creates a folder; `DELETE .../file` (with `If-Match: *`) deletes a file; deleting a non-empty
  folder needs `?recursive=true` where supported.
- **No rename or move.** No per-file stat other than the parent listing. `Range` support is unverified.
- Auth: a Microsoft Entra bearer token (`az account get-access-token`), or the app's publishing credentials over Basic
  auth (often disabled by Azure policy on newer apps).

## Goals

- **Exit:** against the mock VFS server on `persephone-vm`, save a connection, open its start folder as an Explorer
  tree, open, edit and save a remote file, create and delete a folder, copy a local folder in and a remote file out
  (one file larger than one write chunk), with a read-only connection showing no write actions; a file changed on the
  server updates its open page, and an open folder shows a file added on the server without a manual refresh.
- The Azure CLI sign-in path is implemented, but checked against a real App Service only by the user (roadmap
  decision 5).

## Linked Tasks

| Task | Repo | Title | Owner | Status |
|------|------|-------|-------|--------|
| BT-117 | persephone-boards | **Mock Kudu VFS server.** A small dependency-free Node server in `_test/kudu-vfs-mock/` (not shipped) that serves a folder over the VFS API: listings, file GET with `ETag`, `PUT` with `If-Match` rules (`412` on a missing one), folder create, file and recursive folder delete, Basic auth with a throwaway user. Switches: `Range` honored or ignored, a request delay, an upload size limit. Runs on `persephone-vm` as a user systemd unit, like the vsftpd test units. | Codex (plan + implement), Claude runs it on the VM | Done; deployed on the VM (user unit `kudu-vfs-mock`, port 8090) |
| BT-118 | persephone-boards | **Kudu board and connections page.** Scaffold `boards/kudu/` from the FTP board's page: name, SCM URL (an app name fills the default `https://<app>.scm.azurewebsites.net`), sign-in (**Azure CLI**, default, with an optional tenant; or **Publishing credentials**: user + password as a secret var), start folder (default `site/wwwroot`), writable switch. **Test connection** lists the start folder from the (possibly unsaved) form and reports the sign-in method that worked, never the account name. **Open** calls `persephone.openTree`. Manifest: `kudu/connection`, scheme `kudu`, `tree: true`, `service: true`. | Codex (plan + implement), Claude review | Done; live-verified |
| BT-119 | persephone-boards | **Kudu service: trees, files and watches.** Token from `az` (cached until shortly before expiry, refreshed once on `401`), the HTTP client with the host rule of decision 3, one `kudu:` provider: list, stat (parent listing), read, `readRange` (`Range` when the server answers `206`, otherwise read and cut), `writeBinary`, chunked writes spooled to a local temp file and sent as one streamed `PUT` on commit, mkdir, delete; write operations only for writable connections, `readOnly` on the root listing otherwise; file and folder watches by polling listings. | Codex (plan + implement), Claude review | Done; live-verified; Claude fixed the root `readOnly` flag and the folder-watch baseline |
| BT-120 | persephone-boards | **Verification and release prep.** Exit criteria on `persephone-vm` against the mock; README (sign-in, what the board can and cannot do, no rename), `WHATS-NEW.md`, screenshot with no personal data; translations of the board's `lang/` files. | Claude (runs on the VM), Codex docs + translations | Done; publish after 5.0.24 |

**Order:** BT-117 → BT-118 → BT-119 → BT-120. BT-117 and BT-118 may run in parallel; BT-118's Test connection and
BT-119 need the mock running.

## Epic-level decisions

Settled by Claude's recommendation; the user may override.

1. **Copy the FTP board's structure, not share code.** Boards are self-contained folders. The Kudu board copies the
   connections page, the env-var layout (`KUDU_CONNECTIONS` for records, `KUDU_<ID>_PASSWORD` for the secret), the
   staged-write and watch patterns, adapted to HTTP. No HTTP library: Node's `fetch`/`https` are enough, so no vendored
   bundle.
2. **Sign-in: Azure CLI first, publishing credentials second, no device-code login.** The service runs
   `az account get-access-token` (optionally `--tenant`) itself; the board's `service` permission already allows it, so
   `execute` stays off. `az login` (which offers device code) is the user's step; the board shows "Run `az login`" when
   the CLI has no account. A built-in device-code flow would duplicate the CLI and is dropped from the roadmap's "or".
3. **The Azure token goes only to Azure SCM hosts, over HTTPS.** The `az` token is an Azure Resource Manager token, far
   stronger than a file credential, so the service sends it only when the URL is `https:` and the host is an App
   Service SCM host (`*.scm.azurewebsites.net`, the regional `*.scm.<region>.azurewebsites.net` form, the US Gov and
   China clouds, and App Service Environment `*.scm.*.appserviceenvironment.net`); the exact suffix list is the plan's
   to verify. Publishing credentials may go to any host; an `http:` URL is allowed only with them and is labeled
   "unencrypted" on the page (that is what the mock uses).
4. **Pages persist the connection id only** (roadmap decision 2): `kudu://<connection-id>/<path>`, the path relative
   to the app's home folder. Links never name a host (roadmap decision 4).
5. **Read-only by default** (roadmap decision 3), the same Writable switch and per-write re-check as the FTP board.
6. **No rename.** VFS has none; the provider leaves `rename` out, so the Explorer hides it. Moving between trees still
   works (copy, then delete). Kudu's command API (`/api/command`) could run `mv`, but it is a remote shell, differs
   between Windows and Linux plans and cannot be tested on the mock; it stays out.
7. **Saves overwrite.** Writes send `If-Match: *`. A server change while a file is open reaches the page through the
   file watch, like the other remote boards; using the read's `ETag` to refuse a stale save is a later idea, because the
   provider write path carries no read version.
8. **No bridge change.** `minAppVersion` 5.0.24 and `minBridgeVersion` 1.68.0, like the FTP board; it publishes with
   them after 5.0.24.

## Out of scope

- Device-code sign-in inside the board, managed identities, service principals entered in the board.
- Rename, the command API, `/api/zip` folder upload/download, deployment (`/api/zipdeploy`) and log streaming
  (`/api/logstream`; see the roadmap's "Live log tail").
- Remote search, timestamps and permissions on upload.
- Finding apps through `az webapp list` (a later convenience for the connections page).

## Concerns

- **Upload size.** Kudu may cap a single `PUT` (front-end request limits); chunked writes end in one request. The mock
  has a size-limit switch so the error path is exercised; the real limit is unknown until the user tries a real app.
- **The 10-second commit deadline.** `writeCommit` and `writeBinary` each get 10 seconds from the host
  (`src/shared/provider-operation-policy.ts`). With no server-side rename, the commit is the whole upload, so a file
  that takes longer reports a timeout. The board never cuts off a `PUT` in flight (a cut body would truncate an existing
  file); the upload may still complete after the timeout. BT-120 measures what fits; a longer host deadline for commits
  is a possible later Persephone task.
- **A failed `PUT` mid-stream** may leave a partial file on the server: VFS has no temp-name-then-rename. The README
  says so; the spool keeps local aborts from reaching the server at all.
- **`Range` support** is unverified on real Kudu; `readRange` must work both ways, and reading and cutting large files
  is slow. The mock tests both.
- **Token lifetime.** Tokens last about an hour; a long transfer may cross expiry. Refresh before each request when
  near expiry, retry once on `401`, never loop.
- **`az` on Windows** is `az.cmd`; spawning it needs the platform's shell rules, and a missing CLI must produce a clear
  message, not a spawn error.
- **Polling cost.** Every watched file is a parent-folder listing over HTTPS; poll intervals are a grouped constants
  block, longer than FTP's, and polling stops when unwatched.
- **Testing never touches the customer's servers or subscriptions** (roadmap decision 5). The mock on the VM is the
  only test target; a real App Service is the user's own step.
- **Secrets** (tokens, passwords) are never logged; errors name the connection, not the credential.
