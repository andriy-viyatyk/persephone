// The one dialog flow of a local copy or move: plan, question, overwrite check, progress, report.
// The drop actions and the clipboard paste call it; `api/copy-files.ts` owns what happens to each item.

import type { ILink, ITreeProvider } from "../../api/types/io.tree";
import { ui } from "../../api/ui";
import { planCopy, runCopy } from "../../api/copy-files";
import { DialogButton } from "../../api/dialogs/dialog-buttons";
import { showTextDialog } from "../../api/dialogs/TextDialog";
import { fpBasename } from "../../core/utils/file-path";
import { hrefCompareKey } from "../../../shared/path-containment";
import { t } from "../../../shared/i18n/t";
import { errMessage } from "../../../shared/utils";

/** How the outcome is reported: a warning with the first lines, or a dialog with all of them. */
export type LocalTransferReport = "moved" | "copied" | "pasted" | "results-dialog";

export interface LocalTransferRequest {
    provider: ITreeProvider;
    sources: string[];
    targetDir: string;
    wording: "items" | "files";
    /** A function when the report depends on the user's Move / Copy choice. */
    report: LocalTransferReport | ((move: boolean) => LocalTransferReport);
    /** The caller's question; `count` leaves out items already there. Returns move (true), copy (false), or undefined for cancel. */
    ask(count: number): Promise<boolean | undefined>;
    intoItself?(name: string): string;
}

/** Returns undefined when nothing ran. `failed` is true when there is something to report. */
export async function transferLocalFiles(
    request: LocalTransferRequest,
): Promise<{ move: boolean; failed: boolean } | undefined> {
    const { provider, sources, targetDir } = request;
    const plan = await planCopy(sources, targetDir);
    const intoItself = plan.items.find((item) => item.status === "into-itself");
    if (intoItself) {
        const name = fpBasename(intoItself.source);
        ui.notify(request.intoItself?.(name) ?? t("menus.cannotPasteFolderIntoItself", { name }), "warning");
        return undefined;
    }
    const count = plan.items.filter((item) => item.status !== "already-there").length;
    if (!count) {
        ui.notify(t("menus.itemsAlreadyInFolder", { count: plan.items.length }), "info");
        return undefined;
    }
    const move = await request.ask(count);
    if (move === undefined) return undefined;
    const ready = plan.items.filter((item) => item.status === "ready");
    const names = ready.map((item) => fpBasename(item.source));
    const existingNames = ready.filter((item) => item.targetExists).map((item) => fpBasename(item.source));
    if (!await confirmOverwriteClashes(provider, targetDir, names, request.wording, existingNames)) return undefined;

    const report = typeof request.report === "function" ? request.report(move) : request.report;
    const progress = await ui.createProgress(move
        ? t("menus.movingProgressTitle")
        : t("menus.copyingProgressTitle"));
    try {
        const results = await progress.show(runCopy(plan, {
            move,
            onProgress: (done, total, name) => {
                progress.label = move
                    ? t("menus.movingProgress", { done, total, name })
                    : t("menus.copyingProgress", { done, total, name });
            },
        }));
        const messages = results.flatMap((result) => result.messages);
        if (messages.length) await reportMessages(report, messages);
        return { move, failed: messages.length > 0 };
    } catch (error: unknown) {
        ui.notify(errMessage(error, failureText(report)), "warning");
        return { move, failed: true };
    }
}

async function reportMessages(report: LocalTransferReport, messages: string[]): Promise<void> {
    if (report === "results-dialog") {
        await showTextDialog({
            title: t("dialogs.treeTransferResultsTitle"), text: messages.join("\n"), readOnly: true,
            options: { wordWrap: "on", minimap: false },
        });
        return;
    }
    const errors = messages.slice(0, 5).join("\n");
    const count = messages.length - 5;
    const withMore = { errors, count } as never;
    const text = report === "moved"
        ? count > 0 ? t("menus.itemsCouldNotBeMovedWithMore", withMore) : t("menus.itemsCouldNotBeMoved", { errors })
        : report === "copied"
            ? count > 0 ? t("menus.itemsCouldNotBeCopiedWithMore", withMore) : t("menus.itemsCouldNotBeCopied", { errors })
            : count > 0 ? t("menus.itemsCouldNotBePastedWithMore", withMore) : t("menus.itemsCouldNotBePasted", { errors });
    ui.notify(text, "warning");
}

function failureText(report: LocalTransferReport): string {
    if (report === "moved") return t("menus.failedToMove");
    if (report === "pasted") return t("menus.failedToPaste");
    return t("menus.failedToCopy");
}

/** Batch "overwrite N existing items?" prompt. Lists `targetPath`, compares names with `hrefCompareKey`
 *  (case-insensitive on Windows), and asks once. `wording` picks the text pair: "items" = menus.overwriteItems /
 *  menus.overwrite, "files" = menus.overwriteFiles / menus.overwriteFilesTitle. Returns false when the user
 *  cancels or the folder cannot be listed. `knownToExist` names clash even when the list does not show them
 *  (hidden, or another spelling). Per-item conflict handling (overwrite / keep both / skip) stays in TreeTransfer. */
export async function confirmOverwriteClashes(
    provider: ITreeProvider,
    targetPath: string,
    names: string[],
    wording: "items" | "files",
    knownToExist: string[] = [],
): Promise<boolean> {
    let listed: ILink[];
    try {
        listed = await provider.list(targetPath);
    } catch (error: unknown) {
        // A folder that cannot be listed never means "no clash".
        ui.notify(errMessage(error, t("menus.failedToLoadItems")), "warning");
        return false;
    }
    const existing = new Set([...listed.map((l) => l.title), ...knownToExist].map((name) => hrefCompareKey(name)));
    const clashing = names.filter((name) => existing.has(hrefCompareKey(name)));
    if (!clashing.length) return true;
    const values = { count: clashing.length, names: clashing.join(", ") } as never;
    const bt = await ui.confirm(
        wording === "files" ? t("menus.overwriteFiles", values) : t("menus.overwriteItems", values),
        {
            title: wording === "files" ? t("menus.overwriteFilesTitle") : t("menus.overwrite"),
            buttons: [DialogButton.overwrite, DialogButton.cancel],
        },
    );
    return bt === DialogButton.overwrite;
}
