import type { IAiMember, IAiVisionDescriptor } from "ai-vision";

const SITE_EXTENSION_MEMBERS: readonly IAiMember[] = [
    { name: "catalog", kind: "property", node: true, summary: "Search, install, and update site extensions from enabled catalog sources.", help: "Install and update require the user's modal confirmation; install also trusts the exact permissions shown." },
    { name: "folder", kind: "property", summary: "The site-extension root folder." },
    { name: "list", kind: "method", signature: "list()", summary: "Extensions with validation, host conflicts and trust state." },
    { name: "create", kind: "method", signature: "create(id, options: { name, hosts, fetchHosts?, requestRules?, description? })", summary: "Scaffold manifest.json and a starter extension.js for exact HTTPS hosts; never trusts it.", help: "Edit the script with fs.write. It runs only once trusted in the matching browser page's Trust bar, with the signed-in page's capabilities. requestRules support block only; see the site-extension request rules guide.", caution: "writes executable code to disk" },
    { name: "reload", kind: "method", signature: "reload(pageId)", summary: "Re-run the trusted extension in the browser page's current document, keeping page state.", help: "Status: injected (registered:false if the model did not register in time), waiting-for-user (Trust bar still offered), disabled (the user disabled the grant), no-extension (no valid unconflicted match for the host), extension-error, not-current (page unavailable, private, non-HTTPS, not ready, or changed meanwhile).", caution: "runs the site script in the signed-in page" },
    { name: "remove", kind: "method", signature: "remove(id)", summary: "Remove an extension and revoke its trust, after the user confirms.", caution: "blocks on the user; may delete files permanently (a folder published from this computer stays)" },
];

const SITE_EXTENSIONS_HELP = `Trust: for an extension you built on the user's request, call pages[i].editor.trustSiteExtension() yourself and tell the user. Any other extension (downloaded, received, unknown origin) is the user's decision, or they ask you to review its script and trust it for them.

In-place reload disposes only what the script registered with __persephoneSiteRuntime.onDispose(): add one per listener, observer or timer. Navigation is the hard reset.`;

export function describeSiteExtensions(_instance: unknown): IAiVisionDescriptor {
    return {
        kind: "SiteExtensions",
        summary: "Site extensions: scripts that give a web page a reusable model (pages[i].editor.app).",
        members: SITE_EXTENSION_MEMBERS,
        help: SITE_EXTENSIONS_HELP,
    };
}
