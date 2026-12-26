import { EditorId } from "../../shared/editor-ids";
import { app } from "../api/app";
import { editorCatalog } from "../editors/base/editor-catalog";
import { isArchivePath } from "../core/utils/file-path";
import { createPipeFromDescriptor } from "./ContentPipe";
import { dispatchRegisteredSchemeResolve } from "./scheme-registry";
import { runOpenStep } from "./open-actions/dispatch";
import { handoff } from "./link-handoff";
import {
    resolveUrlToPipeDescriptor,
    isHttpUrl,
    toFileUrl,
    effectivePathOf,
    virtualPipeDescriptor,
    isRemoteSource,
} from "./link-utils";
import { isOwnContent, resolveSourceSession } from "../api/pages/page-source-session";
import { t } from "../../shared/i18n/t";
import { editorRegistry } from "../editors/base/editorRegistry";
import { mayTakeRoutedContent } from "../api/boards/routed-content";
import { parseBoardEditorId } from "../../shared/board/board-editor-id";
import type { ILinkData } from "../../shared/link-data";

/** The editor a file opens in. Content of a routed page gets a built-in editor instead of an installed board. */
function defaultEditorOf(data: ILinkData): string | undefined {
    const path = effectivePathOf(data.url!);
    const editorId = editorCatalog.resolveFile(data.url!, path);
    const boardRoot = editorId ? parseBoardEditorId(editorId) : null;
    const routed = !!resolveSourceSession(data.sourceSession, isOwnContent(data.url), app.pages.query.focusedPage)?.route;
    return boardRoot !== null && routed && !mayTakeRoutedContent(boardRoot) ? editorRegistry.resolveId(path) : editorId;
}

/** Register the Layer 2 file fallback and the registry-backed scheme dispatcher. */
export function registerResolvers(): void {
    // File resolver — fallback for plain files, archives, and virtual paths.
    app.events.openLink.subscribe(async (data) => runOpenStep(data, async () => {
        // Link resolution runs after a parser supplies the URL.
        if (isHttpUrl(data.url!)) return;

        // A share or a `file:` URL with a host leaves the machine directly, so routed content cannot open one.
        if (isRemoteSource(data.url!)
            && resolveSourceSession(data.sourceSession, false, app.pages.query.focusedPage)?.route) {
            data.action = { kind: "notice", message: t("browser.linkRouteUnavailable"), level: "warning" };
            return;
        }

        // Explicit browser intent for a local path → open it in a browser instead of an editor.
        if (data.target === "browser" || data.browserMode) {
            data.url = toFileUrl(data.url!);
            data.action = { kind: "browser" };
            return;
        }

        // Directories open as an empty page with the Explorer panel, not as a content pipe.
        if (!data.url!.includes("://") && !isArchivePath(data.url!)) {
            const stat = await app.fs.stat(data.url!);
            if (stat.isDirectory) {
                data.action = { kind: "folder-page", path: data.url! };
                return;
            }
        }

        const pipeDescriptor = resolveUrlToPipeDescriptor(data.url!);
        if (!pipeDescriptor) {
            // Virtual paths do not resolve to a real source but still need Layer 3 to create the
            // requested editor. The registry hooks use the same placeholder descriptor.
            if (data.url!.includes("://")) {
                data.target ||= EditorId.monaco;
                data.pipeDescriptor = virtualPipeDescriptor(data.url!);
                data.pipe = createPipeFromDescriptor(data.pipeDescriptor);
                await handoff(data, () => app.events.openContent.sendAsync(data));
            }
            return;
        }

        data.target = data.target || defaultEditorOf(data) || EditorId.monaco;
        data.pipeDescriptor = pipeDescriptor;
        data.pipe = createPipeFromDescriptor(pipeDescriptor);
        await handoff(data, () => app.events.openContent.sendAsync(data));
    }));

    // Registered schemes run before the file fallback and delegate to Layer 3 in open mode.
    app.events.openLink.subscribe(async (data) => runOpenStep(data, async () => {
        await dispatchRegisteredSchemeResolve(data, () => app.events.openContent.sendAsync(data));
    }));
}
