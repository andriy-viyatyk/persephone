import { app } from "../../api/app";
import { boardInstallRegistry } from "../../api/boards/board-install-registry";
import { boardRegistry } from "../../api/boards/board-registry";
import { BoardGrant } from "../../../shared/board/board-grant";
import { requestBoardTrust } from "../../api/boards/request-board-trust";
import { legacyBoardDeprecationWarningForUi } from "../../api/boards/board-permission-copy";
import { boardDisplayText, boardMetadataKeys } from "../../api/boards/board-display-text";
import { createBoardPermissionChangeList, createBoardPermissionList, createBoardServiceUsesPermissionList } from "../board/board-permission-list";
import { publishedBoards } from "../../api/boards/published-boards";
import { createLinkData } from "../../../shared/link-data";
import type { PublishedCatalogEntry } from "../../../shared/board/published-catalog-projection";
import { formatDateTime } from "../../core/utils/format";
import { PageToolbarView, type PageToolbarViewProps } from "../base/PageToolbarView";
import {
    BoardInfoEditorModel,
    type BoardInfoEditorState,
    type BoardPropsInfo,
} from "./BoardInfoEditorModel";
import { BoardScreenshotView } from "./BoardScreenshotView";
import { ButtonView, type ButtonViewProps } from "../../uikit/Button/ButtonView";
import { createPanelElement, type PanelStyleProps } from "../../uikit/Panel/panel-style";
import { createTextElement, type TextStyleProps } from "../../uikit/Text/text-style";
import { VanillaView, type IOwnedView } from "../../uikit/shared/vanilla-view";
import { t, untranslated } from "../../../shared/i18n/t";
import type { MessageKey } from "../../../shared/i18n/en";
import { BoardInfoSourceAreaView } from "./components/BoardInfoSourceAreaView";
import { BoardInfoInstallListView } from "./components/BoardInfoInstallListView";
import "../../uikit/Button/Button.css";
import "../../uikit/Panel/Panel.css";
import "../../uikit/ProgressBar/ProgressBar.css";
import "../../uikit/Text/Text.css";

function isHttpUrl(value: string | undefined): boolean {
    return !!value && /^https?:\/\//i.test(value);
}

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
    catalog: PublishedCatalogEntry[];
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

        this.addChild(this.root, new BoardInfoInstallListView({ model: props.model, matches: props.matches }));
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

        const screenshotUrl = info.catalogId && info.sourceKey
            ? props.catalog.find((board) => board.id === info.catalogId && board.sourceKey === info.sourceKey)?.screenshotUrl
            : undefined;
        const heading = panel({ direction: "row", align: "start", gap: "md" });
        if (screenshotUrl) this.addChild(heading, new BoardScreenshotView({ url: screenshotUrl }));
        const displayName = boardDisplayText(info.root, boardMetadataKeys.name, info.name);
        const headingDetails = panel({ direction: "row", align: "baseline", gap: "sm", wrap: true, flex: 1, minWidth: 0 },
            text(displayName, { size: "lg", bold: true }));
        if (info.installedVersion) headingDetails.append(text(`${untranslated("v")}${info.installedVersion}`, { size: "sm", color: "light" }));
        const trusted = boardRegistry.isTrusted(info.root);
        const badge = info.isBundled
            ? {
                label: t(info.isDisabled ? "board.bundledWithPersephoneDisabled" : "board.bundledWithPersephone"),
                ok: !info.isDisabled,
            }
            : {
                label: info.trustedButReplaced ? t("board.trustedButReplaced") : trusted ? t("board.trusted") : t("board.notTrusted"),
                ok: trusted || info.trustedButReplaced,
            };
        headingDetails.append(text(badge.label, { size: "sm", color: badge.ok ? "success" : "warning" }));
        heading.append(headingDetails);
        this.root.append(heading);

        const metadata = panel({ direction: "column", gap: "xs", align: "stretch" });
        if (info.description) metadata.append(this.infoRow(t("board.descriptionLabel"), text(
            boardDisplayText(info.root, boardMetadataKeys.description, info.description),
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
        if (info.replacementRoot && info.replacementName) {
            metadata.append(this.infoRow(t("board.replacedByBundledLabel"), text(
                t("board.replacedByBundled", { name: info.replacementName }), { size: "sm", color: "warning" },
            )));
        }
        if (info.isGitInstall) {
            metadata.append(text(t("board.discardGitChangesGuidance"), { size: "sm", color: "light" }));
        }
        if ((info.fileMasks?.length ?? 0) > 0) {
            const masks = panel({ direction: "row", align: "center", gap: "xs", wrap: true });
            if (info.editorName) masks.append(text(boardDisplayText(info.root, boardMetadataKeys.editorName, info.editorName), { size: "sm" }));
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
            if (info.editorName) masks.append(text(boardDisplayText(info.root, boardMetadataKeys.editorName, info.editorName), { size: "sm" }));
            for (const mask of info.folderEditorMasks ?? []) masks.append(this.maskChip(mask));
            if (info.folderEditorPriority !== undefined) {
                masks.append(text(t("board.editorPriority", { value: info.folderEditorPriority }), {
                    size: "sm",
                    color: "light",
                }));
            }
            metadata.append(this.infoRow(t("board.folderEditor"), masks));
        }
        if (!info.trusted && !info.trustedButReplaced && !info.permissions && !info.isBundled) {
            metadata.append(text(t("board.notTrustedNoPermissions"), { size: "sm", color: "warning" }));
            if (info.proposedPermissions) {
                metadata.append(text(t("board.proposedPermissions"), { size: "sm", bold: true }));
                metadata.append(this.permissionList(info.proposedPermissions, BoardGrant.from(info.proposedPermissions).isLegacy() && !info.isBundled, displayName));
            }
        } else if (info.isBundled && !info.permissions && info.proposedPermissions) {
            metadata.append(text(t("board.proposedPermissions"), { size: "sm", bold: true }));
            metadata.append(this.permissionList(info.proposedPermissions, false, displayName));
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
                    value: boardDisplayText(info.root, boardMetadataKeys.capabilityTitle(declaration.id), declaration.title),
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
                    ? ` (${boardDisplayText(info.root, boardMetadataKeys.serviceInterfaceTitle(declaration.id), declaration.title)})`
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

        this.addChild(this.root, new BoardInfoSourceAreaView({ model: props.model, info, versions: props.versions, versionsState: props.versionsState }));

        const actions = panel({ direction: "row", gap: "sm", align: "center" });
        // A disabled board has no editor to switch to.
        if (!info.isDisabled) {
            this.addButton(actions, {
                name: "board-info-open",
                variant: "primary",
                children: t("board.openBoard"),
                onClick: () => void props.model.openBoard(),
            });
        }
        if (info.isBundled) {
            this.addButton(actions, {
                name: info.isDisabled ? "board-info-enable" : "board-info-disable",
                children: t(info.isDisabled ? "shell.enable" : "shell.disable"),
                onClick: () => props.model.setBundledEnabled(!!info.isDisabled),
            });
        } else {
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
        }
        this.root.append(actions);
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
