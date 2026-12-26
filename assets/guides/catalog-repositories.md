---
title: "Catalog Repositories"
audience: user
summary: "Add Git repositories to discover, publish, release, and install boards, toolsets, and site extensions across computers."
---

# Catalog Repositories

Catalog repositories are Git repositories that list reusable boards, Agent Tools toolsets, and
Browser site extensions. You can use one repository for all three kinds, or keep them in separate
repositories. Persephone loads toolset and site-extension listings when you open a view that shows
them (their Search tabs, **Tools**, or **Site extensions**); it does not check those catalogs on a
schedule.

## Add a repository

Open **Tools & Editors** > **Search**. The left panel lists **All** and your registered repositories;
choose **Add repository**, then enter the repository URL, branch (usually `main`), and an optional
name to show in Persephone. Confirm the repository when asked. Persephone fetches it only after you
confirm; the first refresh may open a sign-in window if the Git host requires authentication.

The repository needs at least one commit; a new repository with only a README is enough. It does
not need a catalog file yet: until it has one, it lists nothing, and publishing the first item of a
kind creates that kind's catalog file described below. In the Search repository list, choose a
repository to see its branch, item counts, most recent load time, errors, and any available web link.
Use its context menu to enable or disable it, refresh it, change its priority, open its repository
page, or remove it. **All** searches every enabled repository. Error badges remain visible beside
repositories in the list, and the fixed footer shows operation status and retry actions. A refresh
updates the board catalog and reloads the toolset and site-extension catalogs from enabled sources.

## The three catalog files

Each catalog file is a JSON object with `schemaVersion: 1` and an array of entries. Every entry has
an `id` and a repository-relative `path`; the final path segment must match the ID. IDs and paths
must be unique within that catalog. The same ID can be used for different kinds.

| Kind | File | Entry array | Default item folder | Release tag |
|---|---|---|---|---|
| Board | `catalog.json` | `boards` | `boards/<id>` | `<id>-v<version>` |
| Toolset | `tools-catalog.json` | `toolsets` | `tools/<id>` | `tools/<id>/v<version>` |
| Site extension | `extensions-catalog.json` | `siteExtensions` | `site-extensions/<id>` | `extensions/<id>/v<version>` |

For example, these are the three catalog files for items using their default paths:

```json
// catalog.json
{
  "schemaVersion": 1,
  "boards": [{ "id": "weather", "path": "boards/weather" }]
}
```

```json
// tools-catalog.json
{
  "schemaVersion": 1,
  "toolsets": [{ "id": "weather-tools", "path": "tools/weather-tools" }]
}
```

```json
// extensions-catalog.json
{
  "schemaVersion": 1,
  "siteExtensions": [{ "id": "weather-site", "path": "site-extensions/weather-site" }]
}
```

The `//` labels above identify the filenames; JSON files themselves must not include those comment
lines. You may choose another relative folder path, as long as it ends with the exact item ID.

Each item kind has its own release-tag format. Versions use strict semantic versioning, such as
`1.2.3`; a pre-release can use a suffix such as `1.2.3-rc.1`. For example, version `1.2.3` uses
these tags:

```text
weather-v1.2.3
tools/weather-tools/v1.2.3
extensions/weather-site/v1.2.3
```

At a release tag, the item's manifest version must match the version in the tag. Catalogs can
contain both stable and pre-release tags. Search installs the latest stable release by default.

## Publish and release an item

Publishing adds a local item to a selected enabled repository and creates its catalog entry. The
publish dialog lets you choose the repository, review the files, and set the version. Files such as
`node_modules`, logs, and local data are excluded by default. Files and folders whose name starts with
`.env`, in any letter case, are never published, also when you tick them. If the catalog folder
already contains one, Push and Release are refused until you delete or rename the local file. Review
the selected files before publishing; do not add secrets.

- **Board:** Open the board's **Board Info** page and choose **Publish**. After it is linked to a
  Git source, Board Info also offers **Push** for changes and **Release** for a new version. See
  [Publishing a board you built](./boards/published-boards.md#publishing-a-board-you-built) for
  board-specific details.
- **Toolset:** In **Tools & Editors** > **Tools**, choose **Publish toolset…** on a valid local
  toolset.
- **Site extension:** In **Tools & Editors** > **Site extensions**, choose **Publish site
  extension…** on the card of a valid local extension.

A published toolset or extension stays in its folder and then counts as installed from that
repository: like one installed from Search, its row or card offers **Release toolset…** or
**Release site extension…**, and you can remove it.

Release creates a Git tag in the format for that kind, in the repository the item belongs to.
Choose a valid, newer semantic version. The dialog suggests the manifest's version if it is higher
than the installed one, otherwise the next patch version. You can add release notes. If you choose the pull-request option, merge the request before relying on the published
change; a release requested through a pull request is tagged after you run Release again for the
merged version. A direct push can be refused by the repository host; the dialog lets you retry as a
pull request.

Before anything is sent, the Push or Release dialog lists:

- untracked files, with checkboxes;
- changed files that are sent automatically, marked **modified**, **deleted**, or **not on this computer, stays as published**.

If the files change after the list was made, nothing is sent: check the new list and submit again. A file keeps its
executable mark. On Windows, a new file is marked executable when it starts with `#!`.

You can push and release to a disabled repository; it stays disabled. If the catalog no longer lists the item, nothing
is pushed. If the repository moved the item to another folder, update the item first. If a pull request is made but the
version in your manifest could not be written, the dialog says so: set it yourself.

## Install on another computer

On the other computer, add the same repository in **Tools & Editors** > **Search**. Select the
repository on the left, or choose **All**, then select the **Boards**, **Tools**, or **Site
extensions** sub-tab. Use Refresh if the item does not appear yet, then choose Install on its result.
Search installs the latest stable release. For a board, open its Board Info page to review the
available versions.

Nothing runs until you agree to it. A board must be registered or trusted before it is offered as
an editor. For a toolset or site extension, the **Install** question lists what it declares (tools
and environment variable names, or hosts and request rules), and confirming it installs **and
trusts** the item. Toolsets run programs with your user permissions, and site extensions run scripts
on their listed websites, so confirm only access you understand. Installing an item does not automatically install it on your
other computers; add the repository and install it on each computer separately.

## Update and remove

When the repository has a newer stable release, an installed toolset or extension offers **Update**.
Tracked files you have edited block the update. An item that the repository moved to another folder still gets its updates.

**Remove** (on a toolset row) or **×** (on an extension card) asks first, and the question says what
happens to the folder. An installed item's folder is deleted permanently, with its trust. An item you
published from this computer is only unregistered (its trust is removed) and its folder stays. An
older site extension install whose origin is unknown also stays; its card then deletes it. A removed
toolset must be registered again before you can publish it again, and publishing changed files over
an already published entry is refused ("occupied").

Removing a toolset also stops its running tools.

### When a download or change fails

This applies to installs, updates and version switches of boards, toolsets and site extensions.

- While files download, the progress message offers **Cancel**. The item then stays as it was.
- A download stops after three minutes without any data. A slow download goes on.
- A failed install or switch puts the old files back, and your own files are left alone. A failed update does too, also
  when you are offline.

| Message says | What to do |
|--------------|------------|
| Another Git process is still working on this item | Try again when it has finished. |
| Local files in the item folder are in the way | Nothing was changed. Move or rename those files. |
| The server sent nothing, or took too long to answer | Check the connection and try again. |
| The repository no longer has a file of this version | Refresh the catalog and try again. |
| These files could not be put back | Check the listed files. |
| The item folder is a link | Put the real folder there, or delete the link. |
| A folder or file inside the item is a link | Remove the link and try again. |

Persephone does not change a linked item folder, or an item with a link inside, because Git would write and delete files
outside it. A linked folder or mapped drive *above* the item folder works.

An entry in the repository list that cannot be read is skipped and kept in the file, and a message says so. Your other
repositories keep working.

If you delete the folder yourself, Persephone forgets the install, so you can install the item again.
Removing a repository in **Search** keeps the installed folders and makes those items local.

For item-specific guidance, see [Boards](./boards/index.md), [Agent Tools](./agent-tools.md), and
[Site Extensions](./site-extensions.md).
