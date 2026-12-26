# Main-process security boundaries

Every `ipcMain` event or invoke registration must authorize its sender through the shared
`src/main/ipc/ipc-sender-guard.ts` guard. Use `guardedIpcOn` / `guardedIpcHandle`, or the typed `bindEndpoint` /
`bindDomain` registrar (which calls the same guard); direct unguarded registrations are not allowed. IPC request
signatures and event payloads are split by domain under `src/ipc/contracts/` and composed into `Api` / `EventApi` in
`src/ipc/api-types.ts`. The renderer client in `src/ipc/renderer/api.ts` creates typed requests from those contract
keys, while `src/ipc/main/controller.ts` initializes per-domain main-process registrars. The guard accepts only a
live main frame belonging to a Persephone `BrowserWindow` in the application session. Messages from a browser
guest's frames cannot pass that guard; they register through `guardedGuestIpcOn` on the guest's `contents.ipc`, with
an explicit sender policy such as `requireBrowserGuestPage`.

Packaged builds lock Electron fuses in `electron-builder.yml`: `RunAsNode`, `NODE_OPTIONS` (including
`NODE_EXTRA_CA_CERTS`), and Node inspector arguments are disabled; embedded asar integrity validation and
load-only-from-asar are enabled; and browser cookie encryption is enabled. Dev and release share the same userData
folder, so `scripts/dev.mjs` also turns on the cookie-encryption fuse in the dev `electron.exe` before launch;
otherwise dev drops the release build's encrypted cookies and every site signs out. That edit invalidates the dev
exe's Widevine VMP signature, so DRM playback is off in dev. Board Node scripts therefore run in an Electron utility
process from the host built from `src/node-script-host/index.ts`, rather than relaunching the application executable
as Node. Browser downloads are tagged with the Windows Mark-of-the-Web (`Zone.Identifier`) so Windows security
features can identify internet-origin files.

The main window uses a strict content security policy. HTML previews load through the separate `html-preview://`
protocol origin, which keeps preview document policy separate from the main window. Web pages cannot use
page-initiated navigation to open Persephone's internal schemes.
