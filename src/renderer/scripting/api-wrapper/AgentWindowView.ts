import { registerAiVisionFor } from "ai-vision";
import { WindowScreen } from "../../api/window/window-screen";
import type { Window } from "../../api/window/window";
import { describeWindow } from "../ai-vision/namespaces/window";
import { describeWindowRecording, describeWindowScreen } from "../ai-vision/namespaces/window-screen";

let view: Window | undefined;

/**
 * `app.window` for an agent caller: the real window, except `screen` refuses while a visible page is private.
 * Registered for AiVision with the same describe functions as the singletons (ai-vision/namespaces/index.ts), so the
 * `call` tree's `window.*` paths read exactly as before. One shared instance: the guard keeps no per-script state.
 */
export function agentWindowView(realWindow: Window): Window {
    if (!view) {
        const screen = new WindowScreen({ guardPrivatePages: true });
        view = new Proxy(realWindow, {
            get: (target, prop, receiver) => prop === "screen" ? screen : Reflect.get(target, prop, receiver),
        });
        registerAiVisionFor(view, describeWindow);
        registerAiVisionFor(screen, describeWindowScreen);
        registerAiVisionFor(screen.recording, describeWindowRecording);
    }
    return view;
}
