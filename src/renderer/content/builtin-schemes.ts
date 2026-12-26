import { EditorId } from "../../shared/editor-ids";
import { decodeFolderEditorLink } from "./folder-editor-link";
import type { ILinkData } from "../../shared/link-data";
import { errMessage } from "../../shared/utils";
import { t } from "../../shared/i18n/t";
import { parseGuideUrl } from "../../shared/guides/guide-links";
import {
    effectivePathOf,
    resolveUrlToPipeDescriptor,
    virtualPipeDescriptor,
} from "./link-utils";
import { registerScheme, type SchemeHookContext } from "./scheme-registry";
import { editorCatalog } from "../editors/base/editor-catalog";
import { isBoardEditorId } from "../../shared/board/board-editor-id";
import { getGuidePage } from "../guides";
import { editorRegistry } from "../editors/base/editorRegistry";
import { app } from "../api/app";
import { resolveSourceSession } from "../api/pages/page-source-session";
import { mnemeConnection } from "../api/mneme/mneme-connection";
import { mnemeClient } from "../api/mneme/mneme-client";
import { MNEME_PREFIX, toMnemeAddress, toMnemeHref } from "../../shared/mneme-link";

async function parsePassThrough(data: ILinkData, context: SchemeHookContext): Promise<void> {
    data.url = data.href;
    await context.handoff();
}

/**
 * Old links hold the raw name. The one place that falls back to it: only when the raw text differs from the decoded
 * address, the decoded document does not exist and the raw one does. A failed `stat` never means "missing".
 */
async function mnemeTarget(link: string): Promise<{ address: string; fragment?: string }> {
    const target = toMnemeAddress(link);
    const raw = link.slice(MNEME_PREFIX.length);
    const client = mnemeConnection.getClient();
    if (raw === target.address || !client) return target;
    // A folder does not count: `C` must not win over the document `C# notes.md`.
    const isDocument = async (address: string) => {
        const stat = await mnemeClient.stat(client, address);
        return stat.exists && !stat.isDir;
    };
    try {
        if (!(await isDocument(target.address)) && await isDocument(raw)) return { address: raw };
    } catch {
        // Mneme cannot answer: keep the decoded form.
    }
    return target;
}

async function parseMneme(data: ILinkData, context: SchemeHookContext): Promise<void> {
    // Scheme dispatch selects this parser from a present href.
    const { address, fragment } = await mnemeTarget(data.href!);
    data.url = toMnemeHref(address);
    if (fragment) data.fragment ??= fragment;
    await context.handoff();
}

async function parseVirtual(
    data: ILinkData,
    context: SchemeHookContext,
    target: string,
): Promise<void> {
    data.url = data.href;
    data.target ??= target;
    await context.handoff();
}

async function parseFolderEditor(data: ILinkData, context: SchemeHookContext): Promise<void> {
    // Scheme dispatch selects this parser from a present href.
    const decoded = decodeFolderEditorLink(data.href!);
    const parsed = decoded && { editorId: decoded.editorId, anchorFolder: decoded.anchorFolder };
    if (!parsed) {
        data.action = { kind: "notice", message: t("api.invalidFolderEditorLink", { href: data.href }), level: "warning" };
        return;
    }
    data.url = data.href;
    data.target = parsed.editorId;
    data.folderPath = parsed.anchorFolder;
    await context.handoff();
}

async function parseGuide(data: ILinkData, context: SchemeHookContext): Promise<void> {
    // Scheme dispatch selects this parser from a present href.
    const parsed = parseGuideUrl(data.href!);
    if (!parsed) {
        data.action = { kind: "notice", message: t("api.invalidGuideLink", { href: data.href }), level: "warning" };
        return;
    }
    data.url = parsed.url;
    if (parsed.fragment) data.fragment ??= parsed.fragment;
    data.target ??= EditorId.mdView;
    await context.handoff();
}

const httpContentExtensions = new Set([
    ".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".jsx", ".tsx",
    ".json", ".jsonc", ".jsonl", ".css", ".scss", ".less",
    ".xml", ".xsl", ".xslt", ".xsd", ".yaml", ".yml", ".toml",
    ".ini", ".cfg", ".conf", ".sh", ".bash", ".zsh", ".bat", ".cmd",
    ".ps1", ".py", ".rb", ".go", ".rs", ".java", ".kt", ".swift",
    ".c", ".h", ".cpp", ".cc", ".cxx", ".hpp", ".cs", ".php", ".r",
    ".lua", ".sql", ".graphql", ".gql", ".proto",
    ".md", ".markdown", ".csv", ".svg", ".txt", ".log", ".env", ".dockerfile",
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico",
    ".pdf",
    ".mp4", ".webm", ".ogg", ".m3u8", ".m3u",
    ".mp3", ".wav", ".aac", ".flac", ".m4a", ".wma", ".opus", ".avi", ".mkv", ".mov",
]);
const httpBrowserFallbackExtensions = new Set([".pdf"]);

async function resolveVirtual(
    data: ILinkData,
    context: SchemeHookContext,
): Promise<void> {
    // Scheme resolution runs after the parser supplies the URL.
    if (data.target === "browser" || data.browserMode) {
        data.pipeDescriptor = virtualPipeDescriptor(data.url!);
        data.pipe = context.createPipe(data.pipeDescriptor);
        data.action = { kind: "browser" };
        return;
    }
    data.target ||= EditorId.monaco;
    data.pipeDescriptor = virtualPipeDescriptor(data.url!);
    data.pipe = context.createPipe(data.pipeDescriptor);
    await context.handoff();
}

async function resolveData(data: ILinkData, context: SchemeHookContext): Promise<void> {
    // Scheme resolution runs after the parser supplies the URL.
    if (data.target === "image.edit" && data.url?.startsWith("data:image/")) {
        data.action = { kind: "capability", id: "image.edit", payload: { dataUrl: data.url, title: data.title || "drawing" } };
        return;
    }

    if (data.target === "browser" || data.browserMode) {
        data.pipeDescriptor = resolveUrlToPipeDescriptor(data.url!, data) ?? undefined;
        if (data.pipeDescriptor) data.pipe = context.createPipe(data.pipeDescriptor);
        data.action = { kind: "browser" };
        return;
    }

    data.target = data.target || editorCatalog.resolveFile(data.url!, data.url!) || EditorId.monaco;
    data.pipeDescriptor = resolveUrlToPipeDescriptor(data.url!, data) ?? undefined;
    if (!data.pipeDescriptor) return;
    data.pipe = context.createPipe(data.pipeDescriptor);
    await context.handoff();
}

async function resolveMneme(data: ILinkData, context: SchemeHookContext): Promise<void> {
    // Scheme resolution runs after the parser supplies the URL.
    const path = toMnemeAddress(data.url!).address;
    data.target = data.target || editorRegistry.resolveId(path) || EditorId.monaco;
    data.pipeDescriptor = {
        provider: { type: "mneme", config: { path } },
        transformers: [],
    };
    data.pipe = context.createPipe(data.pipeDescriptor);
    await context.handoff();
}

async function resolveGuide(data: ILinkData, context: SchemeHookContext): Promise<void> {
    // Scheme resolution runs after the parser supplies the URL.
    const parsed = parseGuideUrl(data.url!);
    if (!parsed) {
        data.action = { kind: "notice", message: t("api.invalidGuideUrl", { url: data.url }), level: "error" };
        return;
    }

    data.url = parsed.url;
    data.target = EditorId.mdView;
    data.pipeDescriptor = {
        provider: { type: "guide", config: { path: parsed.path } },
        transformers: [],
    };

    try {
        const page = await getGuidePage(parsed.path);
        if (!page) {
            data.action = { kind: "notice", message: t("api.guideNotFound", { path: parsed.path }), level: "error" };
            return;
        }

        data.title ??= page.title;
        data.pipe = context.createPipe(data.pipeDescriptor);
        await context.handoff();
    } catch (error) {
        data.action = {
            kind: "notice",
            message: t("api.failedToOpenGuide", { path: parsed.path, error: errMessage(error) }),
            level: "error",
        };
    }
}

async function resolveHttp(data: ILinkData, context: SchemeHookContext): Promise<void> {
    // Scheme resolution runs after the parser supplies the URL.
    // A link out of routed content opens in a browser page on the same route, whatever editor it asks for.
    const source = resolveSourceSession(data.sourceSession, false, app.pages.query.focusedPage);
    const named = data.browserMode !== undefined && data.browserMode !== "internal";
    if (source?.route && !named && !data.sessionHandle) {
        data.sourceSession = source;
        // A request with a method, headers or body cannot be carried by a browser page.
        if (data.target === "http.request.open" || (data.method && data.method !== "GET") || data.body !== undefined) {
            data.action = { kind: "notice", message: t("browser.linkRouteUnavailable"), level: "warning" };
            return;
        }
        data.pipeDescriptor = resolveUrlToPipeDescriptor(data.url!, data) ?? undefined;
        if (data.pipeDescriptor) data.pipe = context.createPipe(data.pipeDescriptor);
        data.action = { kind: "browser" };
        return;
    }

    if (data.target === "http.request.open") {
        const title = requestTitle(data.url!);
        const payload = {
            url: data.url!,
            ...(data.method !== undefined ? { method: data.method } : {}),
            ...(data.headers !== undefined ? { headers: data.headers } : {}),
            ...(data.body !== undefined ? { body: data.body } : {}),
            title,
        };
        data.pipeDescriptor = resolveUrlToPipeDescriptor(data.url!, data) ?? undefined;
        if (data.pipeDescriptor) data.pipe = context.createPipe(data.pipeDescriptor);
        data.action = { kind: "capability", id: "http.request.open", payload };
        return;
    }

    const openInBrowser = data.target === "browser";
    const effectivePath = effectivePathOf(data.url!);
    const ext = effectivePath.includes(".")
        ? effectivePath.slice(effectivePath.lastIndexOf(".")).toLowerCase()
        : "";
    const hasContentExtension = httpContentExtensions.has(ext);
    let headerTarget: string | undefined;
    let headerBrowserFallback = false;

    if (!hasContentExtension && data.headers) {
        const accept = data.headers["accept"] || data.headers["Accept"] || "";
        if (accept.includes("image/")) headerTarget = EditorId.imageView;
        else if (accept.includes("pdf")) headerBrowserFallback = true;
        else if (
            accept.includes("json")
            || accept.includes("xml")
            || accept.includes("css")
            || accept.includes("javascript")
            || accept.includes("text/")
            || accept.includes("*/*")
        ) headerTarget = EditorId.monaco;
    }

    // A board that registered this extension as a custom editor (a font, an office document)
    // is content intent too; otherwise the browser would just download the file.
    const boardClaimsExtension = !hasContentExtension && !!ext
        && isBoardEditorId(editorCatalog.resolveFile(data.url!, effectivePath));

    const hasExplicitEditorTarget = data.target && data.target !== "browser";
    const hasContentIntent = hasContentExtension || boardClaimsExtension || !!data.headers || !!data.fallbackTarget;
    const browserMode = data.browserMode;
    if (browserMode || openInBrowser || (!hasContentIntent && !hasExplicitEditorTarget)) {
        data.pipeDescriptor = resolveUrlToPipeDescriptor(data.url!, data) ?? undefined;
        if (data.pipeDescriptor) data.pipe = context.createPipe(data.pipeDescriptor);
        data.action = { kind: "browser" };
        return;
    }

    const resolvedTarget = hasContentIntent
        ? editorCatalog.resolveFile(data.url!, effectivePath)
        : undefined;
    const boardWins = !!resolvedTarget && isBoardEditorId(resolvedTarget);

    if (
        (httpBrowserFallbackExtensions.has(ext) || headerBrowserFallback)
        && !boardWins
        && !hasExplicitEditorTarget
    ) {
        data.pipeDescriptor = resolveUrlToPipeDescriptor(data.url!, data) ?? undefined;
        if (data.pipeDescriptor) data.pipe = context.createPipe(data.pipeDescriptor);
        data.action = { kind: "browser" };
        return;
    }

    data.target = data.target
        || (boardWins ? resolvedTarget : undefined)
        || data.fallbackTarget
        || headerTarget
        || resolvedTarget;

    const pipeDescriptor = resolveUrlToPipeDescriptor(data.url!, data);
    if (!pipeDescriptor) return;

    data.pipeDescriptor = pipeDescriptor;
    data.pipe = context.createPipe(pipeDescriptor);
    await context.handoff();
}

function requestTitle(url: string): string {
    try {
        return `${new URL(url).hostname}.rest.json`;
    } catch {
        return "request.rest.json";
    }
}

// ── Built-in scheme declarations ────────────────────────────────────────────

const platformRegistration = { origin: "platform" } as const;

registerScheme("http", { parse: parsePassThrough, resolve: resolveHttp }, platformRegistration);
registerScheme("https", { parse: parsePassThrough, resolve: resolveHttp }, platformRegistration);
registerScheme("data", { parse: parsePassThrough, resolve: resolveData }, platformRegistration);
registerScheme("folder-editor", { parse: parseFolderEditor, resolve: resolveVirtual }, platformRegistration);
registerScheme("git-tree", { parse: (data, context) => parseVirtual(data, context, EditorId.gitTree), resolve: resolveVirtual }, platformRegistration);
registerScheme("mneme", { parse: parseMneme, resolve: resolveMneme }, platformRegistration);
registerScheme("mneme-folder", { parse: (data, context) => parseVirtual(data, context, EditorId.mnemeRoot), resolve: resolveVirtual }, platformRegistration);
registerScheme("persephone-board", { parse: (data, context) => parseVirtual(data, context, EditorId.boardView), resolve: resolveVirtual }, platformRegistration);
registerScheme("persephone-guide", { parse: parseGuide, resolve: resolveGuide }, platformRegistration);
registerScheme("persephone-toolset", { parse: (data, context) => parseVirtual(data, context, EditorId.toolsetView), resolve: resolveVirtual }, platformRegistration);
registerScheme("tree-category", { parse: (data, context) => parseVirtual(data, context, EditorId.categoryView), resolve: resolveVirtual }, platformRegistration);
