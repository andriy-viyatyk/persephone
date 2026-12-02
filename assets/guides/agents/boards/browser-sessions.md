---
title: "Boards — browser sessions (signed-in site data)"
audience: agent
summary: "Read data from a website that needs sign-in and has no usable API: declare permissions.browserSessions, open a hidden session with persephone.browserSession.open, write the site script with expose(), handle sign-in, errors and lifetime."
---

# Boards — browser sessions

A browser session is a window the board controls: hidden or visible, on a browser profile the board
names, with the board's own **site script** injected into the page. The script runs inside the
signed-in page, so it uses the user's session (cookies, tokens, single-page apps) and returns the
result to the board. The board never sees a credential.

Use it for data **behind a sign-in on a site with no usable API**. If the site offers an API key or
a public endpoint, use `persephone.fetch()` instead. Requires bridge `1.69.0`
(`"minBridgeVersion": "1.69.0"`).

## Declare it

```json
{
  "minBridgeVersion": "1.69.0",
  "permissions": {
    "browserSessions": {
      "stats": {
        "hosts": ["stats.example.com"],
        "script": "site/stats.js",
        "purpose": "Read site visit statistics"
      }
    }
  }
}
```

- **Id** (`stats`): `^[a-z0-9][a-z0-9-]{0,39}$`, lower case. At most 8 sessions.
- **`hosts`**: 1 to 8 exact host names. No scheme, port, path or wildcard; case is folded. A host
  matches `http` and `https` on the default port only, so `localhost:3000` cannot be declared.
- **`script`**: board-relative path to a `.js` file inside the board folder. It is checked by real
  path on every read, so a link or junction out of the folder is refused. Maximum 1 MiB.
- **`purpose`**: required, at most 200 characters. The trust dialog shows it.
- An invalid entry is dropped and listed as a warning in Board Info; the session is then `not-declared`.
- Adding a session, widening its hosts, or changing its script path or purpose asks for trust again;
  removing a session or narrowing its hosts does not. Trust covers the script path, not its bytes.

## Open a session

```js
const s = await persephone.browserSession.open("stats", {
    url: "https://stats.example.com/",  // optional; default https://<first host>/; must be on the declared hosts
    profile: "Work",                    // optional named profile; omitted = the default profile
    visible: false,                     // default false
    message: "Sign in to Stats",        // optional window title text while shown, max 120 characters
});
```

`private: true` or `tor: true` choose a Private or Tor session instead. Give at most one of `profile`,
`private`, `tor`. A profile named "private" is an ordinary profile name. The **board** picks the
profile (a board setting or a constant); there is no picker dialog. The grant covers every profile
the user has, including ones already signed in. `url` must be on the declared hosts, visible or hidden.

| Handle member | Meaning |
|---|---|
| `s.app.method(...args)` | Calls a method the site script declared. |
| `s.call(method, args?, { timeoutMs? })` | Same, with a timeout. Default is the `boards.callTimeoutMs` setting or 30 s. |
| `s.show({ message? })`, `s.hide()` | Show or hide the window. |
| `s.openInBrowserTab()` | Opens the current URL in an ordinary browser tab; resolves `{ sameProfile }`. |
| `s.close()` | Closes the session. |
| `s.state` | `{ visible, url, attention? }`, kept current. |
| `s.onNavigate(cb)`, `s.onAttention(cb)`, `s.onClose(cb)` | Return an unsubscribe function. `cb(state)`, `cb({ reason, url })` when navigation is blocked, `cb({ reason })`. |

## The site script

Write `site/stats.js`. It runs in the page's main world, only on the declared hosts, and is **re-read
from disk on every page load**. Publish the model with `window.__persephoneSiteRuntime.expose(root)`.
The root **must** carry an `aiVision` descriptor listing every method the board will call; a method
not listed is `not-a-method`. Only top-level methods are callable (`s.app.status()`); no property reads.

```js
const runtime = window.__persephoneSiteRuntime;

const root = {
    status() {
        return { signedIn: !document.querySelector("form[action*='login']") };
    },
    async readTotals(days) {
        // The page's own fetch carries the user's session.
        const response = await fetch(`/api/totals?days=${Number(days)}`, { credentials: "same-origin" });
        if (!response.ok) throw Object.assign(new Error("Request failed"), { code: "E_HTTP" });
        return response.json();
    },
    aiVision: {
        kind: "StatsSite",
        summary: "Visit statistics for the signed-in user.",
        members: [
            { name: "status", kind: "method", signature: "status()", summary: "Whether the user is signed in." },
            { name: "readTotals", kind: "method", signature: "readTotals(days: number)", summary: "Totals for the last N days." },
        ],
    },
};

runtime.expose(root);
```

See [Site extensions](../site-extensions.md) for the runtime; a board script uses the same runtime and
needs no saved-extension trust.

- **Arguments** are serialized as JSON, so pass plain JSON values. Top-level `undefined`, cycles and
  BigInt are rejected; binary and other non-JSON values do not keep their original type.
- **Results** are any structured-clone value: nested objects, `Uint8Array`, `ArrayBuffer`, `Date`, `Map`.
  The app applies no size cap. Functions, symbols and DOM nodes are `result-not-cloneable`.
- A thrown error keeps its string `code`; otherwise the code is `script-error`.
- The first call waits up to 10 s for the script to publish its model, so it may follow `open()` at once.

## Errors

`Error.code` on a rejected call:

| Code | Meaning |
|---|---|
| `permission-denied` | No `browserSessions` granted, or the script resolves outside the board folder. |
| `not-declared` | The id is not in the granted manifest. |
| `invalid-argument` | Bad options, more than one of `profile`/`private`/`tor`, or non-JSON-safe arguments. |
| `off-hosts` | `url` is not on the declared hosts, or `hide()` while the page is off them. |
| `profile-unknown` | No profile with that name. |
| `refused` | Persephone refused to open the session (for example Tor is not configured). |
| `not-found` | The session is closed, or is not this board's. |
| `script-unavailable` | The script file is missing, not a file, or too large. The board log has the reason. |
| `no-model` | The page published no model within 10 s (not a declared host, script missing or failed). |
| `not-a-method` | The method is not declared in `aiVision.members`. |
| `script-error` | The method threw without a `code`. |
| `result-not-cloneable` | The method returned a value that cannot be cloned. |
| `page-navigated` | The page navigated during the call. |
| `timeout`, `cancelled` | The call timed out, or the frame reloaded while `open()` ran. |

## Sign-in pattern

```js
const s = await persephone.browserSession.open("stats");           // hidden
let status = await s.app.status();
if (!status.signedIn) {
    await s.show({ message: "Sign in to Stats" });
    // On a sign-in provider's page the script is absent, so status() rejects no-model: keep waiting.
    const signedIn = () => s.app.status().then((x) => x.signedIn, () => false);
    while (!(await signedIn())) {
        await new Promise((resolve) => setTimeout(resolve, 2000));  // or wait in s.onNavigate()
    }
    await s.hide();
}
const totals = await s.app.readTotals(30);
await s.close();
```

- A **hidden** session cannot leave its declared hosts: a blocked navigation stays on the page and
  sets `s.state.attention` (`{ reason: "navigation-blocked", url }`), reported by `onAttention`.
  Call `show()` so the user can continue; `hide()` refuses (`off-hosts`) while the page is off-host.
- A **visible** window navigates freely and has a real address bar, so single sign-on through another
  site works. After sign-in, go back to a declared host, then `hide()`.
- If the user closes the window, `onClose({ reason: "user" })` fires and later calls reject `not-found`.

## Lifetime

Sessions close on board reload, board tab close and moving the board tab to another window, and when
the manifest no longer grants them. There is no idle timeout: call `close()` when done. The board tab
shows a sessions button so the user can Show, Hide or Close any session.
