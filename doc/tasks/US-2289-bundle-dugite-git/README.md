# US-2289: Download, verify and package dugite-native git

## Goal

Prepare the build to ship pinned dugite-native Git for Windows x64 and Linux x64 under `resources/git/`, outside the asar. This is task 1 of [EPIC-225](../../epics/EPIC-225.md); runtime selection belongs to US-2290.

## Background

The epic chooses a bundled binary for offline first use and Linux Git Credential Manager's `secretservice` store in bundled system configuration, overridable by user configuration. Persephone needs binaries, not dugite's JavaScript API.

### Release and archives

The [v2.56.1 release](https://github.com/desktop/dugite-native/releases/tag/v2.56.1) names commit `238326e`, Git 2.56.1, Git for Windows 2.56.1.windows.1, Git LFS 3.8.1 and GCM 2.9.1. The archive URLs and published SHA-256 values are:

| Target | Archive URL | SHA-256 |
|---|---|---|
| win32-x64 | https://github.com/desktop/dugite-native/releases/download/v2.56.1/dugite-native-v2.56.1-238326e-windows-x64.tar.gz | `e9fa2c78952aa2c2154c26dbd4999f93269896e9fc902fa9fe840412d4ffdb04` |
| linux-x64 | https://github.com/desktop/dugite-native/releases/download/v2.56.1/dugite-native-v2.56.1-238326e-ubuntu-x64.tar.gz | `e5bc3e8e80b57a5bcd8da18d59b23f5b39533d19019ac1d50b0bd34f051d111d` |

The Windows archive hashes to the published value. Its `etc/gitconfig` sets `core.symlinks=false`, `autocrlf=true`, `fscache=true`; interactive color and UI auto; `packSizeLimit=2g`, HTML help, astextplain text conversion, rebase autosquash, Git LFS clean/smudge/process filters, credential helper `manager`, `http.sslBackend=schannel`, `schannelUseSSLCAInfo=false`, and `credential.https://dev.azure.com.useHttpPath=true`. Preserve it unchanged. Windows includes `LICENSE.txt`, `ucrt64/doc/git-credential-manager/LICENSE` and `NOTICE`, and dependency licenses under `ucrt64/share/licenses` and `usr/share/licenses`.

The reviewer downloaded the Linux archive outside the sandbox: 67,476,577 bytes, SHA-256 matching the value above. It contains 342 entries: 125 files, 148 symlinks and 69 directories, totaling 157,892,883 logical file bytes. The `libexec/git-core/git-*` builtins are symlinks to `git`, not hardlinks; electron-builder recreates symlinks and the .deb retains them, avoiding a builtins copy blow-up.

Linux Git Credential Manager is `libexec/git-core/git-credential-manager` (83,205,255 bytes, self-contained .NET), with `libexec/git-core/libSkiaSharp.so` (9.2 MB). Git LFS is 14 MB, `bin/git` is 4.3 MB, and `ssl/cacert.pem` is present. The archive contains no license files. Its 630-byte `etc/gitconfig` contains a comment, `[include] path = /etc/gitconfig`, and `[credential "https://dev.azure.com"] useHttpPath = true`. It has no `credential.helper`, so GCM is unused unless configured.

The repository has no general third-party notice pattern: `assets/vendor/onnxruntime-web/LICENSE` and `assets/vendor/dtln-aec/LICENSE` keep licenses beside their payloads. Preserve the Windows tree and ship the component notice below.

### Size

| Platform | Download | Extracted | xz -6 estimate |
|---|---:|---:|---:|
| Windows x64 | 47.0 MB (47,024,188 bytes) | 110 MB (109,970,167 bytes) / 375 files | 30.3 MB (30,335,300 bytes) |
| Linux x64 | 67.5 MB (67,476,577 bytes) | 158 MB / 342 entries | 45.5 MB (45,536,528 bytes) |

Decimal MB, rounded. Each estimate recompresses the decompressed tar with xz preset 6; actual installer compression varies. GCM accounts for most of the Linux payload. Persephone 5.0.24 was 196 MB for the Windows installer and 174 MB for the .deb.

### Dugite 3.3.3 relocation contract for US-2290

The tagged upstream [`lib/git-environment.ts`](https://github.com/desktop/dugite/blob/v3.3.3/lib/git-environment.ts) resolves the binary to `<gitDir>/cmd/git.exe` on Windows and `<gitDir>/bin/git` on Linux. It starts with process environment and applies caller overrides through `EnvMap`. It sets `GIT_EXEC_PATH` to an existing override resolved to an absolute path, otherwise Windows x64 `<gitDir>/ucrt64/libexec/git-core` or Linux `<gitDir>/libexec/git-core`.

On Windows x64 it prepends `<gitDir>/ucrt64/bin;<gitDir>/ucrt64/usr/bin;` to PATH; it leaves system config selection to Git. On Linux it sets `GIT_CONFIG_SYSTEM=<gitDir>/etc/gitconfig` only when absent, `GIT_TEMPLATE_DIR=<gitDir>/share/git-core/templates`, and `PREFIX=<gitDir>`. It sets `GIT_SSL_CAINFO=<embeddedGitDir>/ssl/cacert.pem` only when neither `GIT_SSL_CAINFO` nor `LOCAL_GIT_DIRECTORY` is set. It adds no Linux PATH entries. `LOCAL_GIT_DIRECTORY` selects a custom root.

These are upstream facts; US-2290 owns runtime policy. It must arrange for the bundled Linux config to be read and must **not set `GIT_SSL_CAINFO`**: dugite's embedded CA environment variable would override the user's `http.sslCAInfo` and omit administrator-installed company CAs. The bundled config instead selects the Debian/Ubuntu system CA bundle, which user global config can override. Verify helper, secretservice and CA behavior on the Ubuntu VM.

### Packaging and ignore evidence

`node_modules/app-builder-lib/out/platformPackager.js:134-145,202` constructs resource matchers with target architecture and platform-specific options. `node_modules/app-builder-lib/out/fileMatcher.js:39-43,221-253` expands `from` and `to`, then appends top-level and platform-specific patterns; platform `extraResources` **merge** with the top-level list. `node_modules/app-builder-lib/out/util/macroExpander.js:18-23,34-35` expands `${arch}`, but `${platform}` is the **host** `process.platform`, not the packaging target; `${os}` comes from the target (`platformPackager.js:571-572`). Use explicit `win.extraResources` and `linux.extraResources` sources. Missing source directories only produce a warning (`fileMatcher.js:270-274`), so fetching must fail the build on failure.

`node_modules/builder-util/out/fs.js:135-185,217-218,245-263` can copy or hardlink files, preserves executable modes and recreates symlinks; the reviewer reports the .deb retains the Linux archive's symlinks. Release Linux runs on `ubuntu-24.04` in `.github/workflows/publish.yml`, so native extraction retains modes and links. Linux CI runs UI tests with `--prod`, invoking `scripts/build-prod.mjs` via `integration-test/lib/launcher.mjs:139`, but does not invoke electron-builder or create a package.

`.gitignore:65` already ignores `.cache`. Add an explicit `/.cache/dugite-git/` entry as requested to document ownership, although it is redundant. `eslint.config.mjs:729` has no cache ignore and its `**/*.ts` / `**/*.tsx` scope can traverse the tree; add `.cache/dugite-git/**` to its global ignores. `tsconfig.json` includes only `src/**/*`, so it does not include this cache and needs no change.

## Implementation Plan

- [x] `scripts/fetch-git.mjs` owns target selection, pins, verification, extraction, Linux config and cache validity. Reuse the build-script convention in `scripts/build-prod.mjs`, Node `fetch`, `crypto.createHash`, filesystem and `child_process`, and system `tar` for `.tar.gz`; add no dugite dependency. Default to the host platform and x64, accept explicit `win32-x64` or `linux-x64`, and fail on unsupported targets. Refuse `linux-x64` on Windows with a clear error because Windows extraction cannot preserve the Linux symlinks and modes. Permit `win32-x64` on Linux. Linux release packaging runs natively on the Linux runner.
- [x] Stream the download to a temporary file, follow release redirects, fail on HTTP errors or a SHA-256 mismatch, and extract only the verified archive into `.cache/dugite-git/{win32-x64,linux-x64}` (old tree removed first; no staging rename, see the implementation note). Patch Linux config as below. Write marker JSON `{ release, sha256, configRevision }` last; on failure remove the archive and the partial tree. Skip on a later run only when the marker matches the pins and config revision and the target executable (`cmd/git.exe` or `bin/git`) exists; otherwise rebuild. Add a header comment explaining that deleting `.cache/dugite-git` repairs a manually damaged cache. Preserve the Windows tree and its config unchanged.
- [x] Append the following to Linux `etc/gitconfig`, keeping its original `[include]` first. `helper = manager` matches Windows and lets Git resolve `git-credential-manager` through `GIT_EXEC_PATH`; `secretservice` implements EPIC-225 decision 3. The system CA bundle includes administrator-installed company CAs; a user's `~/.gitconfig` can override these settings. The .deb is the only Linux target, so `/etc/ssl/certs/ca-certificates.crt` is appropriate. All three settings are **to be verified on the Ubuntu VM**.

```ini
# Before: existing [include] /etc/gitconfig, then Azure credential section.
# After: preserve them and append:
[credential]
    helper = manager
    credentialStore = secretservice
[http]
    sslCAInfo = /etc/ssl/certs/ca-certificates.crt
```

- [x] Add `/.cache/dugite-git/` to `.gitignore` for an explicit cache entry, and `.cache/dugite-git/**` to global `ignores` in `eslint.config.mjs`; leave `tsconfig.json` unchanged.
- [x] `electron-builder.yml` owns payload placement. Keep top-level `extraResources` intact; add explicit platform `extraResources` as shown below. Source directories contain the archive root, with no additional nesting. Build each target with its own cache, not the host macro. Include the Windows license files and separate notice. Add `ca-certificates` to `deb.depends` for the Linux CA bundle.

```yaml
# Before: win/linux have extraFiles only; common extraResources holds assets.
# After: add alongside each existing extraFiles list:
win:
  extraResources:
    - from: .cache/dugite-git/win32-x64
      to: git
linux:
  extraResources:
    - from: .cache/dugite-git/linux-x64
      to: git
```

- [x] `package.json` owns command orchestration. Add `"git:fetch": "node scripts/fetch-git.mjs"`. Prefix `dist`, `dist:zip`, `dist:publish` with `npm run git:fetch -- win32-x64 &&`, and `dist:linux` with `npm run git:fetch -- linux-x64 &&`, before the existing production build. Windows publishing already calls `dist:publish`; add `npm run git:fetch -- linux-x64` before `npm run build-prod` in the separate direct Linux packaging step in `.github/workflows/publish.yml`. No change to `.github/workflows/linux-ci.yml`.

```json
// Before
"dist:linux": "node scripts/build-prod.mjs && electron-builder --linux --x64"
// After
"dist:linux": "npm run git:fetch -- linux-x64 && node scripts/build-prod.mjs && electron-builder --linux --x64"
```

- [x] Keep `scripts/dev.mjs` unchanged: development should not unexpectedly download 47–67 MB or fail to start offline. Developers run `npm run git:fetch` explicitly to exercise the bundled build. US-2290 should use system Git for dev working-copy operations when cache is missing, and report bundled Git unavailable for catalog operations rather than changing their pinned-engine rule.
- [x] Add the single `assets/vendor/dugite-git/NOTICE.md`, shipped through the existing assets `extraResources`. List each component, exact version, license and tagged source URL:

  | Component | Version / license | Tagged source |
  |---|---|---|
  | Git | v2.56.1 / GPL-2.0 | https://github.com/git/git/tree/v2.56.1 |
  | Git for Windows (Windows build) | v2.56.1.windows.1 / GPL-2.0 | https://github.com/git-for-windows/git/tree/v2.56.1.windows.1 |
  | dugite-native | v2.56.1 / MIT | https://github.com/desktop/dugite-native/tree/v2.56.1 |
  | Git Credential Manager | v2.9.1 / MIT | https://github.com/git-ecosystem/git-credential-manager/tree/v2.9.1 |
  | Git LFS | v3.8.1 / MIT | https://github.com/git-lfs/git-lfs/tree/v3.8.1 |

  Note that Windows carries its own license files under `resources/git`.
- [ ] Manual Windows checks after implementation: run `npm run git:fetch -- win32-x64` twice and confirm the second skips; run `.cache/dugite-git/win32-x64/cmd/git.exe --version` and confirm 2.56.1; temporarily use an incorrect pinned SHA and confirm failure leaves no cache; confirm `npm run git:fetch -- linux-x64` on Windows is refused. Restore the correct pin after the negative check. No unit tests or harnesses. Do not run build-prod or dist while the current development app is running.

### For the Linux VM test task

- Fetch `linux-x64` on Linux and verify the packaged .deb contains Git outside asar, with executable modes and symlinks intact, and check installed size.
- Verify `credential.helper=manager` resolves GCM, `credential.credentialStore=secretservice` works with the desktop keyring, and user global configuration overrides both.
- Verify `http.sslCAInfo` uses the Debian/Ubuntu system CA bundle including administrator-installed CAs, and user config can override it; check US-2290 does not set `GIT_SSL_CAINFO`.

The new rules belong to the fetch script, packaging config and existing npm/workflow entry points; no existing reusable repository helper handles archive verification, so reuse Node's crypto/stream/filesystem primitives and system tar. No protocol, board rules, roadmap god-file additions, import-zone exceptions, async-import workaround or wrapper are involved.

## Concerns

- US-2290 must apply the relocation environment and ensure the bundled Linux config is read, without setting `GIT_SSL_CAINFO`; helper, credential store and CA decisions need the Linux VM checks above.
- The marker and executable check establish a completed matching extraction, not ongoing integrity of every file. Delete `.cache/dugite-git` after manual damage to force a fresh verified download.

## Acceptance Criteria

- [ ] Pinned archive download fails closed on HTTP, checksum, extraction or unsupported target errors; a matching marker and executable skip the second run, and missing or stale markers rebuild.
- [ ] Windows refuses a Linux fetch clearly; Linux config preserves its system include and appends the three decided settings, and Windows config remains unchanged.
- [ ] Each Windows and Linux packaging path fetches the correct platform tree; existing resources remain; Git and its notice are outside asar; .deb depends on `ca-certificates`. No runtime locator, settings or UI changes.
- [ ] Windows manual checks above pass; Linux packaging, credentials and CA checks are recorded for the Linux VM test task.
- [ ] No unit tests or test harnesses, no new dugite dependency, and no destructive build while the development app is running.

## Files that need no changes

`src/main/git-binary.ts` (new locator, US-2290), `src/main/git-service.ts`, settings schema and settings UI (US-2290 / US-2291); `scripts/dev.mjs`, `.github/workflows/linux-ci.yml`, and `tsconfig.json` (decisions above); `doc/active-work.md` and `doc/epics/EPIC-225.md` (entries already exist).

## Files Changed summary

| File | Planned change |
|---|---|
| `scripts/fetch-git.mjs` | New verified download, extraction, Linux config and cache owner |
| `.gitignore`, `eslint.config.mjs` | Explicit Git cache and ESLint global ignores |
| `package.json` | Fetch script and four packaging prefixes |
| `electron-builder.yml` | Platform resources mappings and `ca-certificates` dependency |
| `.github/workflows/publish.yml` | Fetch for direct Linux packaging |
| `assets/vendor/dugite-git/NOTICE.md` | Third-party attribution and exact tagged source links |

## Implementation notes (2026-12-06, reviewer)

- `tar` runs from the cache folder with relative paths: GNU tar from Git Bash (first on PATH in this environment)
  reads `C:\...` as a remote host ("Cannot connect to C: resolve failed").
- Renaming a staging folder into place failed with a persistent `EPERM` on Windows (still failing after 20 s, also from
  PowerShell) while the dev server runs; a watcher holding handles inside the repository is the likely cause. The script
  now extracts straight into the target folder and writes the marker last, so an interrupted run leaves no marker and
  the next run rebuilds.
- Manual Windows checks passed: first `npm run git:fetch -- win32-x64` downloaded, verified and installed; the second
  printed "Using verified win32-x64 Git cache"; `.cache/dugite-git/win32-x64/cmd/git.exe --version` printed
  `git version 2.56.1.windows.1`; a copy of the script with a wrong SHA-256 failed with "SHA-256 mismatch" and left the
  valid cache untouched; `npm run git:fetch -- linux-x64` on Windows is refused with a clear error.
- Not run: `npm run dist` / `dist:linux` (a dev Persephone was running; build-prod wipes its build). The packaged
  `resources/git` placement is verified by reading `electron-builder.yml` only; the Linux items are listed above for the
  Linux VM test task.
