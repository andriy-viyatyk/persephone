---
title: "Site Extensions"
audience: user
summary: "Understand browser site extensions, review their access, and manage which scripts run on your sites."
---

# Site Extensions

A site extension is a script that runs on matching websites in Persephone's Browser. An agent may
build one when you want a reusable model of a web app: it can help the agent work with structured
page information instead of repeatedly reading browser snapshots. Extensions are optional; browser
pages work without them. For the authoring workflow, see the [agent guide](./agents/site-extensions.md).
For app testing, agents can also attach a temporary script to one browser page; see the
[temporary site extension recipe](./agents/temporary-site-extensions.md).

## Trust a site extension

When an extension is ready to run on a page, a bar appears above the browser page. It names the
extension and the hostnames where it can run. Choose **Trust** only if you want to allow it, or
choose **Not now** to leave it untrusted. Trust means the script runs in the signed-in site's page
with the capabilities available to that site session. Only trust scripts you understand and want
to run. When you ask an agent to build an extension, the agent trusts its own extension as part of
that request and tells you which hosts it covers. For an extension you downloaded or received,
choose **Trust** yourself, or ask an agent to check the script and trust it for you.

The trust decision applies to the extension's listed hosts, fetch hosts, and request rules. If any
of them changes, Persephone asks again before granting the updated scope. The prompt also appears
again if you change the site extensions folder in Settings.

An extension can also declare request block rules. The Trust bar shows their count and patterns.
After you trust it, subsequent matching requests are blocked on its HTTPS hosts, including eligible
iframe requests. Reload the page to affect ads that were already requested. Rules do not apply to
incognito or Tor pages, pop-up windows, or service-worker requests without tab attribution. The
[request rules guide](./agents/site-extension-request-rules.md) describes the supported syntax;
`respond` rules are not supported. These rules are a convenience filter, not a security boundary:
if they cannot initialize, the page still loads without request filtering.

Temporary test extensions are separate from saved extensions. They add no extra controls to the
page; like a saved extension, an injected one shows the site-extension indicator in the address bar
when it exposes a model. Temporary rules can match HTTP or HTTPS and do
not show a Trust prompt. Detaching stops future injection and asks the runtime to remove its model,
actions, and registered disposers; reload a tab if cleanup reports an error. Arbitrary script effects
cannot always be undone.

## Use site actions

A trusted extension may add a puzzle-piece **Site actions** button inside the address bar, to the
left of Translate. Open it and choose an action for the current tab; a video action may ask you which video to
open. Results can open Video, a text or grid editor, a link collection, or a notification. Actions
are available only for the current trusted document and disappear when you navigate or revoke trust.
On a page with a proxy or Tor route, a link result opens as a tab of the same page, videos and link
lists are refused with a message, and Markdown opens as source.

A page shares its main world with its extension, so page scripts can use the granted action
capability. Opening a result may contact loopback or private network addresses. Redirects, media
playlists and link thumbnails can also request other addresses beyond the initial URL. Choose actions
from pages and extensions you trust. If an action times out, its page handler may continue running.

## Choose the extensions folder

Open **Settings → Browser → Site Extensions** to see the current folder. **Browse...** selects a
different folder; **Use default** returns to the default data folder. Changing folders drops all
site extension trust, so each extension in the selected folder must be trusted again. A page that
already ran an extension keeps its current code until you reload or navigate away.

For an extension installed from a [catalog repository](./catalog-repositories.md): if the new folder
also holds a folder with its ID, it stays a catalog extension there, with **Update** and
**Release**. If not, it is no longer listed as installed, and you can install it from Search into
the new folder.

The section shows how many extensions are installed and trusted. Select **Open site extensions**
to go to the management list in **Tools & Editors → Site extensions**.

## Manage extensions

In **Tools & Editors → Site extensions**, use the filter to search by extension name or host. Each
card shows clickable host links and a **Trusted** switch:

- Turn **Trusted** off to revoke its grant. Persephone asks before an untrusted extension is trusted
  again, and shows the permissions declared by its current version. Turning trust off prevents
  future runs but does not stop code already running in an open page.
- Open a host link to visit that website. Choose **open folder** to inspect the extension's files,
  or remove it from Persephone. Removal asks you to confirm.

Cards show a badge only when an extension needs attention:

| Badge | Meaning |
|---|---|
| **valid** | The extension has a usable manifest and can be considered for its listed hosts. It still needs trust to run. |
| **invalid** | The manifest or script entry has a problem; the extension will not run. |
| **conflict** | Another extension claims the same host; neither extension runs on that host until the conflict is resolved. |
| **folder missing** | The extension folder was removed outside Persephone; remove the leftover entry or revoke its trust. |

After you change trust or enablement, a notice explains that pages which already ran the extension
keep their current code and model until you reload or navigate. Reload those pages to apply the
change.

## Private browser pages

Saved site extensions never run in **Incognito** or **Browser (Tor)** pages. A temporary test
extension may run there only when the agent opened the private page and is allowed to access it.
Temporary extensions do not receive privileged cross-host text access. User-owned private pages
remain inaccessible to agents.

After an agent automates several pages on a site, it may offer to build a site extension for recurring work after finishing the current task. This optional suggestion can be disabled with **Allow optional agent tips** in Settings → MCP Server / Mneme.

## Cross-host text access

An extension may separately request `fetchHosts` in its manifest. The Trust bar shows these hosts
before approval; adding or removing either the page hosts or fetch hosts requires renewed trust.
Existing grants without fetch hosts continue to work. Fetch hosts are exact lower-case DNS names,
at most 32, and cannot include wildcards, ports, IP literals or localhost.

`fetchText` performs cookieless HTTPS GET requests without cookies, custom headers or
authenticated sessions. They go out over the page's own network route, so a page in a proxied
profile uses that proxy. Up to three redirects are followed only to approved fetch hosts.
Responses are limited to 8 MiB of decoded UTF-8, ten seconds and four concurrent requests per tab.
Navigation, reload and trust loss cancel requests. The page shares the granted capability, and a
trusted name may resolve or rebind to a private address; DNS addresses are not filtered or pinned.
