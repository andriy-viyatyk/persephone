import { errMessage } from "../../../shared/utils";
import type { IAttentionItem, ICallAttention } from "../../../shared/mcp-result-type";
import type { ICallRequest, ICallResult } from "ai-vision";
import { pages } from "../../api/pages";
import { LogViewEditor } from "../../editors/log-view";
import { isDialogEntry, isDialogResolved } from "../../editors/log-view/log-entry-types";
import { dialogsState } from "../../api/dialogs/dialogs-state";
import { getVisibleAppPopupMenu } from "../../api/dialogs/showPopupMenu";
import { DialogsNode, type DialogAdapter } from "./dialogs";
import { MenusNode, type MenuItemInfo } from "./menus";
import { eventLog } from "./event-log";

export const PENDING_DIALOG_GRACE_MS = 250;

export const DIALOG_FALLBACK_TEXT =
    "A blocking dialog is open, but the dialogs node is not available yet; use window.screen.snapshot() and window.screen.click(...) to inspect and answer it.";

// Inline dialog attention is reported once per renderer; later check pages.logView.dialogResult(id) or the [seq] user-answered event.
const reportedInlineDialogKeys = new Set<string>();

interface PendingSignal {
    pending: true;
    attention: ICallAttention;
}

/** One attention section: the text the agent reads and the structured item behind it. */
interface IAttentionSection { text: string; item: IAttentionItem }

const DIALOG_FALLBACK_ATTENTION: ICallAttention = { text: DIALOG_FALLBACK_TEXT, items: [{ kind: "dialog" }] };

export interface DialogWatcher {
    readonly pending: Promise<PendingSignal>;
    dispose(): void;
}

/** Watch only for dialogs that were opened by the action being resolved. */
export function watchForPendingDialog(): DialogWatcher {
    const initialDialogs = dialogsState.get();
    let candidate = initialDialogs[0] as typeof initialDialogs[number] | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let resolvePending: ((signal: PendingSignal) => void) | undefined;
    const pending = new Promise<PendingSignal>((resolve) => {
        resolvePending = resolve;
    });

    const clearCandidate = () => {
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
        candidate = undefined;
    };

    const inspect = () => {
        const current = dialogsState.get();
        const currentCandidate = current.find((dialog) => !initialDialogs.includes(dialog));
        if (!currentCandidate) {
            clearCandidate();
            return;
        }
        if (candidate !== currentCandidate) {
            if (timer !== undefined) clearTimeout(timer);
            candidate = currentCandidate;
            timer = undefined;
        }
        if (timer !== undefined) return;

        // The grace filters dialogs that open and close immediately before reporting a pending call.
        timer = setTimeout(() => {
            timer = undefined;
            if (candidate && dialogsState.get().includes(candidate)) {
                resolvePending?.({ pending: true, attention: collectAttention() ?? DIALOG_FALLBACK_ATTENTION });
            }
        }, PENDING_DIALOG_GRACE_MS);
    };

    const unsubscribe = dialogsState.subscribe(inspect);
    return {
        pending,
        dispose: () => {
            unsubscribe();
            if (timer !== undefined) clearTimeout(timer);
            timer = undefined;
            resolvePending = undefined;
        },
    };
}

/** Resolve an MCP call while observing renderer UI that may block the action. */
export async function resolveWithAttention(
    request: ICallRequest,
    resolve: () => Promise<ICallResult>,
    eventCursor = 0,
): Promise<ICallResult> {
    if (request.path === "script.execute" || request.path.startsWith("script.execute(")) {
        return withAttentionAndEvents(await resolve(), eventCursor);
    }
    const watcher = watchForPendingDialog();
    try {
        const original = resolve();
        // A pending response returns before the action's promise settles; prevent a later rejection
        // from becoming unhandled while the original action remains alive in the renderer.
        void original.catch((): undefined => undefined);
        const raced = await Promise.race([original, watcher.pending]);
        if ("pending" in raced && raced.pending === true) {
            return withEvents({
                path: request.path,
                pending: true,
                attention: collectAttention() ?? DIALOG_FALLBACK_ATTENTION,
            }, eventCursor);
        }
        return withAttentionAndEvents(raced, eventCursor);
    } finally {
        watcher.dispose();
    }
}

function withAttentionAndEvents(result: ICallResult, cursor: number): ICallResult {
    const attention = collectAttention();
    return withEvents(attention ? { ...result, attention } : result, cursor);
}

function withEvents(result: ICallResult, cursor: number): ICallResult {
    // A renderer restart creates a fresh EventLog whose sequence starts at 1; an old main-side
    // cursor ahead of this log can otherwise suppress every new event forever.
    const effectiveCursor = cursor > eventLog.lastSeq ? 0 : cursor;
    const events = eventLog.format(effectiveCursor);
    return events ? { ...result, events } : result;
}

/** Collect a JSON-safe snapshot of blocking dialogs and the visible application popup. */
export function collectAttention(): ICallAttention | undefined {
    try {
        const dialogsNode = new DialogsNode();
        const menusNode = new MenusNode();
        const sections = dialogsState.get().map((_, index) => formatDialog(dialogsNode, index));
        const popup = getVisibleAppPopupMenu();
        if (popup) sections.push(formatPopup(menusNode));
        sections.push(...collectLogViewAttention());
        return sections.length
            ? { text: sections.map((section) => section.text).join("\n\n"), items: sections.map((section) => section.item) }
            : undefined;
    } catch (error) {
        return {
            text: `Attention is required, but the visible UI could not be inspected: ${errMessage(error, "unknown inspection error")}.`,
            items: [{ kind: "dialog" }],
        };
    }
}

/** Scan parsed Log View model state; inline dialogs are not entries in dialogsState. */
function collectLogViewAttention(): IAttentionSection[] {
    const sections: IAttentionSection[] = [];
    const unresolvedKeys = new Set<string>();
    for (const page of pages.query.pages) {
        const editor = page.mainEditor;
        if (page.sessionPrivacy === "user" || !(editor instanceof LogViewEditor)) continue;
        for (const entry of editor.getEntriesSnapshot()) {
            if (!isDialogEntry(entry) || isDialogResolved(entry)) continue;
            const key = `${page.id}:${entry.id}`;
            unresolvedKeys.add(key);
            if (reportedInlineDialogKeys.has(key)) continue;
            reportedInlineDialogKeys.add(key);
            sections.push({
                text: [
                    `An inline Log View dialog is unanswered on page ${JSON.stringify(page.title)} (id ${JSON.stringify(page.id)}): dialog ${JSON.stringify(entry.id)} of type ${JSON.stringify(entry.type)}.`,
                    `Wait for the user in the Log View page, then read pages.logView.dialogResult(${JSON.stringify(entry.id)}). The agent cannot answer this dialog.`,
                ].join(" "),
                item: { kind: "dialog", ...(page.title ? { title: page.title } : {}) },
            });
        }
    }
    for (const key of reportedInlineDialogKeys) {
        if (!unresolvedKeys.has(key)) reportedInlineDialogKeys.delete(key);
    }
    return sections;
}

function formatDialog(dialogsNode: DialogsNode, index: number): IAttentionSection {
    try {
        const adapter = dialogsNode.index(index);
        if (!adapter) return { text: DIALOG_FALLBACK_TEXT, item: { kind: "dialog" } };
        return {
            text: formatResolvedDialog(adapter, index),
            item: { kind: "dialog", ...(adapter.title ? { title: adapter.title } : {}) },
        };
    } catch (error) {
        return { text: `${DIALOG_FALLBACK_TEXT} (${errMessage(error, "dialog descriptor unavailable")})`, item: { kind: "dialog" } };
    }
}

function formatResolvedDialog(adapter: DialogAdapter, index: number): string {
    const title = adapter.title ? ` \"${adapter.title}\"` : "";
    const message = adapter.message ? `: ${adapter.message}` : ".";
    const actions = adapter.buttons.map((button, buttonIndex) =>
        `dialogs[${index}].click(${JSON.stringify(adapter.buttonIds?.[buttonIndex] ?? button)})`,
    );
    actions.push(`dialogs[${index}].cancel()`);
    return [
        `Attention: dialog${title} is open${message}`,
        `Buttons: ${adapter.buttons.join(", ") || "(none)"}`,
        // Ordering is deliberate: this line sits ABOVE "Resolve it with", because a QA run
        // (Haiku, call-only) acted on the first actionable line it read and answered an Unsaved
        // Changes prompt with "Don't Save" on a bare "close the page" instruction — discarding
        // the user's work. The dialog layer cannot know which button is destructive, so the
        // caution has to be unconditional and has to come first.
        "This is the app asking the USER a question, and only one of these buttons may be what"
        + " they want. If they did not say which, do NOT choose one that discards work or data —"
        + " report the question and its options and let them decide.",
        `Resolve it with ${actions.join(" or ")}.`,
    ].join("\n");
}

function formatPopup(menusNode: MenusNode): IAttentionSection {
    return { text: formatPopupText(menusNode), item: { kind: "menu" } };
}

function formatPopupText(menusNode: MenusNode): string {
    try {
        const adapter = menusNode.index(0);
        if (!adapter) return "Attention: a popup menu is open, but its menu node is no longer available.";
        const items = adapter.items;
        const labels = items.map((item) => `${item.label}${item.enabled ? "" : " (disabled)"}`);
        const actions = items
            .filter((item): item is MenuItemInfo & { hasSubmenu: false } => !item.hasSubmenu && item.enabled)
            .map((item) => `menus[0].click(${JSON.stringify(item.id ?? item.label)})`);
        actions.push("menus[0].close()");
        return [
            "Attention: a popup menu is open.",
            `Items: ${labels.length ? labels.join(", ") : "(none)"}`,
            "Menu click prefers a unique id; exact displayed or qualified labels are accepted when no id matches.",
            `Resolve it with ${actions.join(" or ")}.`,
        ].join("\n");
    } catch (error) {
        return `Attention: a popup menu is open, but its items could not be inspected: ${errMessage(error, "unknown menu inspection error")}.`;
    }
}
