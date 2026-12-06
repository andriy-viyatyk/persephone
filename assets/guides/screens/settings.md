---
title: "Settings"
audience: both
summary: "Where Settings lives, how its sections work, and the settings that affect Persephone's screens and services."
screen: "settings"
editorId: "settings-view"
---

# Settings

**Microphone Audio** controls cleaning and per-device resonance cuts for managed capture. Changes
can affect Wake Word recognition; re-record enrollments.

Settings opens from the Menu Bar gear icon, `[data-name="menubar-settings"]`. Its fixed two-level
**Content** tree sits left of scrollable section panels. Built-in sections are grouped under
General, Editors, Browser, and Integrations. Trusted or bundled boards can add panels under
Editors (custom editors) or Boards.

Through MCP, `settings.sections` lists built-in settings. `settings.highlight(key)` opens Settings
and points to the containing section; `key` is a setting key, not a DOM selector. Board settings
use the board bridge, not `app.settings`.

## Layout

```
+---------------------------------------------------------------------+
| [Content tree]             | [section panels]                       |  fixed tree at left; panels scroll at right
|   General                  | [section panels]                       |  one outlined panel per section
|   Editors                  | ...                                    |
|   Browser                  |                                        |
|   Integrations             |                                        |
|   Boards (when available)  |                                        |
| [View Settings File]       |                                        |  bottom of Settings content
+---------------------------------------------------------------------+
```

The Content tree has two levels: groups and sections. Groups start expanded. Select a group or
section to scroll to its content; scrolling the panels updates the selected section.

### User-facing label → `elements` name

- Settings root → no entry: region root; the content anchor is addressable
- Content tree → `settings-content-tree`
- Settings content → no entry: two-pane region containing the tree and panel scroll surface
- Theme → `theme`
- Language → `language`
- Window Behavior → `window.close-to-tray`
- Voice Typing → `voice-typing.shortcut`, `voice-typing.translate-shortcut`, `voice-typing.auto-stop-silence-ms`, `voice-typing.auto-stop-inactivity-ms`
- Microphone Audio → `microphone.clean`, `microphone.attenuation-db`, `microphone.notches`
- Editor Behavior → `editor.word-wrap`
- Browser Profiles → `browser-profiles`, `browser-default-profile`, `browser-translate-target`, `browser-default-bookmarks-file`, `browser-incognito-bookmarks-file`, `browser-windows-sso`, `tor.exe-path`, `tor.socks-port`, `tor.bookmarks-file`
- Links → `link-open-behavior`
- Site Extensions → `site-extensions.path`, `site-extensions`
- Default Browser → no entry: section has no catalog setting row
- File Search → `search-extensions`, `search-exclude`
- Clipboard → `clipboard.enabled`, `clipboard.max-items`
- MCP Server / Mneme → `agent-tips.enabled`, `mcp.enabled`, `mcp.port`, `main.scripting.enabled`, `mneme.enabled`, `mneme.port`
- Git Integration → `git.enabled`, `git.binary`
- Board Environment Variables → `board-vars.file`
- Script Library → `script-library.path`
- Video Player → `vlc-path`, `video-stream.port`
- Terminal → `terminal.command`
- View Settings File → `settings-view-file`

### When Settings panels are expanded and visible

```
+---------------------------------------------------------------------+
| [Content tree]             | [section panel]                         |  tree remains fixed while panels scroll
|                            | [section panel]                         |
| [View Settings File]       | [section panel]                         |  bottom of Settings content
+---------------------------------------------------------------------+
```

## Theme

The Theme panel groups built-in themes under **Dark** and **Light**, and saved custom themes under
**Custom**. Select a tile to apply and save that theme as the app's active theme. Each tile has an
Edit pencil action; Edit first activates the selected theme, then opens it in the Theme Editor board.
Custom tiles also have a delete action that asks for confirmation. The Custom group ends with a **+**
tile for creating a theme from the active theme without changing the current appearance. Edit and
New use the installed Theme Editor board capability. If no handler is available, Persephone opens
**Tools & Editors → Search boards** and explains how to find and install Theme Editor. If the board
does not respond, Settings reports a timeout separately.

## Language

In **General → Language**, choose **Automatic** to use the first supported language from your
system preferences, or choose a language pack from the list. Each shows its native and English name
and translation completeness. Load a compatible `<code>.lang.json` in `data\languages\` (Windows:
`%APPDATA%\persephone\data\languages\`; Linux default: `~/.config/persephone/data/languages/`).
Profiles and XDG configuration can change the root. Reopen Settings or restart to refresh the list.
Choosing a language saves the setting and immediately reloads all
open windows; their pages are restored afterward. If no preferred language is available, Automatic
uses English. Persephone includes 17 built-in translations alongside English. Ask your agent to add
a language, update a pack, or fix a translation; the agent can validate changes before saving them.
When a translation pack is active, Monaco's own widgets use a translation for languages Monaco
ships; otherwise those widgets remain in English. Number formatting, byte sizes, and relative day
labels use the active locale when one is available.

## Editor Behavior

The **Editor Behavior** section contains **Enable Word Wrap by default**, which is off by default.
It controls the initial wrapping state only when a newly shown Text Editor page has no saved page
state. Existing Text Editor pages keep their own persisted Word Wrap choice; use the Text Editor's
toolbar toggle to change one of those pages.

## Git Integration

Git is on by default, and Persephone includes Git. **Git for working copies** selects the executable
for Git Tree and Git Diff. **Automatic** prefers system Git 2.23.0 or newer, then falls back to
bundled Git; **System git** or **Bundled git** force that choice. When enabled, this section shows
the executable and version, with any fallback or availability reason.

## Voice Typing

In **General > Voice Typing**, configure separate shortcuts for language-preserving dictation and
translation to English. Press a shortcut with at least one modifier while its field is focused, or
tap right `Ctrl` for normal dictation and `Shift` + right `Ctrl` for translation. Shift can be held
before or after right `Ctrl`; another key during the tap cancels capture. The two settings cannot
use the same shortcut. Each field's **Reset to default** restores `Alt+V` or `Alt+Shift+V`,
respectively. The translation field's help button explains the quality hint: the Speech to Text model may leave
parts of long or mixed-language phrases untranslated.

**Stop voice typing and dictation boards after silence** defaults to **Off (0)**. Choose 2, 3, 5,
or 10 seconds to stop after that much microphone silence, once speech has been committed and no
utterance is pending. The setting applies to Voice Typing and dictation boards that use the shared
setting, including Agent Chat. See [Keyboard Shortcuts](../shortcuts.md#voice-typing) for how to use
dictation and the Speech to Text board requirement.

**Stop voice typing when nothing is being transcribed** defaults to **Off (0)**. Choose 2, 3, 4, 5,
10, 15, or 30 seconds with no new draft or committed text from the provider. This timer starts when
recording begins and ignores microphone level, so it can stop a session when the room is noisy or
you never speak. It applies only to providers that return live transcription; slower computers or
CPU transcription may need a longer interval. This setting applies to Voice Typing; the silence
setting above is the one shared with compatible dictation boards.

## Microphone Audio

In **General > Microphone Audio**, **Clean microphone audio** enables local noise suppression for
Persephone-managed microphone capture with DTLN. A consumer requesting computer sound cancellation
also runs DTLN noise removal when cleaning is off. **Attenuation limit** bounds suppression using
each frame's RMS in dB; enter `0` for unlimited attenuation. Select a microphone under **Resonance settings for** to manage
its profile. The current system default is selected when it can be identified; profiles are saved
per microphone and resonance reduction is off by default. Enabling it exposes frequency, Q, and cut
controls for that microphone. Frequencies must be from 20 to 7,999 Hz; saved notch profiles outside
that range are ignored when settings are loaded or changed. These settings affect the managed audio
service and local dictation capture; direct microphone capture started by a board is outside this
service. Wake Word recognition
may change when the capture processing changes, so re-record its enrollment afterward.

On Windows, Transcript microphone capture and voice typing request an internal computer-audio
reference. Transcript Both reuses its computer capture and leaves the separately labelled computer
stream unchanged. If the reference fails, cleaning
continues without echo cancellation and Settings reports the failure; if the model fails, audio
continues unfiltered. The active recording UI indicates these private captures.

## Clipboard history

The **Clipboard** section has an opt-in **Enable clipboard history** toggle and a **Maximum history
items** limit of 1–1000 (100 by default). When enabled, supported text, HTML, images, and file lists
are recorded for the [Clipboard panel](./sidebar.md#clipboard), including copies from Text
Editor/Monaco and Browser. Capture depends on the system clipboard. History is offered on Windows
only; GNOME Wayland has no supported clipboard-watch API. Secrets may remain on disk. Linux hides
these settings and marks restored panels unavailable without loading history.

## Browser site permissions

In **Browser → Browser Profiles**, each regular profile row, including **Default**, has a **site
permissions** button. Open it to review saved decisions grouped by site. Choose a permission entry
under a site to remove that choice and return it to **Ask**, or choose **Revoke all site
permissions** to clear all saved choices for that profile. These controls apply to regular profiles;
Incognito and Tor choices exist only in memory for their session and do not appear in this review.
See the [Browser guide](../editors/browser/index.md#site-permissions-and-prompts) for how to set a site's
permissions from the URL bar.

## Site Extensions

Under **Browser → Site Extensions**, **Browse...** selects the folder containing your site
extensions and **Use default** returns to the default data folder. Changing the folder drops all
trust decisions; extensions in the new folder must be trusted again. The section shows installed
and trusted counts. Choose **Open site extensions** to manage extensions in **Tools & Editors →
Site extensions**. See the [Site Extensions guide](../site-extensions.md) for trust and management
details.

### Drawn controls without `elements`

- Settings root, Content container, and section panels — no entry: structural regions; the Settings
  elements list exposes catalog keys and the page action.
- Section roots — no entry as separate Settings elements: generated key entries use each section
  root's selector and inherit its section phrase.
- Site Extensions folder, Browse, Use default, counts and Open site extensions — no separate
  entries: the catalogue points to their containing section.
- Browser profile site-permissions buttons — no separate Settings elements entry.

## Settings sections and stable targets

The page has a stable root, Content tree, panel scroll surface, and button for viewing the settings
file. Section names are containers for highlighting rather than individual setting controls.

| Section or control | Selector |
|---|---|
| Settings root | `[data-name="settings-root"]` |
| Settings content | `[data-name="settings-content"]` |
| Content tree | `[data-name="settings-content-tree"]` |
| Settings panels | `[data-name="settings-panels"]` |
| View Settings File | `[data-name="settings-view-file"]` |
| Language | `[data-name="settings-section-language"]` |
| Theme | `[data-name="settings-section-theme"]` |
| Window Behavior | `[data-name="settings-section-window-behavior"]` |
| Voice Typing | `[data-name="settings-section-voice-typing"]` |
| Microphone Audio | `[data-name="settings-section-microphone-audio"]` |
| Clean microphone audio | `[data-name="microphone.clean"]` |
| Attenuation limit | `[data-name="microphone.attenuation-db"]` |
| Per-device resonance controls | `[data-name="microphone.notches"]` |
| Editor Behavior | `[data-name="settings-section-editor"]` |
| Browser Profiles | `[data-name="settings-section-browser-profiles"]` |
| Site Extensions section | `[data-name="settings-section-site-extensions"]` |
| Site Extensions folder | `[data-name="site-extensions-folder"]` |
| Browse... / Use default | `[data-name="site-extensions-folder-browse"]`, `[data-name="site-extensions-folder-reset"]` |
| Installed/trusted counts | `[data-name="site-extensions-summary"]` |
| Open site extensions | `[data-name="site-extensions-open"]` |
| Links | `[data-name="settings-section-link-behavior"]` |
| Default Browser | `[data-name="settings-section-default-browser"]` |
| File Search | `[data-name="settings-section-file-search"]` |
| Clipboard (Windows) | `[data-name="settings-section-clipboard"]` |
| MCP Server / Mneme | `[data-name="settings-section-mcp"]` |
| Git Integration | `[data-name="settings-section-git-integration"]` |
| Board Environment Variables | `[data-name="settings-section-board-vars"]` |
| Script Library | `[data-name="settings-section-script-library"]` |
| Video Player | `[data-name="settings-section-video-player"]` |
| Terminal | `[data-name="settings-section-terminal"]` |

Board panels use a generated selector based on the board's stable `author`/`name` identity. The
section selectors identify containing panels; read the live catalogue and board manifest for the
rows and labels instead of relying on a visual position that may change.

Settings labels and section titles may have a **?** help button. Hover over it or focus it with Tab to read the explanation; press Escape to dismiss it. Assistive technology can read the description without opening the tooltip. Agents can read the trigger's `aria-description` attribute; the Settings section and highlight selectors remain unchanged.

## Board settings

A trusted or bundled board can declare user-editable settings in its `board-manifest.json`. Its
settings appear as a board-named panel in Settings, with controls for the declared type and a
**Reset** action that returns the value to the manifest default. The panel is grouped under
**Editors** for boards that are custom editors and under **Boards** for other boards.

Board-supplied descriptions appear on the help buttons beside their setting labels.

Values live in profile `data\board-settings.json` (Windows: `%APPDATA%\persephone\data\board-settings.json`; Linux default: `~/.config/persephone/data/board-settings.json`); a board can only
read its own declared values through `persephone.settings.get(id)` and subscribe with
`persephone.settings.onChange(callback)`. The bridge exposes effective values, so a reset sends
the declaration's default. See [Boards](../boards/board-ui.md#board-settings) for the manifest and bridge
example.
Named profiles and XDG configuration can change the data root.

## Settings worth knowing about

| Key | Why it comes up |
|---|---|
| `mcp.enabled` | Off by default; enables the MCP server and starts it immediately when saved |
| `mcp.port` | Defaults to 7865, or 7965 in a named application profile; changing it requires disabling and re-enabling MCP to move a running server |
| `git.enabled` | On by default; controls whether Git Tree and Git Diff features appear |
| `git.binary` | Defaults to Automatic: use a system Git version 2.23.0 or newer when available, then fall back to bundled Git. System and Bundled options force that choice. The Git Integration section shows the executable in use and its version. |
| `clipboard.enabled` | Off by default; records clipboard items for the Clipboard sidebar panel on Windows; saved key is retained on unsupported platforms |
| `clipboard.max-items` | Defaults to 100; retains between 1 and 1000 clipboard history items |
| `voice-typing.shortcut` | Defaults to `Alt+V`; starts and stops voice typing, and can be changed under General |
| `voice-typing.translate-shortcut` | Defaults to `Alt+Shift+V`; starts and stops voice typing with translation to English |
| `voice-typing.auto-stop-silence-ms` | Defaults to `0` (off); `2000`, `3000`, `5000`, or `10000` stops voice typing and compatible dictation boards after microphone silence |
| `voice-typing.auto-stop-inactivity-ms` | Defaults to `0` (off); `2000`, `3000`, `4000`, `5000`, `10000`, `15000`, or `30000` stops voice typing when a live provider sends no new text |
| `microphone.clean` | Enables local DTLN noise suppression for managed microphone capture; on by default. A consumer requesting computer sound cancellation also runs DTLN noise removal when this is off |
| `microphone.attenuation-db` | Bounds suppression by frame RMS in dB; `0` means unlimited. Applies whenever DTLN runs |
| `microphone.notches` | Stores optional frequency, Q, and cut settings per microphone; off by default. Frequencies must be from 20 to 7,999 Hz; saved notch profiles outside that range are ignored when settings are loaded or changed |
| `language` | Defaults to `auto`; chooses a supported language and reloads all open windows when changed |
| `browser-windows-sso` | Windows only and off by default; allows regular browser profiles to use Windows sign-in proof on supported Microsoft sign-in pages |
| `mneme.enabled` | Off by default; enables the separate Mneme service, whose port is `mneme.port` |
| `theme` | Applies when saved; the settings file comments list the accepted theme names |
| `window.close-to-tray` | On by default; controls whether closing the last window hides to the tray or quits |
| `editor.word-wrap` | Off by default; selects the initial wrapping state for newly shown Text Editor pages, while existing pages keep their persisted choice |

Session restoration is not a Settings option. See [Page Tabs → Session restore](./tabs.md#session-restore)
for the fact that a valid saved session is always attempted and there is no setting to disable it.

In a named [application profile](../getting-started.md#separate-application-profiles), the Default
Browser panel explains that browser registration must be managed from the usual instance.
For Linux browser registration, clipboard, tray, and notification behavior, see [Linux desktop
integration](../desktop-integration.md).

## Connected MCP versus file editing

When connected over MCP, use the settings API. It applies and persists a change and triggers the
behavior associated with it:

```js
app.settings.set("theme", "monokai");
return { theme: app.settings.get("theme"), path: app.settings.settingsFilePath };
```

The `call` surface refuses changes to `mcp.enabled` and `mcp.port` because either can disconnect
the caller. Direct `app.settings.set` remains the normal script and UI path.

When disconnected from MCP, edit profile `data\appSettings.json` to enable it (Windows:
`%APPDATA%\persephone\data\appSettings.json`; Linux default:
`~/.config/persephone/data/appSettings.json`). Named/custom profiles and `XDG_CONFIG_HOME` can
change the root. This watched JSON5 file reloads without restart. UI saves rewrite its comments;
deleting a key restores its default, and the file is recreated if deleted.
