---
title: "Site extension request block rules"
audience: both
summary: "Author and review saved site-extension request rules, their limits, trust behavior, and browser scope."
---

# Site extension request block rules

Saved site extensions can block selected requests made by browser tabs on their declared HTTPS
hosts. Rules are opt-in and take effect only after the extension is trusted and enabled. They apply
to subsequent requests; reload the page to affect ads or other requests that already completed.
Trusting an extension injects it into the current page without reloading that page.

## Syntax

Add an optional `requestRules` array to `manifest.json` or pass it to
`app.siteExtensions.create(id, options)`:

```json
{
  "name": "Example video site",
  "version": "1.0.0",
  "description": "A page model for the video site",
  "hosts": ["video.example"],
  "fetchHosts": [],
  "script": "extension.js",
  "requestRules": [
    { "match": "||ads.example.com^", "action": "block" },
    { "match": "https://player.example.net/vast*", "action": "block" }
  ]
}
```

There are two match forms:

- `||hostname^` matches HTTP or HTTPS requests whose hostname is exactly `hostname` or ends with
  `.` followed by that hostname. The hostname must be lower-case DNS syntax, without a wildcard or
  port. `localhost` is allowed; IP literals are not.
- An `http://` or `https://` URL prefix matches the full request URL, case-sensitively. `*` matches
  any sequence, and a trailing `*` is implied. For example, `https://cdn.example/ads/*` matches
  paths under `/ads/`.

The array can contain at most 32 rules. Each object must contain exactly `match` and `action`;
`match` must be a non-empty string no longer than 2,048 characters, and the only supported action
is `block`. ABP options (`$`), exceptions (`@@`), regex patterns (`/.../`) and cosmetic rules
(`##`) are rejected. `respond` is unsupported.

## Trust and change behavior

The trust bar lists the rule count and every match pattern. Adding, editing, removing or reordering
rules requires a new trust decision, just like changing the host list. Read
`siteExtensionTrustPrompt.requestRules` again if `trustSiteExtension()` returns `changed`.

Rules do not run before trust or while the extension is disabled. The trust update is published
before the trust action reports success. Existing network activity is not undone; reload the page
when previously requested ads should be blocked. Manifest changes are picked up on the next site
extension store refresh, which uses the same modification-time cache as the extension listing.
These rules are a convenience filter, not a security boundary: if they cannot initialize, the page
still loads without request filtering.
With multiple app windows open, concurrent refresh ordering has not been verified; do not assume
that all windows immediately use the same active rule snapshot.

## Scope and limits

Rules are selected by the current top-level HTTPS host of a regular browser webview. They apply to
that tab's matching requests, including cross-origin iframe requests, when Chromium attributes the
request to the tab. A rule does not use a child frame's hostname to select an extension. Browser
pop-up windows, incognito and Tor sessions, non-HTTPS top-level pages, and service-worker requests
without a tab webContents ID are outside this feature and pass through.

The match callback runs synchronously in Electron's main process. A matching rule cancels the
request; rules cannot redirect a request or provide a replacement response body. This is a
site-scoped filter, not a global ad blocker. A request made before trust requires a page reload to
be checked against newly trusted rules.
