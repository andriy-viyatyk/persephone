import { toAgentMember } from "../../../../shared/ai-vision-call-policy";
import { EditorId } from "../../../../shared/editor-ids";
import { pages } from "../../../api/pages";
import type { IBrowserAccessFlags } from "../../../editors/browser/agent-access";
import { AUTOMATION_MEMBER_GROUPS, BROWSER_AUTOMATION_MEMBERS } from "../browser-automation-members";
import type { IAiMember, IAiVisionDescriptor } from "ai-vision";
import type { IWindowScreen, IWindowRecording } from "../../../api/types/window";

const WINDOW_SCREEN_HELP = `Persephone's own application window, not a browser page. The automation members act on the
whole app-window accessibility tree: the shell plus the active page's visible content.

- Browser webviews and their frames are excluded: read a web page through pages[i].editor. HTML-preview
  and trusted-board iframes are joined to their iframe nodes.
- Only the active page appears; inactive pages stay mounted but hidden (switch with
  pages.showPage(id)). Scope DOM reads to [data-name="page-slot"][data-page-id="<id>"], except popups,
  menus and dialogs: they render outside the page slot, so query them from the window root.
- For a named shell control and its purpose prefer ui.elements; window.screen has no elements and is the
  purpose-free fallback for everything on screen.
- Coordinates (clickAt, dragTo, mouse*, wheel) are CSS pixels of the app window's renderer viewport.
- No navigation, browser tabs, dialog policy, fullPage screenshot or network history; hover does not
  force CSS :hover. consoleMessages and pageErrors read Persephone's renderer records.
- Refused while a visible page is in Incognito or Tor mode.`;

/**
 * The app-window boundary is stricter than the adjacent browser-page boundary. The latter uses
 * agentMayAccessBrowserPage(state) and its openedByAgent exception; this whole-window host cannot
 * use that exception because its snapshot includes the active private page.
 */
const recordingMembers: readonly IAiMember[] = [
    { name: "start", kind: "method", signature: "start({ region: 'window' | 'page' | 'editor', openPlayer?, hideStatusChrome? }) -> null", summary: "Start recording at once." },
    { name: "pause", kind: "method", signature: "pause()", summary: "Pause the recording." },
    { name: "resume", kind: "method", signature: "resume()", summary: "Resume the recording." },
    { name: "stop", kind: "method", signature: "stop() -> { path, durationMs, mimeType, width, height, stoppedBy }", summary: "Finish and return the temporary file." },
    { name: "cancel", kind: "method", signature: "cancel()", summary: "Discard the unfinished recording." },
    { name: "state", kind: "property", summary: "Status, elapsed time, region and latest result." },
];
const recordingHelp = `Video only. The file stays in a temporary recordings folder for seven days: copy the returned path elsewhere to keep it. No player opens unless openPlayer: true; closing that player without Save as… deletes the file. hideStatusChrome: true hides the recording controls and the MCP indicator until stop, cancel or an error. A recording the user stopped is still returned by the next stop() until another recording starts.`;

function restrictedWindowScreen(): string | undefined {
    const visiblePages = pages.state.get().pages.filter(
        (page) => pages.query.isPageVisible(page.id),
    );
    for (const page of visiblePages) {
        const editor = page.mainEditor;
        if (!editor || editor.editorId !== EditorId.browserView) continue;

        const state = editor.state.get() as IBrowserAccessFlags;
        const mode = state.isTor ? "Tor" : state.isIncognito ? "incognito" : undefined;
        if (mode) {
            return `Persephone's own window cannot be automated while a visible page is in ${mode} mode. `
                + "Whole-window snapshots and actions would expose that private page. Hide the private "
                + "page, including any open popover, then retry.";
        }
    }
    return undefined;
}

export function describeWindowScreen(_instance: unknown): IAiVisionDescriptor {
    const instance = _instance as IWindowScreen;
    return {
        kind: "WindowScreen",
        summary: "Persephone's own window: accessibility tree and automation.",
        members: [...BROWSER_AUTOMATION_MEMBERS.map(toAgentMember), { name: "recording", kind: "property", summary: "Record the window, active page or editor area as video.", node: true }],
        groups: AUTOMATION_MEMBER_GROUPS,
        provide: (name) => name === "recording" ? { value: instance.recording } : undefined,
        help: WINDOW_SCREEN_HELP,
        restricted: restrictedWindowScreen,
        summarize: () => ({ kind: "WindowScreen" }),
    };
}

export function describeWindowRecording(instance: unknown): IAiVisionDescriptor {
    const recording = instance as IWindowRecording;
    return {
        kind: "WindowRecording",
        summary: "Video recording of this window.",
        members: recordingMembers,
        help: recordingHelp,
        summarize: () => ({ kind: "WindowRecording", status: recording.state.status, elapsedMs: recording.state.elapsedMs }),
    };
}
