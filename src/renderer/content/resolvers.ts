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
import { resolveSourceSession } from "../api/pages/page-source-session";
import { t } from "../../shared/i18n/t";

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

        data.target = data.target
            || editorCatalog.resolveFile(data.url!, effectivePathOf(data.url!))
            || EditorId.monaco;
        data.pipeDescriptor = pipeDescriptor;
        data.pipe = createPipeFromDescriptor(pipeDescriptor);
        await handoff(data, () => app.events.openContent.sendAsync(data));
    }));

    // Registered schemes run before the file fallback and delegate to Layer 3 in open mode.
    app.events.openLink.subscribe(async (data) => runOpenStep(data, async () => {
        await dispatchRegisteredSchemeResolve(data, () => app.events.openContent.sendAsync(data));
    }));
}
