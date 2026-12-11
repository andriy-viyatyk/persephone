import { BrowserChannel } from "../ipc/browser-ipc";

const { contextBridge, ipcRenderer } = require("electron");
const MODE_ARGUMENT = "--persephone-unseen-mode-enabled";

type VisibilitySetter = (enabled: boolean) => void;

/** Installs the private Page Visibility override in this document's main world. */
function installMainWorldSetter(): VisibilitySetter {
    return contextBridge.executeInMainWorld({
        func: (): VisibilitySetter => {
            const prototype = Document.prototype;
            const visibilityDescriptor = Object.getOwnPropertyDescriptor(prototype, "visibilityState");
            const hiddenDescriptor = Object.getOwnPropertyDescriptor(prototype, "hidden");
            if (!visibilityDescriptor?.get || !hiddenDescriptor?.get) return () => undefined;

            const nativeVisibility = visibilityDescriptor.get;
            let enabled = false;
            let exposedState = nativeVisibility.call(document) as DocumentVisibilityState;
            let dispatchingExposedChange = false;
            const onVisibilityChange = (event: Event): void => {
                if (dispatchingExposedChange) return;
                const nextState = enabled ? "visible" : nativeVisibility.call(document) as DocumentVisibilityState;
                if (nextState === exposedState) {
                    event.stopImmediatePropagation();
                    return;
                }
                exposedState = nextState;
            };
            const restore = (): void => {
                Object.defineProperty(prototype, "visibilityState", visibilityDescriptor);
                Object.defineProperty(prototype, "hidden", hiddenDescriptor);
                window.removeEventListener("visibilitychange", onVisibilityChange, true);
            };
            const expose = (): void => {
                Object.defineProperty(prototype, "visibilityState", {
                    configurable: true,
                    enumerable: visibilityDescriptor.enumerable,
                    get: () => "visible",
                });
                Object.defineProperty(prototype, "hidden", {
                    configurable: true,
                    enumerable: hiddenDescriptor.enumerable,
                    get: () => false,
                });
                window.addEventListener("visibilitychange", onVisibilityChange, true);
            };

            return (nextEnabled: boolean): void => {
                if (enabled === nextEnabled) return;
                const previousState = exposedState;
                enabled = nextEnabled;
                if (enabled) expose();
                else restore();
                const nextState = enabled ? "visible" : nativeVisibility.call(document) as DocumentVisibilityState;
                exposedState = nextState;
                if (previousState !== nextState) {
                    dispatchingExposedChange = true;
                    document.dispatchEvent(new Event("visibilitychange"));
                    dispatchingExposedChange = false;
                }
            };
        },
    });
}

export function installPageVisibilityShim(): void {
    let enabled = process.argv.includes(MODE_ARGUMENT);
    let setVisibility: VisibilitySetter | undefined;

    if (enabled) {
        setVisibility = installMainWorldSetter();
        setVisibility(true);
    }
    ipcRenderer.on(BrowserChannel.guestVisibilityMode, (_event: Electron.IpcRendererEvent, nextEnabled: unknown) => {
        if (typeof nextEnabled !== "boolean" || enabled === nextEnabled) return;
        enabled = nextEnabled;
        if (!setVisibility && enabled) setVisibility = installMainWorldSetter();
        setVisibility?.(enabled);
    });
    ipcRenderer.send(BrowserChannel.guestVisibilityRequest);
}
