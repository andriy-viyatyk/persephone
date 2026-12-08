import { englishMessage, t, untranslated } from "../../../shared/i18n/t";
import type { MessageKey } from "../../../shared/i18n/en";
import { BoardGrant, type BoardGrantInput } from "../../../shared/board/board-grant";
import type { BoardPermissionFlags } from "../../../shared/board/board-permissions";
import type { BoardBrowserSessionDeclaration } from "../../../shared/board/board-browser-sessions";
import { PLATFORM_TERMINAL_CAPABILITY_ID } from "../../../shared/capability-constants";

export const BOARD_PERMISSION_INTRODUCTION = englishMessage("board.permissionIntroduction");
export const LEGACY_PERMISSION_EXPLANATION = englishMessage("board.legacyPermissionExplanation");

export function legacyBoardDeprecationWarning(boardName: string): string {
    return englishMessage("board.legacyBoardDeprecationWarning", {
        boardName,
        manifest: "board-manifest.json",
    });
}

export function legacyBoardsDeprecationToast(boardNames: readonly string[]): string {
    if (boardNames.length === 1) return legacyBoardDeprecationWarning(boardNames[0]);
    return englishMessage("board.legacyBoardsDeprecationToast", {
        count: boardNames.length,
        boardNames: boardNames.join(", "),
        manifest: "board-manifest.json",
    } as never);
}

export function legacyBoardDeprecationWarningForUi(boardName: string): string {
    return t("board.legacyBoardDeprecationWarning", {
        boardName,
        manifest: untranslated("board-manifest.json"),
    });
}

export function legacyBoardsDeprecationToastForUi(boardNames: readonly string[]): string {
    if (boardNames.length === 1) return legacyBoardDeprecationWarningForUi(boardNames[0]);
    return t("board.legacyBoardsDeprecationToast", {
        count: boardNames.length,
        boardNames: boardNames.join(", "),
        manifest: untranslated("board-manifest.json"),
    } as never);
}

// Agent-only durable note. Keep this source literal English and out of the UI catalog.
export const LEGACY_BOARD_AGENT_DEPRECATION_NOTE = "This board's permissions are deprecated because its manifest omits the permissions object or uses the historical array form. Add an object-form permissions block to board-manifest.json.";
export const FULL_ACCESS_DETAIL = englishMessage("board.fullAccessDetail");
export const FULL_ACCESS_LABEL = englishMessage("board.fullAccess");

const FLAG_COPY: Record<keyof BoardPermissionFlags, MessageKey | ""> = {
    execute: "board.permissionExecute",
    service: "board.permissionService",
    fileSystem: "",
    openExternal: "board.permissionOpenExternal",
    appScripting: "board.permissionAppScripting",
    network: "",
    clipboardRead: "board.permissionClipboardRead",
    camera: "board.permissionCamera",
    microphone: "board.permissionMicrophone",
    computerAudio: "board.permissionComputerAudio",
    geolocation: "board.permissionGeolocation",
    notifications: "board.permissionNotifications",
    themes: "board.permissionThemes",
};

export interface BoardPermissionLine {
    /** Stable semantic identity; never derive this from localized or English display copy. */
    kind: string;
    /** English identity/display text retained for agent-facing consumers. */
    text: string;
    detail?: string;
    textKey: MessageKey;
    textParams?: Record<string, string | number>;
    detailKey?: MessageKey;
    fullAccess: boolean;
}

type FlagKey = keyof BoardPermissionFlags;
type FlagValue = BoardPermissionFlags[FlagKey];

function line(
    kind: string,
    textKey: MessageKey,
    textParams?: Record<string, string | number>,
    fullAccess = false,
    detailKey?: MessageKey,
): BoardPermissionLine {
    const resolvedDetailKey = detailKey ?? (fullAccess ? "board.fullAccessDetail" : undefined);
    return {
        kind,
        textKey,
        ...(textParams ? { textParams } : {}),
        text: englishMessage(textKey, textParams as never),
        ...(resolvedDetailKey ? {
            detailKey: resolvedDetailKey,
            detail: englishMessage(resolvedDetailKey),
        } : {}),
        fullAccess,
    };
}

/** Plain-language line for one enabled flag. */
function flagLine(key: FlagKey, value: Exclude<FlagValue, false>): BoardPermissionLine {
    let textKey = FLAG_COPY[key];
    if (key === "fileSystem") {
        textKey = value === "board" ? "board.permissionFileSystemBoard" : "board.permissionFileSystemFull";
    } else if (key === "network") {
        textKey = value === "internet" ? "board.permissionNetworkInternet" : "board.permissionNetworkFull";
    }
    if (!textKey) return line(`${key}:${value}`, "board.permissionNone");
    const fullAccess = key === "execute" || key === "service" || key === "appScripting"
        || (key === "fileSystem" && value === "full")
        || (key === "network" && value === "full");
    return line(
        `${key}:${value}`,
        textKey,
        undefined,
        fullAccess,
        key === "execute" || key === "service" ? "board.permissionProcessAccessDetail" : undefined,
    );
}

/** One line per declared browser session; hosts and purpose only (the id and script path are internal). */
function browserSessionLine({ id, hosts, purpose }: BoardBrowserSessionDeclaration): BoardPermissionLine {
    return line(`browser-session:${id}`, "board.permissionBrowserSession",
        { hosts: hosts.join(", "), purpose }, true, "board.permissionBrowserSessionDetail");
}

const UNRESTRICTED_LINE = line("unrestricted", "board.permissionUnrestricted");

export function boardPermissionLines(grant: BoardGrant): BoardPermissionLine[] {
    const items = grant.items();
    if (items[0]?.kind === "unrestricted") return [UNRESTRICTED_LINE];
    const lines: BoardPermissionLine[] = [];
    for (const item of items) {
        if (item.kind === "flag") lines.push(flagLine(item.flag, item.value));
        else if (item.kind === "browser-session") lines.push(browserSessionLine(item.session));
    }
    if (!lines.length) lines.push(line("none", "board.permissionNone"));
    return lines;
}

export function boardServiceUsesLine(uses: readonly { id: string; version: number }[]): BoardPermissionLine | undefined {
    if (!uses.length) return undefined;
    const textParams = { uses: uses.map(({ id, version }) => `${id}@${version}`).join(", ") };
    // A terminal grant reaches Persephone's own local shell, not only other boards: say so plainly.
    const detailKey = uses.some(({ id }) => id === PLATFORM_TERMINAL_CAPABILITY_ID)
        ? "board.serviceUsesTerminalExplanation"
        : "board.serviceUsesExplanation";
    return {
        kind: "service-uses",
        textKey: "board.serviceUsesGrant",
        textParams,
        text: englishMessage("board.serviceUsesGrant", textParams),
        detailKey,
        detail: englishMessage(detailKey),
        fullAccess: true,
    };
}

export const PERMISSION_CHANGE_TITLE = englishMessage("board.permissionChangeTitle");

export function permissionChangeMessage(boardName: string): string {
    return englishMessage("board.permissionChangeMessage", { boardName });
}

export interface BoardPermissionDiffLine extends BoardPermissionLine {
    /** `kept`: granted and still requested; `added`: newly requested; `removed`: no longer requested. */
    mark: "kept" | "added" | "removed";
}

export function boardPermissionDiffLines(
    granted: BoardGrant,
    proposed: BoardGrantInput,
): BoardPermissionDiffLine[] {
    return granted.compare(proposed).map(({ item, mark }) => item.kind === "unrestricted"
        ? { ...UNRESTRICTED_LINE, mark }
        : item.kind === "browser-session"
            ? { ...browserSessionLine(item.session), mark }
            : { ...flagLine(item.flag, item.value), mark });
}
