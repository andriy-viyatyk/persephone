# Browser permissions

Which web and app permissions are allowed, refused or asked, and where the answers are kept. Read it before you change a permission rule.

## Permission Policy

`initPermissionPolicy()` runs during main-process setup before renderer or webview sessions are
created. The main process installs Electron permission-request and permission-check handlers on
each session, plus device-selection denial handlers. `permission-policy-service.ts` owns the
policy hooks, pending request callbacks, and board-origin subframe checks; `site-permission-store.ts`
owns persistent profile decisions and in-memory private-session decisions. Renderer code only
presents prompts and controls.

The service classifies sessions by their Electron `Session`, rather than trusting a renderer mode
flag. The app renderer session has a small built-in allowlist for app UI capabilities. The
file-access persistence session denies web permission requests. Main remembers the partition of a
browser session when it first uses it (`sessionFor()` in `src/main/browser/session-partitions.ts`)
and never reads it back from the storage path. A saved profile's decisions are filed in
`browser-permissions.json` under the app data folder, keyed by `profileStorageKey(name)`
(`src/shared/browser-partition.ts`): the name as Electron writes it in the profile's folder name
(ASCII lower case, percent-escaped), so callers pass display names and existing files are unchanged.
Decisions for Incognito and Tor, and for a name with no usable key (it holds a `/`, or the key is
over 720 characters), are held in memory for the lifetime of their Electron session and are never
written to disk. A session main does not know gets no saved decision and no prompt grant.

Web page sessions (profile, Incognito, Tor) follow one rule table, `webPermissionRule(kind, permission)` in
`web-permission-rules.ts`, read by both the check and the request; `webSessionKind(ses)` (`session-partitions.ts`) says the
kind, and an in-memory session main does not know counts as Tor.

| Permission | Profile | Incognito | Tor |
|---|---|---|---|
| `fullscreen`, `pointerLock`, `clipboard-sanitized-write` | allowed | allowed | allowed |
| `mediaKeySystem` | allowed | saved answer of the session | refused |
| `notifications` | saved answer or bar | saved answer or bar | refused |
| `media`, `openExternal`, other promptable keys | saved answer or bar | same | same |
| `keyboardLock` | main frame | main frame | main frame |
| `fileSystem` | path policy and bar (request only) | same | same |
| anything else | refused | refused | refused |

`offeredPermissionKeys(kind)` gives the rows of the Site permissions popover and the keys that can be asked for: Tor has no
`notifications`, only Incognito has `mediaKeySystem`, and `mediaKeySystem` is never written to disk. Answers of a private
session are dropped at its end (`onPrivateSessionEnded`).

The permission handlers cannot refuse protected media, so `session-request-hooks.ts` adds `encrypted-media=()` headers
(`withProtectedMediaOff`) to every response of a private session: Tor always, Incognito until the user allowed protected
content for the site (`mayUseProtectedMedia`). In Incognito the guest preload reports the policy violation (once per
document, `protected-media-reporter.ts`), the renderer shows the permission bar, and **Allow** reloads the tab. Accepted
limits: an `about:blank` popup escapes the header, and so would a document that a service worker builds itself.

A popover answer names the origin that the popover showed; main refuses it when the page is on another origin. An answer to
a bar is applied to the origin and keys that main stored under its request id.

Window recording has a narrow exception in the app renderer session: main arms a short-lived,
one-shot grant for the requesting `webContents` when it issues that window's desktop source id.
Only the matching main-frame video permission request is allowed, including Electron's empty
`mediaTypes` shape for desktop capture; audio remains disallowed. The corresponding permission
check accepts video only while the grant is armed, and the `display-capture` permission stays denied.

Voice Typing has a separate short-lived, one-shot grant for audio capture. It is armed for the app
renderer `webContents` only after a trusted transcription provider is found, and the permission
request must be main-frame audio-only. The grant is consumed by that request and cleared on expiry,
failure, cancellation, or window teardown; it does not authorize audio from app subframes, boards,
or browser sessions. The video-recording grant remains video-only.

The app window's main frame has three more grant-bound paths. The audio window takes its microphone with a
one-shot grant of its own (main-frame audio only, cleared when used). `getDisplayMedia` for the Transcript and
for the audio window's computer audio arrives as a `media` request with no media types; it is allowed only while
a loopback grant is armed and the platform can capture computer audio, and the display-media handler
(`installAppDisplayMedia`) consumes the grant and answers with loopback audio. A board frame (a subframe of the
app session) gets fullscreen and pointer lock; a trusted board also gets sanitized clipboard write, and what its
manifest grants: clipboard read, geolocation, notifications, camera, microphone.

For browser sessions, permission checks require a valid top-level HTTP(S) origin. A check is true for a
permission that the table allows, and for a "saved answer" permission only after an explicit saved allow. It is
false for `openExternal`, `keyboardLock`, `fileSystem` and everything that the table refuses (HID, serial, USB,
storage access and deprecated synchronous clipboard read among them). A permission request that the table does
not settle prompts when no answer is saved. The promptable set is camera, microphone, geolocation,
notifications (not on Tor), MIDI (with and without SysEx), clipboard read, idle detection, window management,
speaker selection, protected media (Incognito only), and external URL schemes `http`, `https`, `mailto`, and
`tel`. A prompt is attributed to the webContents' current top-level HTTP(S) origin. An allow/block choice is
remembered for that origin and permission; media requests can cover camera and microphone together. A request
that would prompt and has no valid top-level origin, and an unknown request, fail closed. Electron request and
check callbacks are guarded so policy errors also fail closed.

Frame attribution follows Chrome. Permissions-Policy features (camera, microphone, location, MIDI,
clipboard read, idle detection, window management, speaker selection) are delegated: Blink refuses
them in a cross-origin iframe unless the embedder grants them with `allow=`, and a delegated request
prompts for and is stored under the top-level origin, which is the origin the prompt bar names.
Notifications and external-scheme links are **frame-scoped** (`isFrameScoped()`): a request whose
`details.requestingUrl` origin differs from the top-level origin (or that is not from the main frame
and has no HTTP(S) `requestingUrl`) is denied before the store lookup, so a cross-origin iframe can
neither prompt for nor reuse the top site's grant, and the notification permission check uses the
requesting frame's own origin (Electron's `requestingOrigin` argument). A same-origin iframe shares
the top site's grant.
Only the main frame can raise the external-link bar.

File System Access requests (`fileSystem`) never auto-grant. Electron raises one for a grant upgrade
(write access, read access to a picked directory, a handle restored from storage) and for a picked
path on Chromium's sensitive-path blocklist; the details carry `filePath`, `isDirectory` and
`fileAccessType` (`writable`/`readable`), and `isMainFrame` is unreliable for this permission.
`file-system-access-policy.ts` denies without a prompt when the requester's origin differs from the
top-level origin, the path is not a local drive path (Linux: not absolute), the file is a `.lnk`/`.local`, or the path —
as given and after resolving links — is sensitive: a drive root, the home folder itself or any
ancestor of a listed folder, or anything inside AppData (roaming, local, and `<home>\AppData`), the
app's `userData`, the executable's folder, Windows, Program Files, ProgramData, or `<home>\.ssh`.
That list is the Windows one. On Linux the sensitive folders are the system folders (`/etc`, `/usr`, `/var` and
the like), the config folders, keyrings, the app's data and executable folders, and `~/.ssh`, `~/.gnupg`,
`~/.mozilla`, `~/.pki` (`file-system-access-policy-linux.ts`). A request is also denied where the
`browser.fileSystemAccess` feature is unavailable.
Everything else is shown in the prompt bar with the path and access kind
(`BrowserPermissionPromptData.fileAccess`, no `permissions`). The prompt stores no keys, so the
answer applies to that request only and nothing appears in Site permissions; the grant itself lives
as long as Electron keeps it for the visit. Read access to a single picked file is granted by
Chromium without a request. The permission check for `fileSystem` stays false.

The main process accepts prompts only from registered browser webContents and relays them through
the owning app renderer's `BrowserChannel.event`. `BrowserWebviewModel` associates each prompt with
its internal tab, and `BrowserPromptBars` shows the permission bar for the active tab. Permission and
site-extension trust bars share a warning-tinted attention treatment, warning icon, primary Allow/Trust
action, and a short pulse when first shown or when a new request arrives; the pulse respects
reduced-motion preferences. Allow and Block
send only the opaque request ID and decision back over `BrowserGuestChannel.resolvePermissionRequest` (which invokes `BrowserChannel.resolvePermissionRequest`);
the main process owns the pending callback, and `SitePermissionStore` stores the decision (none for a
file-access prompt).

A prompt lives as long as its document. A committed main-frame document, an error page, a crashed
renderer process or the end of the guest settles it as denied, and main sends `permission-settled` so the renderer removes that
bar (`withdrawPermission`); a same-document navigation keeps it. A request that no tab bar can show
(a popup or an unregistered page) is denied at once, so a bar on screen always has a waiting request.

**Crashed pages.** On `render-process-gone` main leaves full screen, settles permission requests and sends
`guest-crashed`; the tab gets `crashed`, shows a panel with Reload and loses its sound mark. Anything that
asks the page's process goes through `whileAlive` (`main/ipc/page-crash.ts`) or checks `isCrashed()`, and
fails with `PAGE_CRASHED_MESSAGE` instead of waiting for ever; a navigation wait armed on a crashed page follows
the events of the contents. Reload, F5, the address bar and an agent's `navigate` / `reload` recover the page.

The URL bar's site
permissions popover reads, changes, and resets decisions through main-process IPC keyed by the
registered webview. Main verifies that the caller owns that registration and derives the current
origin from the webContents. `SitePermissionStore` persists profile decisions through
`JsonFileStore` and keeps Incognito/Tor decisions in memory. Profile Settings lists, removes, or
clears saved profile decisions; Incognito and Tor decisions do not appear there because they are
memory-only.
