import type { WebContents } from "electron";
import type { PermissionPromptHandler } from "../permissions/permission-policy-service";
import { pageOwnerOf } from "./page-owner";

export function createBrowserPermissionPromptHandler(): PermissionPromptHandler {
    return (contents, permissionRequest) => {
        const owner = pageOwnerOf(contents);
        if (owner?.kind !== "tab") return undefined; // a popup or pending page has no prompt bar: denied
        const { guest } = owner;
        guest.sendEvent("permission-request", { permissionRequest });
        return () => guest.sendEvent("permission-settled", { requestId: permissionRequest.requestId });
    };
}

export function sendBrowserAiVisionSignal(
    target: WebContents,
    payload: string,
    executionContextId: number,
    mainContext: boolean,
): void {
    const owner = pageOwnerOf(target);
    if (owner?.kind !== "tab") return; // popups were never signalled
    owner.guest.sendEvent("ai-vision-signal", {
        registrationKey: owner.registrationKey,
        payload,
        executionContextId,
        mainContext,
    });
}
