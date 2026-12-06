# EPIC-225: Built-in git

## Status

**Status:** Completed (2026-12-06)
**Created:** 2026-12-06

## Overview

Persephone ships its own git (the dugite-native build) for Windows x64 and Linux x64, so the git features work with no
git installed and are on by default. This is epic 1 of the
[git board catalogs roadmap](../reviews/git-board-catalogs-roadmap.md) (section 1, "Git engine"); the later epics build
the git board catalogs on top of the bundled git. Origin: [US-2288](../tasks/US-2288-built-in-git-board-catalogs/README.md).

## Goals

- The build downloads a pinned dugite-native release per platform, verifies its checksum, and packages it under
  `resources/git/` (outside the asar) through `extraResources`.
- One collaborator, `src/main/git-binary.ts` next to `git-service.ts`, finds the binary and builds every `simpleGit`
  instance with `binary` plus `unsafe.allowUnsafeCustomBinary` (and the environment the bundled build needs).
- Two roles: **catalog work** (epic 2 onward) always uses the bundled git, with `-c core.hooksPath= -c core.autocrlf=false`;
  the **working-copy features** (Changes view, Git Tree, Git Diff) use the system git when it is found and recent
  enough, else the bundled git. A setting can force either.
- `git.enabled` defaults to `true`. The settings page shows which git is in use and its version.
- The Linux build has a working credential store default for Git Credential Manager.
- The installer size impact is measured and recorded.

## Decisions (roadmap open items 2-4)

Made by the agent running this epic (the user delegates such decisions); the reasoning is kept here and in the roadmap.

1. **Minimum system git version (open item 2): 2.23.0.** The newest feature the working-copy code uses is `git switch`
   (2.23, August 2019); `git-service.ts` calls `switch`, `switch --detach` and `switch -c --track`. A floor above what the
   code needs would push users with a working older git onto the bundled one for no reason, and a lower floor breaks
   branch switching. The floor lives as one constant in `git-binary.ts`; a future working-copy feature that needs a newer
   git raises it there. Ubuntu 20.04 (2.25) and every supported Git for Windows pass.
   **Catalog work never uses the system git**, not even when it is newer: catalog code depends on behaviors measured
   with one specific build (`GIT_NO_LAZY_FETCH` from 2.44, non-cone sparse patterns, partial clone over Azure DevOps
   protocol v0), and on a known system config (Git Credential Manager, `schannel` on Windows). A known version is what
   makes those measurements hold on every machine. The user's global `~/.gitconfig` still applies to both roles.
2. **Installer size (open item 3): bundle git in the installer** (about +30 MB compressed), no download on first use.
   Reasons: the git features are on by default and must work offline and behind a company proxy on first launch; a
   first-use download needs its own progress and failure UI, a shipped checksum list, a retry path and a second update
   channel for the git build, all to save about 15% of an installer that is already about 196 MB. Measured (xz -6 of the
   extracted trees as an estimate of the installer delta): Windows 47.0 MB download, 110 MB / 375 files extracted, about
   30 MB compressed; Linux 67.5 MB download, 158 MB extracted (83 MB of it Git Credential Manager), about 45 MB
   compressed. Details in US-2289.
3. **Linux credential store (open item 4): `secretservice`**, set as `credential.credentialStore` in the bundled git's
   own system config (not by environment variable), so a user's `~/.gitconfig` value overrides it. Secret Service is the
   desktop keyring (GNOME Keyring, KWallet): encrypted at rest, persists across reboots, no extra prompts, and the .deb
   already depends on `libsecret-1-0`. `gpg` needs a configured GPG key and `pass`; `cache` forgets tokens after a
   timeout and means signing in again. A headless machine with no keyring can set `credential.credentialStore` itself.
   The Linux archive's own `etc/gitconfig` sets no `credential.helper`, so the same file also gets
   `credential.helper = manager` (as on Windows; otherwise the bundled GCM is never used) and
   `http.sslCAInfo = /etc/ssl/certs/ca-certificates.crt`, the Debian/Ubuntu system CA bundle that includes
   administrator-installed company CAs. dugite's JS sets `GIT_SSL_CAINFO` to its own `ssl/cacert.pem` instead; as an
   environment variable that would override a user's `http.sslCAInfo` and ignore company CAs, so Persephone does not
   set it. All of this is to verify on the Ubuntu VM (Linux test task).

4. **Existing users get git turned on once.** `saveSettings()` writes every value, so nearly every existing profile
   stores `"git.enabled": false` and a new default alone would change nothing for them. A one-time settings migration
   sets it to `true` when the file has `git.enabled: false` and no `git.binary` key (new in this release, written by the
   save the migration triggers, so the migration runs once). A later opt-out sticks. It overrides only a user who
   turned git on and then off again before the upgrade: rare, since the old default was off and the usual reason was
   "git is not installed", which no longer applies.

## Linked Tasks

| Task | Title | Status |
|------|-------|--------|
| [US-2289](../tasks/US-2289-bundle-dugite-git/README.md) | Download, verify and package dugite-native git | Done |
| [US-2290](../tasks/US-2290-git-binary-locator/README.md) | `git-binary.ts` locator and the two-role rule | Done |
| [US-2291](../tasks/US-2291-git-on-by-default/README.md) | Git on by default; the settings page shows the git in use | Done |

Order: US-2289 first (US-2290 needs the binary on disk to locate), then US-2290, then US-2291 (the settings page shows
what the locator reports).

## Not in this epic

- Any catalog command (epic 2). US-2290 only provides the catalog-role git factory and its flags.
- Testing on Linux. The Linux test task on the Ubuntu VM runs after epics 1-3 (see the roadmap's "Testing tasks").

## Notes

### 2026-12-06
- Epic created from the roadmap; decisions on open items 2-4 recorded above.
- All three tasks implemented and verified on Windows (see each task's verification notes). Completion: `/review` found
  no architecture issues; `/document` updated key-files, folder structure, state management and the release process;
  `/userdoc` updated five guides and the 5.0.25 notes; 17 packs translated (1818/1818).
- Still open for the Linux test task: the .deb's `resources/git` (symlinks, modes), Git Credential Manager with
  `secretservice`, the CA bundle path, and a private-repo clone with the bundled git.

