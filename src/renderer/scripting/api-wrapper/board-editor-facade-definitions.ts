import type { IAiElementDeclaration, IAiMember } from "ai-vision";
import { BOARD_EDITOR_ID_PREFIX } from "../../../shared/board/board-editor-id";

export const BOARD_ELEMENTS: readonly IAiElementDeclaration[] = [
    {
        name: "board-toolbar-explorer",
        purpose: "Locate the toolbar control that toggles the board's Explorer navigator.",
        where: "left edge of the board toolbar",
    },
    {
        name: "board-toolbar-more",
        purpose: "Locate the … control whose menu holds Reload board, Open board log and Board properties "
            + "(menu entries, not elements); to reload, call reload().",
        where: "right side of the board toolbar, before the editor switch",
    },
    {
        name: "board-trust",
        purpose: "Locate the Trust board action in the untrusted placeholder.",
        where: "center of the untrusted board placeholder, when the board is untrusted",
    },
];

function property(name: string, summary: string): IAiMember {
    return { name, kind: "property", summary };
}

function method(name: string, signature: string, summary: string, caution?: string): IAiMember {
    return {
        name,
        kind: "method",
        signature,
        summary,
        ...(caution ? { caution } : {}),
    };
}

export const BOARD_MEMBERS: readonly IAiMember[] = [
    property("boardRoot", "Board root path."),
    property("folderPath", "Folder the board edits."),
    property("boardName", "Board folder name."),
    property("renderState", "trusted | bundled | disabled | untrusted | not-found."),
    method("getManifest", "getManifest()", "Copy of the known manifest fields, or undefined."),
    property("secondaryViews", "Declared secondary views, with expansion."),
    property("statusText", "Status text."),
    property("busy", "Busy flag."),
    property("working", "Activity indicator."),
    property("frameReady", "Main frame mounted and ready."),
    property("contentHostError", "Content-host restore error."),
    method("reload", "reload()", "Reload; returns { refreshed, pageId, frameReady, renderState }, with cancelled: true when the user declined.", "may ask the user to save"),
    method("dialogs", "dialogs(options?: { tabId })", "Pending JavaScript dialogs; a board has no dialog policy."),
    method("handleDialog", "handleDialog(accept, promptText?, options?: { tabId })", "Answer the pending JavaScript dialog."),
];

export const BOARD_AUTOMATION_TAB_MEMBERS: readonly IAiMember[] = [
    property("tabs", "Frames: the main one plus one per secondary view, whose id is \"board-secondary:<viewId>\"."),
    property("activeTab", "Selected frame."),
    method("switchTab", "switchTab(tabId)", "Select a frame by its tabs id, e.g. \"board-secondary:nav\"; required before driving a secondary view."),
];

export const APP_MEMBER: IAiMember = {
    name: "app",
    kind: "property",
    node: true,
    summary: "The trusted board's own object model; see app.$help.",
};

export const BOARD_HELP = `Narrow pages[i].editor by editor.id: "board-view", or "${BOARD_EDITOR_ID_PREFIX}<root>" when the board
edits a file or folder. Board properties are undefined while no board is resolved.

Board content is a cross-origin iframe, reached only through the automation members: snapshot() and
its refs ({ ref: "e12" }), or locators (click.$help). elements and highlight name only the board's own
chrome (toolbar, trust prompt, secondary-view controls); iframe content never appears in elements.
Coordinates (clickAt, dragTo, mouse*, wheel) are CSS pixels of the selected board frame's viewport,
without host-window or board offsets. Automation waits up to 5 s for a loading frame.

tabs are the main frame and one frame per declared secondary view, with tab id
"board-secondary:<viewId>" (secondaryViews lists the bare viewId). To drive a secondary view, call
switchTab("board-secondary:<viewId>"), then snapshot() and click() as for the main frame. Boards have no navigation, no tab add/close, no fullPage screenshot and no
network history. Opening and closing the secondary panels belongs to page.panels.

Trust: this facade never grants or accepts trust. Untrusted content stays restricted until the user
answers the "Trust this board?" dialog (dialogs[0]); that answer is the user's. not-found means an
unavailable or empty board, not a privacy grant; bundled boards ship with the app. reload() of an untrusted or not-found board returns at
once with frameReady: false.`;
