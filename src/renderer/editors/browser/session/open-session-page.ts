import { codedError } from "../../../../shared/coded-error";
import type { BrowserSessionProfile } from "../../../../shared/browser-session/browser-session-types";
import { appWindow } from "../../../api/window/window";
import { pages } from "../../../api/pages";
import type { PageModel } from "../../../api/pages/PageModel";
import { BrowserEditor } from "../BrowserEditor";
import { startTorNavigation } from "../browser-pages";
import { sessionBrowserOptions } from "../../../api/browser-sessions/session-browser-options";

interface SessionPage {
    editor: BrowserEditor;
    page: PageModel;
    stopWatching: () => void;
}

let current: SessionPage | undefined;

/** Creates the session's one browser page in this (session) window; its refusal reaches the owner, not a toast. */
export async function openSessionPage(url: string, profile: BrowserSessionProfile): Promise<void> {
    if (!appWindow.isSessionMode) throw codedError("method-not-found", "Not a browser-session window.");
    if (current) throw codedError("invalid-argument", "The session page already exists.");
    const options = sessionBrowserOptions(profile, url);
    const result = await BrowserEditor.createNew(options);
    if ("refused" in result) throw codedError("refused", result.refused);
    const { editor } = result;
    const page = pages.lifecycle.addPage(editor);
    if (options.tor) startTorNavigation(editor, url);
    // Ctrl+W or closing the tab removes the page, which ends the session; main owns the rest of the close.
    const stopWatching = pages.state.subscribe(
        () => { if (!pages.state.get().pages.includes(page)) { stopWatching(); current = undefined; appWindow.close(); } },
        (state) => state.pages,
    );
    current = { editor, page, stopWatching };
}

/** Releases the session page (stops Tor, frees guests) unless closing the page already did. */
export async function disposeSessionPage(): Promise<void> {
    if (!appWindow.isSessionMode) throw codedError("method-not-found", "Not a browser-session window.");
    const held = current;
    current = undefined;
    if (!held) return;
    held.stopWatching();
    if (pages.state.get().pages.includes(held.page)) await held.editor.dispose();
}

/** The session window's browser editor, when its page is open. */
export function sessionEditor(): BrowserEditor | undefined {
    return current?.editor;
}
