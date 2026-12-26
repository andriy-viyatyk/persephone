import { pages } from "../../api/pages";
import { resolveSourceSession } from "../../api/pages/page-source-session";
import { settings } from "../../api/settings/settings";
import { shell } from "../../api/shell";
import { boardRegistry } from "../../api/boards/board-registry";
import { api } from "../../../ipc/renderer/api";
import { DialogButton, dialogButton } from "../../api/dialogs/dialog-buttons";
import { showConfirmationDialog } from "../../api/dialogs/ConfirmationDialog";
import { t } from "../../../shared/i18n/t";
import type { ILinkAction, ILinkData } from "../../../shared/link-data";

const OPEN_EXTERNAL_LINK = "Open";

export async function openBrowserAction(
    data: ILinkData,
    _action: Extract<ILinkAction, { kind: "browser" }>,
): Promise<void> {
    const browserMode = data.browserMode;
    const openInBrowser = data.target === "browser";

    if (data.browserPageId) {
        const page = pages.query.findPage(data.browserPageId);
        const editor = page?.mainEditor;
        if (page && editor) {
            const { BrowserEditor } = await import("../../editors/browser/BrowserEditor");
            if (editor instanceof BrowserEditor) {
                // A script names the page itself, so it needs the same access as for the page's members.
                if (data.scriptCaller) editor.agentGate.requireAccess();
                const tabMode = data.browserTabMode ?? "addTab";
                // Browser actions are routed with a resolved URL.
                if (tabMode === "navigate") editor.navigation.navigate(data.url!);
                else editor.addTab(data.url);
                data.openedPageId = page.id;
            }
        }
        return;
    }

    // A link opened out of a session-only or routed page stays inside the app, on the same route, unless the user
    // named another destination.
    const sourceSession = resolveSourceSession(data.sourceSession, false, pages.query.focusedPage);
    if (sourceSession && (browserMode === undefined || browserMode === "internal")) {
        await openInTab(data, { external: true, sourceSession });
        return;
    }

    if (browserMode === "os-default") {
        await launchExternal(data);
    } else if (browserMode === "incognito") {
        await openInTab(data, { incognito: true, openedByAgent: data.scriptCaller === "agent" });
    } else if (browserMode?.startsWith("profile:")) {
        await openInTab(data, { profileName: browserMode.slice("profile:".length) });
    } else if (browserMode === "internal") {
        await openInTab(data, { external: true });
    } else {
        const behavior = settings.get("link-open-behavior");
        if (behavior === "internal-browser" || openInBrowser) {
            await openInTab(data, { external: openInBrowser });
        } else {
            await launchExternal(data);
        }
    }
}

/** Open the link in a browser tab of the app and report the page, so that the opener can return it. */
async function openInTab(data: ILinkData, options: Parameters<typeof pages.openUrlInBrowserTab>[1]): Promise<void> {
    // Browser actions are routed with a resolved URL.
    data.openedPageId = await pages.openUrlInBrowserTab(data.url!, options);
}

async function launchExternal(data: ILinkData): Promise<void> {
    const decision = await externalLaunchDecision(data);
    if (decision === "deny") return;
    if (decision === "internal") {
        await openInTab(data, { external: true });
        return;
    }
    shell.openExternal(data.url!);
}

async function externalLaunchDecision(data: ILinkData): Promise<"allow" | "internal" | "deny"> {
    if (!data.boardRoot) {
        if (!data.unattributedPopup) return "allow";
        return await showConfirmationDialog({
            title: t("api.externalLinkTitle"),
            message: t("api.externalLinkUnattributed", { url: data.url ?? "" }),
            buttons: [dialogButton(OPEN_EXTERNAL_LINK), dialogButton(DialogButton.cancel)],
        }, data.sourceSession ? { sourceSession: data.sourceSession } : undefined) === OPEN_EXTERNAL_LINK ? "allow" : "deny";
    }
    if (boardRegistry.grant(data.boardRoot)?.allows("openExternal")) return "allow";
    const isWebLink = /^https?:\/\//i.test(data.url ?? "");
    const message = isWebLink
        ? `"openExternal" is not enabled in board-manifest.json; opened in an internal Browser tab: ${data.url}`
        : `Blocked external launch: ${data.url}`;
    void api.appendBoardLog(data.boardRoot, isWebLink ? "info" : "warning", message).catch(() => {});
    return isWebLink ? "internal" : "deny";
}
