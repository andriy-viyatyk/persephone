import { app } from "../api/app";
import { readHttpRequest } from "../core/utils/http-request";
import { looksLikeHttpCommand } from "../../shared/http-command/http-command";
import { canonicalizeScheme, dispatchRegisteredSchemeParse } from "./scheme-registry";
import { runOpenStep } from "./open-actions/dispatch";
import { handoff } from "./link-handoff";
import "./builtin-schemes";
import { normalizeFileUrl, isFileUrl, isPlausibleFilePath, splitUrlFragment } from "./link-utils";
import { t } from "../../shared/i18n/t";

/** Register Layer 1 fallbacks and the registry-backed scheme dispatcher. */
export function registerRawLinkParsers(): void {
    // File parser — fallback for plain file paths and file:// URLs.
    app.events.openRawLink.subscribe(async (data) => runOpenStep(data, async () => {
        // Raw-link events are created with an href.
        let filePath = data.href!;
        if (isFileUrl(filePath)) {
            const split = splitUrlFragment(filePath);
            filePath = normalizeFileUrl(split.url);
            if (split.fragment) data.fragment ??= split.fragment;
        }
        if (!isPlausibleFilePath(filePath)) {
            data.action = { kind: "notice", message: t("api.invalidFilePath", { path: filePath }), level: "warning" };
            return;
        }
        data.url = filePath;
        await handoff(data, () => app.events.openLink.sendAsync(data));
    }));

    // Registered schemes run before the file fallback but after the cURL/fetch auxiliary parser.
    app.events.openRawLink.subscribe(async (data) => runOpenStep(data, async () => {
        // Raw-link events are created with an href.
        data.href = canonicalizeScheme(data.href!);
        await dispatchRegisteredSchemeParse(data, () => app.events.openLink.sendAsync(data));
    }));

    // cURL / fetch is an auxiliary parser, not a registry scheme. It must run first for commands.
    app.events.openRawLink.subscribe(async (data) => runOpenStep(data, async () => {
        // Raw-link events are created with an href.
        const trimmed = data.href!.trim();
        if (!looksLikeHttpCommand(trimmed)) return;

        const read = readHttpRequest(trimmed);
        if (!read) return;
        if (read.kind === "needsFile") {
            data.action = { kind: "notice", message: t("api.commandNeedsFile", { file: read.file }), level: "warning" };
            return;
        }
        const parsed = read.request;

        if (parsed.method !== "GET") data.method ??= parsed.method;
        if (Object.keys(parsed.headers).length > 0) data.headers ??= parsed.headers;
        if (parsed.body) data.body ??= parsed.body;

        data.url = parsed.url;
        await handoff(data, () => app.events.openLink.sendAsync(data));
    }));
}
