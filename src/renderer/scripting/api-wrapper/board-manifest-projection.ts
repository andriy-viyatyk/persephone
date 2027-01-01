import type {
    IBoardCapabilityDeclaration,
    IBoardContentProviderDeclaration,
    IBoardLinkHandlerDeclaration,
    IBoardManifest,
    IBoardSecondaryViewDeclaration,
    IBoardSettingDeclaration,
    IBoardSettingOption,
} from "../../api/types/board-editor";
import { isBoardEditorKind, type NormalizedBoardManifest } from "../../../shared/board/board-manifest-schema";
import { BoardGrant } from "../../../shared/board/board-grant";

type BoardManifestFieldsSource = Partial<Pick<NormalizedBoardManifest,
    | "name"
    | "description"
    | "author"
    | "repository"
    | "version"
    | "standalone"
    | "minAppVersion"
    | "permissions"
    | "minBridgeVersion"
    | "service"
    | "singleInstance"
    | "singleInstanceMasks"
    | "ownPanels"
    | "contentProviders"
    | "capabilities"
    | "linkHandlers"
    | "settings"
    | "fileMasks"
    | "browserUrlMasks"
    | "contentMasks"
    | "folderMasks"
    | "folderEditorMasks"
    | "folderEditorPriority"
    | "editorPriority"
    | "editorName"
    | "editorKind"
    | "editorSources"
    | "secondaryViews"
    | "guides"
>>;

type BoardManifestScriptKey = keyof BoardManifestFieldsSource;
type BoardInfoSegment = "identity" | "limits" | "claims";
type BoardInfoSlot = { readonly segment: BoardInfoSegment; readonly rank: number };

interface IBoardManifestScriptField {
    readonly key: BoardManifestScriptKey;
    /** Returns the script-facing copy, or undefined to omit the key. */
    readonly project: (source: BoardManifestFieldsSource) => unknown;
    /** Board Info `properties` placement, or null when Board Info does not take this key from the table. */
    readonly info: BoardInfoSlot | null;
}

const stringField = (key: BoardManifestScriptKey, info: BoardInfoSlot | null): IBoardManifestScriptField =>
    ({ key, info, project: (source) => (typeof source[key] === "string" ? source[key] : undefined) });
const booleanField = (key: BoardManifestScriptKey, info: BoardInfoSlot | null): IBoardManifestScriptField =>
    ({ key, info, project: (source) => (typeof source[key] === "boolean" ? source[key] : undefined) });
const numberField = (key: BoardManifestScriptKey, info: BoardInfoSlot | null): IBoardManifestScriptField =>
    ({ key, info, project: (source) => (typeof source[key] === "number" ? source[key] : undefined) });
const listField = (key: BoardManifestScriptKey, info: BoardInfoSlot | null): IBoardManifestScriptField =>
    ({ key, info, project: (source) => {
        const value = source[key];
        return Array.isArray(value) ? [...value] : undefined;
    } });

const identity = (rank: number): BoardInfoSlot => ({ segment: "identity", rank });
const limits = (rank: number): BoardInfoSlot => ({ segment: "limits", rank });
const claims = (rank: number): BoardInfoSlot => ({ segment: "claims", rank });

// Array order is the IBoardManifest key order; info.rank is the Board Info properties key order.
// Both are agent-visible JSON order.
const BOARD_MANIFEST_SCRIPT_FIELDS: readonly IBoardManifestScriptField[] = [
    stringField("name", identity(1)),
    stringField("description", identity(2)),
    stringField("author", identity(3)),
    stringField("repository", identity(4)),
    stringField("version", null),
    booleanField("standalone", limits(5)),
    stringField("minAppVersion", limits(8)),
    {
        key: "permissions",
        info: null,
        project: (source) => (source.permissions !== undefined ? BoardGrant.from(source.permissions).clone() : undefined),
    },
    stringField("minBridgeVersion", limits(9)),
    stringField("service", limits(10)),
    { key: "singleInstance", info: limits(6), project: (source) => source.singleInstance },
    listField("singleInstanceMasks", limits(7)),
    booleanField("ownPanels", null),
    {
        key: "contentProviders",
        info: claims(21),
        project: (source) => source.contentProviders?.map(projectBoardContentProvider),
    },
    { key: "capabilities", info: claims(22), project: (source) => source.capabilities?.map(projectBoardCapability) },
    { key: "linkHandlers", info: claims(23), project: (source) => source.linkHandlers?.map(projectBoardLinkHandler) },
    { key: "settings", info: claims(24), project: (source) => source.settings?.map(projectBoardSetting) },
    listField("fileMasks", claims(11)),
    listField("browserUrlMasks", claims(12)),
    listField("contentMasks", claims(13)),
    listField("folderMasks", claims(14)),
    listField("folderEditorMasks", claims(15)),
    numberField("folderEditorPriority", claims(16)),
    numberField("editorPriority", claims(17)),
    stringField("editorName", claims(18)),
    { key: "editorKind", info: claims(19), project: (source) => (isBoardEditorKind(source.editorKind) ? source.editorKind : undefined) },
    {
        key: "editorSources",
        info: claims(20),
        project: (source) => (source.editorSources === "local" || source.editorSources === "any" ? source.editorSources : undefined),
    },
    {
        key: "secondaryViews",
        info: claims(25),
        project: (source) => source.secondaryViews?.map(projectBoardSecondaryView),
    },
    { key: "guides", info: claims(26), project: (source) => source.guides },
];

function boardInfoSegmentFields(segment: BoardInfoSegment): readonly IBoardManifestScriptField[] {
    return BOARD_MANIFEST_SCRIPT_FIELDS
        .flatMap((field) => (field.info?.segment === segment ? [{ field, rank: field.info.rank }] : []))
        .sort((a, b) => a.rank - b.rank)
        .map((entry) => entry.field);
}

const BOARD_INFO_SEGMENT_FIELDS: Record<BoardInfoSegment, readonly IBoardManifestScriptField[]> = {
    identity: boardInfoSegmentFields("identity"),
    limits: boardInfoSegmentFields("limits"),
    claims: boardInfoSegmentFields("claims"),
};

/** Project a normalized manifest into the copied script API shape. */
export function projectBoardManifest(manifest: NormalizedBoardManifest): IBoardManifest | undefined {
    if (typeof manifest.schemaVersion !== "number") return undefined;
    return { schemaVersion: manifest.schemaVersion, ...projectBoardManifestFields(manifest) } as IBoardManifest;
}

/** Project the table fields in manifest order. */
export function projectBoardManifestFields(source: BoardManifestFieldsSource): Partial<BoardManifestFieldsSource> {
    return projectFields(BOARD_MANIFEST_SCRIPT_FIELDS, source);
}

/** Board Info order: the table fields that Board Info takes from the table, grouped by where Board Info's own extras go. */
export function projectBoardInfoFieldSegments(
    source: BoardManifestFieldsSource,
): Record<BoardInfoSegment, Partial<BoardManifestFieldsSource>> {
    return {
        identity: projectFields(BOARD_INFO_SEGMENT_FIELDS.identity, source),
        limits: projectFields(BOARD_INFO_SEGMENT_FIELDS.limits, source),
        claims: projectFields(BOARD_INFO_SEGMENT_FIELDS.claims, source),
    };
}

function projectFields(
    fields: readonly IBoardManifestScriptField[],
    source: BoardManifestFieldsSource,
): Partial<BoardManifestFieldsSource> {
    const copy: Partial<BoardManifestFieldsSource> = {};
    for (const field of fields) {
        const value = field.project(source);
        if (value !== undefined) Object.assign(copy, { [field.key]: value });
    }
    return copy;
}

export function projectBoardCapability(capability: {
    id: string;
    representation?: string;
    version?: number;
    priority?: number;
    accepts?: string[];
    payloadSchema?: unknown;
    title?: string;
    headless?: boolean;
    alwaysOpensNewPage?: boolean;
}): IBoardCapabilityDeclaration {
    return {
        id: capability.id,
        ...(capability.representation !== undefined ? { representation: capability.representation } : {}),
        ...(capability.version !== undefined ? { version: capability.version } : {}),
        ...(capability.priority !== undefined ? { priority: capability.priority } : {}),
        ...(capability.accepts !== undefined ? { accepts: [...capability.accepts] } : {}),
        ...(Object.prototype.hasOwnProperty.call(capability, "payloadSchema")
            ? { payloadSchema: cloneJson(capability.payloadSchema) }
            : {}),
        ...(capability.title !== undefined ? { title: capability.title } : {}),
        ...(capability.headless !== undefined ? { headless: capability.headless } : {}),
        ...(capability.alwaysOpensNewPage !== undefined
            ? { alwaysOpensNewPage: capability.alwaysOpensNewPage }
            : {}),
    };
}

export function projectBoardLinkHandler(handler: {
    schemes: string[];
    capability: string;
    version: number;
}): IBoardLinkHandlerDeclaration {
    return { schemes: [...handler.schemes], capability: handler.capability, version: handler.version };
}

export function projectBoardContentProvider(provider: {
    type: string;
    schemes?: string[];
    tree?: boolean;
}): IBoardContentProviderDeclaration {
    return {
        type: provider.type,
        schemes: provider.schemes ? [...provider.schemes] : [],
        ...(provider.tree === true ? { tree: true } : {}),
    };
}

export function projectBoardSetting(setting: {
    id: string;
    type: "string" | "boolean" | "number" | "enum";
    default: string | boolean | number;
    options?: (string | IBoardSettingOption)[];
    format?: string;
    label?: string;
    description?: string;
}): IBoardSettingDeclaration {
    return { ...setting, ...(setting.options ? { options: [...setting.options] } : {}) };
}

export function projectBoardSecondaryView(view: {
    id: string;
    html?: string;
    title?: string;
}): IBoardSecondaryViewDeclaration {
    return {
        id: view.id,
        ...(typeof view.html === "string" ? { html: view.html } : {}),
        ...(typeof view.title === "string" ? { title: view.title } : {}),
    };
}

export function copyDefined<T extends object, K extends keyof T>(source: T, keys: readonly K[]): Partial<Pick<T, K>> {
    const copy: Partial<Pick<T, K>> = {};
    for (const key of keys) {
        if (source[key] !== undefined) Object.assign(copy, { [key]: source[key] });
    }
    return copy;
}

function cloneJson(value: unknown): unknown {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value)) as unknown;
}
