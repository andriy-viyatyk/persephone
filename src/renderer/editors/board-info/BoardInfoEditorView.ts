import { app } from "../../api/app";
import { boardInstallRegistry } from "../../api/boards/board-install-registry";
import { boardRegistry } from "../../api/boards/board-registry";
import { BoardGrant } from "../../../shared/board/board-grant";
import { requestBoardTrust } from "../../api/boards/request-board-trust";
import { legacyBoardDeprecationWarningForUi } from "../../api/boards/board-permission-copy";
import { boardDisplayText, boardMetadataKeys } from "../../api/boards/board-display-text";
import { createBoardPermissionChangeList, createBoardPermissionList, createBoardServiceUsesPermissionList } from "../board/board-permission-list";
import { publishedBoards } from "../../api/boards/published-boards";
import { publishedBoardDisplayText } from "../../api/boards/published-board-display-text";
import { getActiveLocale } from "../../../shared/i18n/active-locale";
import { createLinkData } from "../../../shared/link-data";
import { compareVersions } from "../../../shared/version-utils";
import type { PublishedBoardInfo, PublishedBoardVersion } from "../../../ipc/api-param-types";
import { formatBytes } from "../../core/utils/format-bytes";
import { formatDateTime } from "../../core/utils/format";
import { PageToolbarView, type PageToolbarViewProps } from "../base/PageToolbarView";
import {
    BoardInfoEditorModel,
    type BoardInfoEditorState,
    type BoardPropsInfo,
} from "./BoardInfoEditorModel";
import { BoardScreenshotView } from "./BoardScreenshotView";
import { ButtonView, type ButtonViewProps } from "../../uikit/Button/ButtonView";
import { ProgressBarView } from "../../uikit/ProgressBar/ProgressBarView";
import { createPanelElement, type PanelStyleProps } from "../../uikit/Panel/panel-style";
import { createTextElement, type TextStyleProps } from "../../uikit/Text/text-style";
import { VanillaView, type IOwnedView } from "../../uikit/shared/vanilla-view";
import { t, untranslated } from "../../../shared/i18n/t";
import type { MessageKey } from "../../../shared/i18n/en";
import "../../uikit/Button/Button.css";
import "../../uikit/Panel/Panel.css";
import "../../uikit/ProgressBar/ProgressBar.css";
import "../../uikit/Text/Text.css";

function isHttpUrl(value: string | undefined): boolean {
    return !!value && /^https?:\/\//i.test(value);
}

type TileStatus =
    | { kind: "idle" }
    | { kind: "downloading"; received?: number; total?: number }
    | { kind: "error"; error?: string }
    | { kind: "downloaded"; root: string }
    | { kind: "registered"; root: string };

const selectSurfaceState = (state: BoardInfoEditorState) => ({
    boardRoot: state.boardRoot,
    folderPath: state.folderPath,
    matches: state.matches,
    installDir: state.installDir,
    installUi: state.installUi,
    props: state.props,
    versions: state.versions,
    versionsState: state.versionsState,
});

const selectAutoSwitchState = (state: BoardInfoEditorState) => ({
    matchCount: state.matches.length,
    isProperties: Boolean(state.boardRoot),
});

type SurfaceState = ReturnType<typeof selectSurfaceState>;

interface BoardInfoBodyProps extends SurfaceState {
    model: BoardInfoEditorModel;
    catalog: PublishedBoardInfo[];
}


function panel(props: PanelStyleProps, ...children: Node[]): HTMLDivElement {
    return createPanelElement(props, children);
}

function text(value: string, props: TextStyleProps = {}): HTMLSpanElement {
    return createTextElement(value, props);
}

export class BoardInfoEditorView extends VanillaView<{ model: BoardInfoEditorModel }> {
    private model: BoardInfoEditorModel;
    private pageToolbar!: PageToolbarView;
    private body!: BoardInfoBodyView;

    public constructor(props: { model: BoardInfoEditorModel }) {
        const root = createPanelElement({
            name: "board-info-editor",
            direction: "column",
            width: "100%",
            height: "100%",
            minHeight: 0,
        });
        root.dataset.type = "board-info-editor";
        super(props, root);
        this.model = props.model;
    }

    protected onMount(): void {
        this.pageToolbar = this.child(new PageToolbarView(this.pageToolbarProps()));
        this.body = this.child(new BoardInfoBodyView(this.bodyProps(selectSurfaceState(this.model.state.get()))));
        this.root.append(this.pageToolbar.root, this.body.root);
        this.pageToolbar.mount();
        this.body.mount();

        this.bind(this.model.state, selectSurfaceState, (state) => this.applySurfaceState(state));
        this.bind(this.model.state, selectAutoSwitchState, () => this.maybeAutoSwitch());
        this.own(boardInstallRegistry.subscribeInstalled(() => this.syncSurface()));
        this.own(boardRegistry.subscribeMembership(() => this.syncSurface()));
        this.own(publishedBoards.subscribeCatalog(() => this.syncSurface()));
        this.listen(window, "focus", () => {
            if (this.model.mode === "properties") void this.model.loadProperties();
            else void this.model.reconcile();
        });
    }

    protected onUpdate(props: { model: BoardInfoEditorModel }): void {
        this.model = props.model;
        this.applySurfaceState(selectSurfaceState(this.model.state.get()));
    }

    private pageToolbarProps(): PageToolbarViewProps {
        return {
            model: this.model,
            name: this.model.mode === "properties" ? "Board properties" : "Install editor",
        };
    }

    private bodyProps(state: SurfaceState): BoardInfoBodyProps {
        return {
            ...state,
            model: this.model,
            catalog: publishedBoards.getCatalog(),
        };
    }

    private applySurfaceState(state: SurfaceState): void {
        this.pageToolbar.update(this.pageToolbarProps());
        this.body.update(this.bodyProps(state));
    }

    private syncSurface(): void {
        this.applySurfaceState(selectSurfaceState(this.model.state.get()));
    }

    private maybeAutoSwitch(): void {
        if (this.model.mode === "install" && this.model.shouldAutoSwitch()) {
            void this.model.autoSwitchToNatural();
        }
    }
}

class BoardInfoBodyView extends VanillaView<BoardInfoBodyProps> {
    private readonly dynamicChildren: IOwnedView[] = [];
    private readonly transientCleanups: Array<() => void> = [];

    public constructor(props: BoardInfoBodyProps) {
        super(props, createPanelElement({
            direction: "column",
            flex: 1,
            minHeight: 0,
            overflowY: "auto",
            align: "stretch",
            gap: "lg",
            paddingX: "xl",
            paddingY: "lg",
        }));
    }

    protected onMount(): void {
        this.sync(this.props);
    }

    protected onUpdate(props: BoardInfoBodyProps): void {
        this.sync(props);
    }

    protected onDispose(): void {
        this.clearTransientCleanups();
    }

    private sync(props: BoardInfoBodyProps): void {
        this.releaseDynamicChildren();
        this.clearTransientCleanups();
        this.root.replaceChildren();
        if (props.boardRoot) this.renderProperties(props);
        else this.renderInstall(props);
    }

    private renderInstall(props: BoardInfoBodyProps): void {
        this.root.append(text(
            props.folderPath !== undefined
                ? t("shell.installEditorForFolder")
                : t("board.infoInstallFile"),
            { size: "lg", bold: true },
        ));

        const location = panel({ direction: "column", gap: "xs", align: "stretch" },
            text(t("board.installLocation"), { size: "sm", color: "light" }));
        const locationRow = panel({ direction: "row", gap: "sm", align: "center" },
            text(props.installDir ?? "", { size: "sm" }));
        this.addButton(locationRow, {
            name: "board-info-browse",
            size: "sm",
            variant: "link",
            children: t("dialogs.createBoardBrowse"),
            onClick: () => void props.model.changeInstallDir(),
        });
        location.append(locationRow);
        this.root.append(location);

        if (props.matches.length === 0) {
            this.root.append(text(
                props.folderPath !== undefined
                    ? t("board.noInstallableFolder")
                    : t("board.noInstallableFileType"),
                {
                    size: "sm",
                    color: "light",
                },
            ));
            return;
        }

        for (const entry of props.matches) this.renderInstallTile(props, entry);
    }

    private renderInstallTile(props: BoardInfoBodyProps, entry: PublishedBoardInfo): void {
        const display = publishedBoardDisplayText(entry, getActiveLocale());
        const tile = panel({
            direction: "row",
            gap: "md",
            align: "start",
            border: true,
            borderColor: "default",
            rounded: "sm",
            padding: "md",
        });
        this.addChild(tile, new BoardScreenshotView({ url: entry.screenshotUrl }));
        const details = panel({ direction: "column", gap: "sm", align: "stretch", flex: 1, minWidth: 0 });
        details.append(panel({ direction: "row", align: "baseline", gap: "sm" },
            text(display.name, { bold: true }),
            text(`v${entry.version}`, { size: "sm", color: "light" }),
            text(formatBytes(entry.archive.size), { size: "sm", color: "light" })));
        if (display.description) details.append(text(display.description, { size: "sm" }));
        if ((entry.fileMasks?.length ?? 0) > 0) {
            const masks = panel({ direction: "row", align: "center", gap: "xs", wrap: true },
                text(t("board.filesLabel"), { size: "sm", color: "light" }));
            for (const mask of entry.fileMasks ?? []) masks.append(this.maskChip(mask));
            if ((entry.folderMasks?.length ?? 0) > 0) {
                masks.append(text(t("board.inLabel"), { size: "sm", color: "light" }));
                for (const mask of entry.folderMasks ?? []) masks.append(this.maskChip(mask));
            }
            details.append(masks);
        }
        if ((entry.folderEditorMasks?.length ?? 0) > 0) {
            const masks = panel({ direction: "row", align: "center", gap: "xs", wrap: true },
                text(t("dialogs.createBoardFolderLabel"), { size: "sm", color: "light" }));
            for (const mask of entry.folderEditorMasks ?? []) masks.append(this.maskChip(mask));
            details.append(masks);
        }

        const status = this.tileStatus(props, entry);
        if (status.kind === "idle") {
            const actions = panel({ direction: "row", gap: "sm" });
            this.addButton(actions, {
                name: "board-info-download",
                variant: "link",
                children: t("board.download"),
                onClick: () => void props.model.download(entry),
            });
            details.append(actions);
        } else if (status.kind === "downloading") {
            const downloading = panel({ direction: "column", gap: "xs", align: "stretch" });
            this.addChild(downloading, new ProgressBarView({
                name: "board-info-progress",
                value: status.received,
                max: status.total ?? entry.archive.size,
            }));
            const progressRow = panel({ direction: "row", align: "center", gap: "sm" },
                text(`${formatBytes(status.received ?? 0)} / ${formatBytes(status.total ?? entry.archive.size)}`, {
                    size: "sm",
                    color: "light",
                }));
            this.addButton(progressRow, {
                name: "board-info-cancel",
                size: "sm",
                variant: "link",
                children: t("common.cancel"),
                onClick: () => props.model.cancelDownload(entry),
            });
            downloading.append(progressRow);
            details.append(downloading);
        } else if (status.kind === "error") {
            const error = panel({ direction: "column", gap: "xs", align: "stretch" },
                text(status.error ?? t("board.downloadFailed"), { size: "sm", color: "danger" }));
            const actions = panel({ direction: "row", gap: "sm" });
            this.addButton(actions, {
                name: "board-info-retry",
                variant: "link",
                children: t("menus.retry"),
                onClick: () => void props.model.download(entry),
            });
            error.append(actions);
            details.append(error);
        } else if (status.kind === "downloaded") {
            const downloaded = panel({ direction: "column", gap: "sm", align: "stretch" },
                text(t("board.downloadedNotRegistered"), { size: "sm", color: "warning" }),
                text(status.root, { size: "sm", color: "light" }),
                text(t("board.askAgentReviewBoard"), {
                    size: "sm",
                    color: "light",
                }));
            const actions = panel({ direction: "row", gap: "sm" });
            this.addButton(actions, {
                name: "board-info-register",
                variant: "link",
                children: t("board.registerBoard"),
                onClick: () => void props.model.register(entry),
            });
            this.addButton(actions, {
                name: "board-info-delete",
                variant: "danger",
                children: t("board.deleteDownload"),
                onClick: () => void props.model.deleteDownload(entry),
            });
            downloaded.append(actions);
            details.append(downloaded);
        } else {
            details.append(text(t("board.installed"), { size: "sm", color: "success" }));
        }
        tile.append(details);
        this.root.append(tile);
    }

    private renderProperties(props: BoardInfoBodyProps): void {
        const info = props.props;
        if (!info) return;
        if (info.missing) {
            this.root.append(
                text(info.name, { size: "lg", bold: true }),
                text(t("board.boardMissingOnDisk"), {
                    size: "sm",
                    color: "warning",
                }),
            );
            return;
        }

        const screenshotUrl = info.catalogId
            ? props.catalog.find((board) => board.id === info.catalogId)?.screenshotUrl
            : undefined;
        const heading = panel({ direction: "row", align: "start", gap: "md" });
        this.addChild(heading, new BoardScreenshotView({ url: screenshotUrl }));
        const displayName = boardDisplayText(info.root, undefined, boardMetadataKeys.name, info.name);
        const headingDetails = panel({ direction: "row", align: "baseline", gap: "sm", wrap: true, flex: 1, minWidth: 0 },
            text(displayName, { size: "lg", bold: true }));
        if (info.installedVersion) headingDetails.append(text(`${untranslated("v")}${info.installedVersion}`, { size: "sm", color: "light" }));
        const trusted = boardRegistry.isTrusted(info.root);
        headingDetails.append(text(trusted ? t("board.trusted") : t("board.notTrusted"), {
            size: "sm",
            color: trusted ? "success" : "warning",
        }));
        heading.append(headingDetails);
        this.root.append(heading);

        const metadata = panel({ direction: "column", gap: "xs", align: "stretch" });
        if (info.description) metadata.append(this.infoRow(t("board.descriptionLabel"), text(
            boardDisplayText(info.root, undefined, boardMetadataKeys.description, info.description),
            { size: "sm" },
        )));
        if (info.author) metadata.append(this.infoRow(t("board.authorLabel"), text(info.author, { size: "sm" })));
        if (info.repository) {
            const repository = text(info.repository, { size: "sm", hoverUnderline: isHttpUrl(info.repository) });
            if (isHttpUrl(info.repository)) {
                const repositoryUrl = info.repository;
                const openRepository = (): void => {
                    void app.events.openRawLink.sendAsync(createLinkData(repositoryUrl));
                };
                this.transientCleanups.push(this.listen(repository, "click", openRepository));
            }
            metadata.append(this.infoRow(t("board.repositoryLabel"), repository));
        }
        metadata.append(this.infoRow(t("board.locationLabel"), text(info.root, { size: "sm" })));
        if ((info.fileMasks?.length ?? 0) > 0) {
            const masks = panel({ direction: "row", align: "center", gap: "xs", wrap: true });
            if (info.editorName) masks.append(text(boardDisplayText(info.root, undefined, boardMetadataKeys.editorName, info.editorName), { size: "sm" }));
            for (const mask of info.fileMasks ?? []) masks.append(this.maskChip(mask));
            if ((info.folderMasks?.length ?? 0) > 0) {
                masks.append(text(t("board.inLabel"), { size: "sm", color: "light" }));
                for (const mask of info.folderMasks ?? []) masks.append(this.maskChip(mask));
            }
            if (info.editorKind) masks.append(text(`(${untranslated(info.editorKind)})`, { size: "sm", color: "light" }));
            metadata.append(this.infoRow(t("board.fileEditorFor"), masks));
        }
        if ((info.folderEditorMasks?.length ?? 0) > 0) {
            const masks = panel({ direction: "row", align: "center", gap: "xs", wrap: true });
            if (info.editorName) masks.append(text(boardDisplayText(info.root, undefined, boardMetadataKeys.editorName, info.editorName), { size: "sm" }));
            for (const mask of info.folderEditorMasks ?? []) masks.append(this.maskChip(mask));
            if (info.folderEditorPriority !== undefined) {
                masks.append(text(t("board.editorPriority", { value: info.folderEditorPriority }), {
                    size: "sm",
                    color: "light",
                }));
            }
            metadata.append(this.infoRow(t("board.folderEditor"), masks));
        }
        if (!info.trusted && !info.permissions) {
            metadata.append(text(t("board.notTrustedNoPermissions"), { size: "sm", color: "warning" }));
            if (info.proposedPermissions) {
                metadata.append(text(t("board.proposedPermissions"), { size: "sm", bold: true }));
                metadata.append(this.permissionList(info.proposedPermissions, BoardGrant.from(info.proposedPermissions).isLegacy() && !info.isBundled, displayName));
            }
        } else if (info.permissions) {
            metadata.append(text(t("board.grantedPermissions"), { size: "sm", bold: true }));
            metadata.append(this.permissionList(info.permissions, (info.proposedPermissions ? BoardGrant.from(info.proposedPermissions).isLegacy() : false) && !info.isBundled, displayName));
        }
        if (info.permissionChangePending && info.proposedPermissions) {
            const pending = panel({ direction: "column", gap: "xs", align: "stretch" });
            pending.append(text(t("board.pendingPermissionChange"), { size: "sm", bold: true, color: "warning" }));
            if (info.permissions) {
                pending.append(createBoardPermissionChangeList(BoardGrant.from(info.permissions), info.proposedPermissions, "sm"));
            } else {
                pending.append(this.permissionList(info.proposedPermissions, BoardGrant.from(info.proposedPermissions).isLegacy() && !info.isBundled, displayName));
            }
            if (info.service) pending.append(text(t("board.serviceDeclared"), { size: "sm", color: "light" }));
            this.addButton(pending, {
                children: t("board.reviewPermissionChange"),
                onClick: () => { void requestBoardTrust(info.root); },
            });
            metadata.append(pending);
        } else if (info.service) {
            metadata.append(text(t("board.serviceDeclared"), { size: "sm", color: "light" }));
        }
        const fileAccessGrants = info.fileAccessGrants;
        if (trusted) {
            {
                const folders = panel({ direction: "column", gap: "xs", align: "stretch" });
                for (const folder of fileAccessGrants?.folderGrants ?? []) {
                    const row = panel({ direction: "row", align: "center", gap: "sm", wrap: true });
                    row.append(text(folder, { size: "sm" }));
                    this.addButton(row, { children: t("board.revokeFolderGrant"), onClick: () => { void this.props.model.revokeFileAccessGrant("folder", folder); } });
                    folders.append(row);
                }
                if (!(fileAccessGrants?.folderGrants.length)) folders.append(text(t("board.noRememberedFolders"), { size: "sm", color: "light" }));
                metadata.append(this.infoRow(t("board.rememberedFolders"), folders));
            }
            {
                const files = panel({ direction: "column", gap: "xs", align: "stretch" });
                for (const file of fileAccessGrants?.fileGrants ?? []) {
                    const row = panel({ direction: "row", align: "center", gap: "sm", wrap: true });
                    row.append(text(file, { size: "sm" }));
                    this.addButton(row, { children: t("board.revokeFileGrant"), onClick: () => { void this.props.model.revokeFileAccessGrant("file", file); } });
                    files.append(row);
                }
                if (!(fileAccessGrants?.fileGrants.length)) files.append(text(t("board.noRememberedFiles"), { size: "sm", color: "light" }));
                metadata.append(this.infoRow(t("board.rememberedFiles"), files));
            }
        }
        if ((info.contentProviders?.length ?? 0) > 0) {
            const providers = panel({ direction: "column", gap: "xs", align: "stretch" });
            for (const provider of info.contentProviders ?? []) {
                const schemes = (provider.schemes?.length ?? 0) > 0
                    ? ` (${untranslated(provider.schemes?.join(", ") ?? "")})`
                    : "";
                const tree = provider.tree === true ? ` · ${t("board.treeProvider")}` : "";
                providers.append(text(`${untranslated(provider.type)}${schemes}${tree}`, { size: "sm" }));
            }
            metadata.append(this.infoRow(t("board.contentProviders"), providers));
        }
        if ((info.capabilities?.length ?? 0) > 0) {
            const capabilities = panel({ direction: "column", gap: "xs", align: "stretch" });
            for (const declaration of info.capabilities ?? []) {
                const id = untranslated(declaration.id || "<empty id>");
                const details = [
                    t("board.capabilityDetails", { id, version: declaration.version ?? 1, priority: declaration.priority ?? 50 }),
                ];
                if (declaration.title) details.push(t("board.capabilityTitle", {
                    value: boardDisplayText(info.root, undefined, boardMetadataKeys.capabilityTitle(declaration.id), declaration.title),
                }));
                if ((declaration.accepts?.length ?? 0) > 0) {
                    details.push(t("board.capabilityAccepts", { values: untranslated(declaration.accepts?.join(", ") ?? "") }));
                }
                if ("payloadSchema" in declaration) details.push(t("board.schemaDeclared"));
                capabilities.append(text(details.join("; "), { size: "sm" }));
            }
            metadata.append(this.infoRow(t("board.capabilities"), capabilities));
        }
        if ((info.linkHandlers?.length ?? 0) > 0) {
            const handlers = panel({ direction: "column", gap: "xs", align: "stretch" });
            for (const handler of info.linkHandlers ?? []) {
                handlers.append(text(t("board.linkHandlerDetails", {
                    schemes: untranslated(handler.schemes.join(", ")),
                    capability: untranslated(handler.capability),
                    version: handler.version,
                }), { size: "sm" }));
            }
            metadata.append(this.infoRow(t("board.linkHandlers"), handlers));
        }
        if ((info.serviceInterfaces?.length ?? 0) > 0) {
            const interfaces = panel({ direction: "column", gap: "xs", align: "stretch" });
            for (const declaration of info.serviceInterfaces ?? []) {
                const title = declaration.title
                    ? ` (${boardDisplayText(info.root, undefined, boardMetadataKeys.serviceInterfaceTitle(declaration.id), declaration.title)})`
                    : "";
                interfaces.append(text(`${untranslated(declaration.id)}@${declaration.version}${title}`, { size: "sm" }));
            }
            metadata.append(this.infoRow(t("board.serviceInterfaces"), interfaces));
        }
        if ((info.requestedUses?.length ?? 0) > 0 || (info.grantedUses?.length ?? 0) > 0) {
            const useGrant = createBoardServiceUsesPermissionList(info.requestedUses?.length ? info.requestedUses : info.grantedUses ?? [], "sm");
            if (useGrant) metadata.append(useGrant);
            if (info.pendingUseChanges?.length) {
                metadata.append(text(t("board.serviceUseChanges", { changes: info.pendingUseChanges.map(({ kind, use }) => `${kind}: ${use.id}@${use.version}`).join(", ") }), { size: "sm", color: "warning" }));
            }
        }
        if ((info.currentServiceProviders?.length ?? 0) > 0) {
            const providers = panel({ direction: "column", gap: "xs", align: "stretch" });
            for (const provider of info.currentServiceProviders ?? []) {
                providers.append(text(`${provider.title} · ${provider.boardName} · ${provider.version} · ${t("board.permissionService")} (${t("board.fullAccessDetail")})`, { size: "sm" }));
            }
            metadata.append(this.infoRow(t("board.serviceProviders"), providers));
        }
        if ((info.manifestDeclarationIssues?.length ?? 0) > 0) {
            for (const issue of info.manifestDeclarationIssues ?? []) {
                metadata.append(text(`${untranslated(issue.name)}: ${untranslated(issue.reason)}`, { size: "sm", color: "warning" }));
            }
        }
        if ((info.registrationIssues?.length ?? 0) > 0) {
            const issues = panel({ direction: "column", gap: "xs", align: "stretch" });
            for (const issue of info.registrationIssues ?? []) {
                const kindKey: MessageKey = issue.kind === "provider" ? "board.registrationIssueProvider"
                    : issue.kind === "scheme" ? "board.registrationIssueScheme"
                        : issue.kind === "link-handler" ? "board.registrationIssueLinkHandler"
                        : issue.kind === "settings" ? "board.registrationIssueSettings"
                            : issue.kind === "browser-url-mask" ? "board.registrationIssueBrowserMask"
                                : "board.registrationIssueCapability";
                const owner = issue.owner ? t("board.registrationIssueOwner", { owner: untranslated(issue.owner) }) : "";
                issues.append(text(t("board.registrationIssue", {
                    kind: t(kindKey), name: untranslated(issue.name), reason: untranslated(issue.reason), owner,
                }), { size: "sm", color: "warning" }));
            }
            metadata.append(this.infoRow(t("board.registrationWarnings"), issues));
        }
        if (info.minBridgeVersion) {
            metadata.append(this.infoRow(
                t("board.minimumBridge"),
                text(info.minBridgeVersion, { size: "sm" }),
            ));
        }
        if (info.service) {
            metadata.append(this.infoRow(t("board.serviceLabel"), text(info.service, { size: "sm" })));
        }
        if (info.bridgeCompatibilityReason) {
            metadata.append(this.infoRow(
                t("board.bridgeCompatibility"),
                text(info.bridgeCompatibilityReason, { size: "sm", color: "warning" }),
            ));
        }
        if (info.service) {
            const status = info.serviceStatus;
            const serviceDetails = panel({ direction: "column", gap: "xs", align: "stretch" });
            if (!status) {
                serviceDetails.append(text(t("board.statusUnavailable"), { size: "sm", color: "light" }));
            } else {
                serviceDetails.append(text(t("board.stateLabel", { value: untranslated(status.state) }), { size: "sm" }));
                if (status.reason) serviceDetails.append(text(t("board.reasonLabel", { value: untranslated(status.reason) }), { size: "sm" }));
                if (status.pid !== undefined) serviceDetails.append(text(t("board.pidLabel", { value: status.pid }), { size: "sm" }));
                if (status.startedAt !== undefined) {
                    serviceDetails.append(text(t("board.startedLabel", { value: formatDateTime(status.startedAt) }), { size: "sm" }));
                }
                serviceDetails.append(text(t("board.restartsLabel", { count: status.restartCount }), { size: "sm" }));
            }
            metadata.append(this.infoRow(t("board.serviceLabel"), serviceDetails));
        }
        if (info.isCatalogInstall && info.catalogId) {
            metadata.append(this.infoRow(t("board.catalogId"), text(untranslated(info.catalogId), { size: "sm" })));
        }
        this.root.append(metadata);

        if (info.isCatalogInstall) this.renderVersions(props, info);

        const actions = panel({ direction: "row", gap: "sm", align: "center" });
        this.addButton(actions, {
            name: "board-info-open",
            variant: "primary",
            children: t("board.openBoard"),
            onClick: () => void props.model.openBoard(),
        });
        this.addButton(actions, {
            name: info.isCatalogInstall ? "board-info-uninstall" : "board-info-unregister",
            variant: "danger",
            title: info.isCatalogInstall
                ? t("board.deleteBoardFolderTitle")
                : t("board.removeFromTrustedTitle"),
            children: info.isCatalogInstall ? t("board.uninstall") : t("board.unregister"),
            onClick: info.isCatalogInstall
                ? () => void props.model.uninstall()
                : () => void props.model.unregister(),
        });
        this.root.append(actions);
    }

    private renderVersions(props: BoardInfoBodyProps, info: BoardPropsInfo): void {
        const versions = panel({ direction: "column", gap: "sm", align: "stretch" }, text(t("board.versions"), { bold: true }));
        if (props.versionsState === "loading") {
            const loading = panel({ direction: "column", gap: "xs", align: "stretch" });
            this.addChild(loading, new ProgressBarView({ name: "board-info-versions-loading" }));
            loading.append(text(t("board.loadingVersions"), { size: "sm", color: "light" }));
            versions.append(loading);
        }
        if (props.versionsState === "error") {
            const error = panel({ direction: "row", gap: "sm", align: "center" },
                text(t("board.versionsLoadFailed"), { size: "sm", color: "danger" }));
            this.addButton(error, {
                name: "board-info-versions-retry",
                size: "sm",
                variant: "link",
                children: t("menus.retry"),
                onClick: () => {
                    const id = props.model.state.get().props?.catalogId;
                    if (id) void props.model.loadVersions(id);
                },
            });
            versions.append(error);
        }
        if (props.versionsState === "idle" && (props.versions?.length ?? 0) === 0) {
            versions.append(text(t("board.noPublishedVersions"), { size: "sm", color: "light" }));
        }
        if (props.versionsState === "idle" && (props.versions?.length ?? 0) > 0) {
            const rows = panel({ direction: "column", gap: "xs", align: "stretch" });
            for (const version of props.versions ?? []) {
                this.renderVersionRow(rows, props.model, version, info.installedVersion);
            }
            versions.append(rows);
        }
        this.root.append(versions);
    }

    private renderVersionRow(
        parent: HTMLElement,
        model: BoardInfoEditorModel,
        version: PublishedBoardVersion,
        installedVersion?: string,
    ): void {
        const cmp = installedVersion ? compareVersions(installedVersion, version.version) : 1;
        const isCurrent = cmp === 0;
        const isNewer = cmp > 0;
        const compatible = publishedBoards.isCompatible(version.minAppVersion);
        const row = panel({
            direction: "row",
            align: "center",
            gap: "sm",
            border: true,
            borderColor: isNewer && compatible ? "active" : "default",
            rounded: "sm",
            paddingX: "md",
            paddingY: "sm",
        });
        const details = panel({ direction: "column", flex: 1, minWidth: 0, gap: "xs" });
        const heading = panel({ direction: "row", align: "baseline", gap: "sm", wrap: true },
            text(`${untranslated("v")}${version.version}`, { bold: true }));
        if (version.date) heading.append(text(version.date, { size: "sm", color: "light" }));
        if (isCurrent) heading.append(text(t("board.currentVersion"), { size: "sm", color: "success" }));
        details.append(heading);
        if (version.notes) details.append(text(version.notes, { size: "sm" }));
        if (!compatible) details.append(text(t("api.boardVersionRequiresApp", { version: untranslated(version.minAppVersion) }), {
            size: "sm",
            color: "warning",
        }));
        row.append(details);
        if (!isCurrent) {
            this.addButton(row, {
                name: "board-info-version-install",
                size: "sm",
                variant: "link",
                disabled: !compatible,
                children: isNewer ? t("shell.update") : t("board.installVersion"),
                onClick: () => void model.installBoardVersion(version),
            });
        }
        parent.append(row);
    }

    private infoRow(label: string, value: Node): HTMLDivElement {
        const labelPanel = panel({ width: 120, shrink: false }, text(label, { size: "sm", color: "light" }));
        const valuePanel = panel({ flex: 1, minWidth: 0 }, value);
        return panel({ direction: "row", gap: "sm", align: "baseline" }, labelPanel, valuePanel);
    }

    private maskChip(mask: string): HTMLDivElement {
        return panel({
            name: "board-info-mask",
            direction: "row",
            align: "center",
            background: "light",
            border: true,
            borderColor: "default",
            rounded: "sm",
            paddingX: "sm",
            paddingY: "xs",
        }, text(mask, { size: "sm" }));
    }

    private tileStatus(props: BoardInfoBodyProps, entry: PublishedBoardInfo): TileStatus {
        const status = props.model.installStateOf(entry);
        if (status.installState === "downloading") {
            return { kind: "downloading", received: status.received, total: status.total };
        }
        if (status.installState === "error") return { kind: "error", error: status.error };
        if ((status.installState === "registered" || status.installState === "downloaded") && status.root) {
            return { kind: status.installState, root: status.root };
        }
        return { kind: "idle" };
    }

    private addButton(parent: HTMLElement, props: ButtonViewProps): ButtonView {
        return this.addChild(parent, new ButtonView(props));
    }

    private permissionList(
        permissions: NonNullable<BoardPropsInfo["permissions"]>,
        showDeprecationWarning = false,
        boardName = "This board",
    ): HTMLElement {
        const list = panel({ direction: "column", gap: "xs", align: "stretch" });
        const grant = BoardGrant.from(permissions);
        list.append(createBoardPermissionList(grant, "sm"));
        if (grant.isLegacy()) {
            list.append(text(t("board.legacyPermissionExplanation"), { size: "sm", color: "light" }));
            if (showDeprecationWarning) list.append(text(legacyBoardDeprecationWarningForUi(boardName), { size: "sm", color: "warning" }));
        }
        return list;
    }

    private addChild<T extends IOwnedView & { mount(): HTMLElement }>(parent: HTMLElement, view: T): T {
        const child = this.child(view);
        this.dynamicChildren.push(child);
        parent.append(child.root);
        child.mount();
        return child;
    }

    private releaseDynamicChildren(): void {
        const children = this.dynamicChildren.splice(0);
        for (const child of children) this.releaseChild(child);
    }

    private clearTransientCleanups(): void {
        this.transientCleanups.splice(0).forEach((cleanup) => cleanup());
    }
}
