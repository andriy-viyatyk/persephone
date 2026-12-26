import type { IWindow } from "../../../api/types/window";
import type { IAiMember, IAiVisionDescriptor } from "ai-vision";

const WINDOW_MEMBERS: readonly IAiMember[] = [
    { name: "keepScreenAwake", kind: "property", summary: "Whether the user enabled Keep Screen Awake app-wide for this run; temporary and user-controlled." },
    { name: "getDisplays", kind: "method", signature: "getDisplays()", summary: "Live displays: snapshot index, DIP bounds, work area, primary and current flags.", help: "Display indexes are snapshot indexes, not window indexes; they can change when monitors reconnect. Returns [{ index, id, bounds, workArea, scaleFactor, primary, current, label? }]." },
    { name: "moveToDisplay", kind: "method", signature: "moveToDisplay(target: number | 'primary' | 'largest' | 'smallest' | 'other', options?: { maximize, fullscreen })", summary: "Center this window on a display.", help: "largest/smallest compare DIP bounds area; other is the first display that is not this window's. A video already in fullscreen goes fullscreen again on the new display. Returns { display, bounds, maximized, fullscreen }." },
    { name: "setFullScreen", kind: "method", signature: "setFullScreen(on) -> { fullscreen }", summary: "Set host fullscreen; false also exits browser HTML fullscreen." },
    { name: "getFullScreen", kind: "method", signature: "getFullScreen()", summary: "Actual native fullscreen, including browser HTML fullscreen." },
    { name: "getGlobalMuteSnapshot", kind: "method", signature: "getGlobalMuteSnapshot()", summary: "Global mute holders and webContents audio states across all windows." },
    { name: "releaseAllGlobalMute", kind: "method", signature: "releaseAllGlobalMute()", summary: "Release every global mute lease.", caution: "affects audio in all windows" },
    { name: "minimize", kind: "method", signature: "minimize()", summary: "Minimize this window." },
    { name: "maximize", kind: "method", signature: "maximize()", summary: "Maximize this window." },
    { name: "restore", kind: "method", signature: "restore()", summary: "Restore from maximized or minimized." },
    { name: "close", kind: "method", signature: "close()", summary: "Close this window.", caution: "may quit the app; may block on an unsaved-work prompt" },
    { name: "toggleWindow", kind: "method", signature: "toggleWindow()", summary: "Toggle maximized/restored." },
    { name: "isMaximized", kind: "property", summary: "Whether the window is maximized." },
    { name: "menuBarOpen", kind: "property", summary: "Whether the sidebar is open." },
    { name: "menuBar", kind: "property", summary: "The sidebar (Menu Bar) model.", node: true },
    { name: "screen", kind: "property", summary: "Automation host for Persephone's own window; curated shell controls: ui.elements.", node: true },
    { name: "toggleMenuBar", kind: "method", signature: "toggleMenuBar()", summary: "Toggle the sidebar." },
    { name: "openMenuBar", kind: "method", signature: "openMenuBar(panelId?)", summary: "Legacy sidebar opener; an unknown id opens it without changing selection." },
    { name: "zoom", kind: "method", signature: "zoom(delta)", summary: "Change the window zoom level." },
    { name: "resetZoom", kind: "method", signature: "resetZoom()", summary: "Reset zoom to 100%." },
    { name: "zoomLevel", kind: "property", summary: "Current zoom step." },
    { name: "openNew", kind: "method", signature: "openNew(filePath?)", summary: "Open a new application window, optionally with a file." },
    { name: "windowIndex", kind: "property", summary: "Zero-based index among application windows." },
];

export function describeWindow(instance: unknown): IAiVisionDescriptor {
    const window = instance as IWindow;
    return {
        kind: "Window",
        summary: "This window's state, displays, sidebar, zoom, and app-wide Keep Screen Awake state.",
        members: WINDOW_MEMBERS,
        help: "Another window: windows[i].window. Host fullscreen is not browser element fullscreen. TV recipe: moveToDisplay('largest'), then pages[id].editor.fullscreen().",
        summarize: () => ({
            kind: "Window",
            windowIndex: window.windowIndex,
            isMaximized: window.isMaximized,
            menuBarOpen: window.menuBarOpen,
            zoomLevel: window.zoomLevel,
            keepScreenAwake: window.keepScreenAwake,
        }),
    };
}
