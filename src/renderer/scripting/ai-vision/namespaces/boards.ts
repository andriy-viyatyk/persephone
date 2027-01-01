import {
    BOARDS_ASSETS_BASE_URL,
    BOARDS_MANIFEST_URL,
    getCurrentBoardListingAt,
    getCurrentBoardListings,
} from "../../../api/boards";
import type { IAiChild, IAiMember, IAiVisionDescriptor } from "ai-vision";
import { getPlatformFeature } from "../../../../shared/platform-features";
import { boardShortcutExtension } from "../../../../shared/platform";

const boardShortcutAvailability = getPlatformFeature("desktop.boardShortcut");
const boardShortcutUnavailableHelp = boardShortcutAvailability.available === false
    ? ` ${boardShortcutAvailability.reason}`
    : "";
const boardShortcutPlatformLabel = boardShortcutExtension === ".desktop" ? "Linux .desktop launcher" : "Windows .lnk shortcut";

const BOARDS_MEMBERS: readonly IAiMember[] = [
    { name: "callTimeoutMs", kind: "property", writable: true, summary: "Session-only timeout (ms, 1,000–3,600,000) for every remote .app call: boards and browser pages." },
    { name: "createBoard", kind: "method", signature: "createBoard(name, dir) -> string", summary: "Scaffold and auto-trust a blank board with persephone-ui-kit; returns its root path.", help: "Before you design it, read guides.agents.boards[\"build-a-board\"]. copyUiKit adds packages of the kit. The manifest is object-form with every permission false and minBridgeVersion 1.30.0. Creation trust does not widen the manifest's grants.", caution: "writes a board to disk and trusts it" },
    { name: "createDemoBoard", kind: "method", signature: "createDemoBoard(name, dir) -> string", summary: "Scaffold and auto-trust the bundled Demo board; returns its root path.", help: "The Demo declares only the grants it uses; creation trust adds none. Template directory: main.runtime.demoBoardDir.", caution: "writes a board to disk and trusts it" },
    { name: "getUiKit", kind: "method", signature: "getUiKit(boardRoot?) -> { version, commit, date, guide, packages, board? }", summary: "persephone-ui-kit for boards: its packages and documentation, and the copy that a board has." },
    { name: "copyUiKit", kind: "method", signature: "copyUiKit(boardRoot, opts?: { packages, update }) -> { folder, packages, written, stylesheets, ... }", summary: "Copy persephone-ui-kit into a board's lib/ui-kit/, or add packages to its copy.", help: "packages: dates, advanced, av-grid, markdown-viewer; core is always there, and what a package needs comes with it. stylesheets are the <link> lines in their order. A copy of another version is refused; update: true replaces all its files, then change the board where the changelog says Breaking. Reload the board afterwards.", caution: "writes files into the board; update replaces its copy" },
    { name: "openBoard", kind: "method", signature: "openBoard(boardRoot) -> null", summary: "Open a board in a new or reused tab; resolves to no value (read pages.activePage.id).", caution: "may show the board trust dialog" },
    { name: "createShortcut", kind: "method", signature: "createShortcut(boardRoot, opts?: { linkPath, overwrite }) -> { linkPath } | null", summary: `Create a ${boardShortcutPlatformLabel} for a trusted or bundled board; null when the Save dialog is cancelled.` + boardShortcutUnavailableHelp, help: `Without opts.linkPath it shows a Save dialog. opts.linkPath must be an absolute ${boardShortcutExtension} path with an existing parent; an existing file is refused unless opts.overwrite is true. Returns the absolute path as { linkPath }, not a string.` + boardShortcutUnavailableHelp, caution: `writes a ${boardShortcutExtension}; may block on a Save dialog` },
    { name: "openBoardWindow", kind: "method", signature: "openBoardWindow(boardRoot)", summary: "Open or focus a trusted or bundled board in its own board-mode window." },
    { name: "registerBoard", kind: "method", signature: "registerBoard(boardRoot)", summary: "Request trust for a board through the user's trust dialog; the only trust path.", caution: "blocks on the user; persists trust" },
    { name: "unregisterBoard", kind: "method", signature: "unregisterBoard(boardRoot)", summary: "Remove board trust and its pin.", caution: "persists trust removal" },
    { name: "renameBoard", kind: "method", signature: "renameBoard(boardRoot, newName)", summary: "Rename a board folder and carry its state over.", caution: "moves files; changes an open board's path" },
    { name: "list", kind: "method", signature: "list()", summary: "Every local board (trusted, installed or open) with its root, in one read-only call; many boards need a higher call maxLength.", help: "Bundled boards (Excalidraw, REST Client, Terminal) are allowed without trust and are not listed. Absent optional fields (installed, service, deprecationNote) are omitted, not null. A deprecationNote means the board's board-manifest.json needs an object-form permissions block." },
    { name: "requestService", kind: "method", signature: "requestService(boardRoot, message)", summary: "Send one message to a trusted board's declared service, starting it lazily; returns its reply.", caution: "may start a process" },
    { name: "startService", kind: "method", signature: "startService(boardRoot)", summary: "Start a trusted board's declared service and reset its restart budget.", caution: "starts a process" },
    { name: "stopService", kind: "method", signature: "stopService(boardRoot)", summary: "Stop a board's declared service; list() reports service state." },
    { name: "searchPublished", kind: "method", signature: "searchPublished(query?)", summary: "Search the remote board catalog, annotated with local install state.", help: "Entries include sourceKey and sourceDisplayName, so duplicate ids remain distinct. size is omitted when unavailable. version is the selected source's latest catalog version. The catalog cache refreshes at most once a day; checkPublishedUpdates(true) forces a fetch." },
    { name: "getPublishedVersions", kind: "method", signature: "getPublishedVersions(id, sourceKey?)", summary: "Remote version history with compatibility and install flags.", help: "An installed id uses its installed source. Otherwise sourceKey selects a source; without it the first enabled source listing the id is used." },
    { name: "downloadPublished", kind: "method", signature: "downloadPublished(id, opts?: { dir, version, sourceKey })", summary: "Download, verify and extract a catalog board without trusting it.", help: "sourceKey selects a duplicate id; installed ids remain associated with their installed source.", caution: "writes files to disk" },
    { name: "installPublished", kind: "method", signature: "installPublished(id, opts?: { dir, version, sourceKey })", summary: "Install a catalog board or change an installed version.", help: "sourceKey selects a duplicate id; installed ids remain associated with their installed source.", caution: "writes files; may block on dialogs" },
    { name: "uninstallBoard", kind: "method", signature: "uninstallBoard(id)", summary: "Uninstall a catalog board after confirmation.", caution: "may permanently delete board files; a folder published from this computer stays" },
    { name: "checkPublishedUpdates", kind: "method", signature: "checkPublishedUpdates(force?)", summary: "Refresh the remote catalog and report compatible updates." },
    { name: "assetsBaseUrl", kind: "property", summary: "Recommended-components catalog base URL." },
    { name: "manifestUrl", kind: "property", summary: "Recommended-components catalog manifest URL." },
];

function boardChildren(): IAiChild[] {
    return getCurrentBoardListings().map((board, index) => {
        const install = board.installed;
        const flags = [board.trusted ? "trusted" : "untrusted"];
        if (install) flags.push(`${install.id}@${install.version}${install.updateAvailable ? ", update available" : ""}`);
        if (board.openPageIds.length) flags.push(`${board.openPageIds.length} open`);
        const folder = board.root.split(/[\\/]/).filter(Boolean).pop() ?? board.root;
        return {
            segment: `[${index}]`,
            kind: "Board",
            summary: `${board.name ?? folder} (${flags.join("; ")})`,
        };
    });
}

export function describeBoards(_instance: unknown): IAiVisionDescriptor {
    return {
        kind: "Boards",
        summary: "Local board inventory and lifecycle; published-catalog members read remote data.",
        members: BOARDS_MEMBERS,
        children: boardChildren,
        index: (key) => typeof key === "number" ? getCurrentBoardListingAt(key) : undefined,
        provide: (name) => {
            if (name === "assetsBaseUrl") return { value: BOARDS_ASSETS_BASE_URL };
            if (name === "manifestUrl") return { value: BOARDS_MANIFEST_URL };
            return undefined;
        },
        childrenLimit: 12,
        // A bare "full list: boards.list()" pointer led Luna to read boards[0..75] one by one (EPIC-224 after-run).
        childrenMore: "these entries carry no roots; every local board with its root in one read-only call: boards.list()",
        help: "To build a board: guides.agents.boards[\"build-a-board\"]. boards.list() is the local inventory; the live children are only a hint. Catalog flow: searchPublished() → downloadPublished() or installPublished(); neither grants trust. Review downloaded files, then registerBoard(root). openBoardWindow and createShortcut refuse untrusted non-bundled boards." + boardShortcutUnavailableHelp,
        summarize: () => ({ kind: "Boards", boardCount: getCurrentBoardListings().length }),
    };
}
